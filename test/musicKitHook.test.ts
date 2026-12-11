import { describe, expect, it, vi } from "vitest";
import { Player } from "../src/player";
import { allServices } from "../src/musicService";
import type { QueueSnapshot } from "../src/queue";
import {
  createHarness, volumeControl, wheelRegistrations,
  musicVolumeTarget, classicalVolumeTarget, nonVolumeTarget, shuffleButtonTarget, upNextButtonTarget,
} from "./mocks/musicKit";

describe("MusicKit queue context", () => {
  const item = (n: number) => ({ id: "duplicate-id", attributes: { name: `Track ${n}`, durationInMillis: 120_000 } });
  function latest(bridgeSend: ReturnType<typeof vi.fn>): QueueSnapshot {
    const calls = bridgeSend.mock.calls.filter(([channel]) => channel === "queueDidChange");
    return calls.at(-1)![1] as QueueSnapshot;
  }

  it.each([
    [0, 0, []], [8, 4, Array.from({ length: 8 }, (_, n) => n)],
    [500, 0, Array.from({ length: 21 }, (_, n) => n)],
    [500, 250, Array.from({ length: 21 }, (_, n) => n + 240)],
    [500, 499, Array.from({ length: 21 }, (_, n) => n + 479)],
  ])("bounds a queue of %i around occurrence %i", (length, position, expected) => {
    const items = Array.from({ length }, (_, n) => item(n));
    const { bridgeSend } = createHarness({ musicKitOverrides: { queue: { items, position }, nowPlayingItem: items[position] } });
    expect(latest(bridgeSend).items.map(item => item.name)).toEqual(expected.map(n => `Track ${n}`));
    const ids = latest(bridgeSend).items.map(item => item.occurrenceId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(latest(bridgeSend).currentOccurrenceId).toBe(length ? ids[expected.indexOf(position)] : null);
    // The bounded payload passes the actual main-process validator.
    const player = new Player();
    player.handleQueueDidChange(latest(bridgeSend));
    expect(player.queueSnapshot()).toEqual(latest(bridgeSend));
  });

  it("anchors a loaded queue with no current item at a clamped queue position", () => {
    const items = Array.from({ length: 100 }, (_, n) => item(n));
    const { bridgeSend } = createHarness({ musicKitOverrides: { queue: { items, position: 500 }, nowPlayingItem: null } });
    expect(latest(bridgeSend).items[0].name).toBe("Track 79");
    expect(latest(bridgeSend).currentOccurrenceId).toBeNull();
  });

  it("preserves identities across insertions, removals, moves and context slides", () => {
    const items = Array.from({ length: 35 }, (_, n) => item(n));
    const { musicKit, musicKitListeners, bridgeSend } = createHarness({
      musicKitOverrides: { queue: { items, position: 10 }, nowPlayingItem: items[10] },
    });
    const identities = new Map(latest(bridgeSend).items.map(item => [item.name, item.occurrenceId]));
    const retained = items[10];
    items.unshift(item(99));
    items.splice(3, 1);
    items.splice(20, 0, items.splice(5, 1)[0]);
    musicKitListeners.get("queueItemsDidChange")?.();
    expect(latest(bridgeSend).items.find(item => item.name === "Track 10")?.occurrenceId).toBe(identities.get("Track 10"));
    Object.assign(musicKit, { nowPlayingItem: items[29] });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: items[29] });
    expect(latest(bridgeSend).items).toHaveLength(21);
    Object.assign(musicKit, { nowPlayingItem: retained });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: retained });
    expect(latest(bridgeSend).currentOccurrenceId).toBe(identities.get("Track 10"));
  });

  it("publishes metadata edits missed by queue events, without position tick traffic", () => {
    const items = [item(0), item(1)];
    const { bridgeSend, musicKitListeners, runVolumePoll } = createHarness({
      musicKitOverrides: { queue: { items, position: 0 }, nowPlayingItem: items[0] },
    });
    bridgeSend.mockClear();
    for (let n = 0; n < 20; n++) {
      musicKitListeners.get("playbackTimeDidChange")?.();
      runVolumePoll();
    }
    expect(bridgeSend.mock.calls.filter(([channel]) => channel === "queueDidChange")).toEqual([]);
    items[1].attributes.name = "Corrected";
    runVolumePoll();
    expect(latest(bridgeSend).items[1].name).toBe("Corrected");
    expect(bridgeSend.mock.calls.filter(([channel]) => channel === "queueDidChange")).toHaveLength(1);
  });

  it("resets occurrence IDs on MusicKit instance replacement and ignores stale events", () => {
    const items = [item(0)];
    const harness = createHarness({ musicKitOverrides: { queue: { items, position: 0 }, nowPlayingItem: items[0] } });
    const before = latest(harness.bridgeSend).currentOccurrenceId;
    harness.replaceInstance();
    harness.runMonitorCycles(1);
    expect(latest(harness.bridgeSend).currentOccurrenceId).not.toBe(before);
    harness.bridgeSend.mockClear();
    harness.musicKitListeners.get("queueItemsDidChange")?.();
    expect(harness.bridgeSend).not.toHaveBeenCalled();
  });

  it("declines an ambiguous queue that reuses the same object twice", () => {
    const same = item(0);
    const { bridgeSend } = createHarness({ musicKitOverrides: {
      queue: { items: [same, same], position: 0 }, nowPlayingItem: same,
    } });
    expect(latest(bridgeSend).items).toEqual([]);
  });

  it("contains queue-read failures without losing existing playback controls", async () => {
    const current = item(0);
    const queue = Object.defineProperty({}, "items", { get() { throw new Error("Queue unavailable"); } });
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: {
      queue, nowPlayingItem: current,
    } });
    expect(latest(bridgeSend).items).toEqual([]);
    await window.__sidra!.play();
    expect(musicKit.play).toHaveBeenCalledOnce();
    expect(bridgeSend).toHaveBeenCalledWith("hookReady", 1, 1);
  });

  it.each(["music.apple.com", "classical.music.apple.com"])("navigates an exact duplicate on %s and rewinds before play", async host => {
    const items = [item(0), item(1)];
    const { window, musicKit, musicKitListeners, bridgeSend } = createHarness({
      musicKitOverrides: { queue: { items, position: 0 }, nowPlayingItem: items[0] },
    });
    Object.assign(window.location, { hostname: host, origin: `https://${host}` });
    const selected = latest(bridgeSend).items[1].occurrenceId;
    // Inserting at the front after publication must not redirect GoTo to a stale index.
    items.unshift(item(99));
    musicKit.changeToMediaAtIndex.mockImplementation(async index => {
      Object.assign(musicKit, { nowPlayingItem: items[index] });
      musicKitListeners.get("nowPlayingItemDidChange")?.({ item: items[index] });
    });
    await window.__sidra!.goTo(selected);
    expect(musicKit.changeToMediaAtIndex).toHaveBeenCalledExactlyOnceWith(2);
    expect(musicKit.seekToTime).toHaveBeenCalledExactlyOnceWith(0);
    expect(musicKit.play).toHaveBeenCalledOnce();
    expect(musicKit.seekToTime.mock.invocationCallOrder[0]).toBeLessThan(musicKit.play.mock.invocationCallOrder[0]);
    expect(musicKit.setQueue).not.toHaveBeenCalled();
    expect(latest(bridgeSend).currentOccurrenceId).toBe(selected);
  });

  it("restarts an already current occurrence without queue navigation", async () => {
    const current = item(0);
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: {
      queue: { items: [current], position: 0 }, nowPlayingItem: current,
    } });
    await window.__sidra!.goTo(latest(bridgeSend).currentOccurrenceId);
    expect(musicKit.changeToMediaAtIndex).not.toHaveBeenCalled();
    expect(musicKit.seekToTime).toHaveBeenCalledWith(0);
    expect(musicKit.play).toHaveBeenCalledOnce();
  });

  it("rewinds an ordinary item even while duration is unknown", async () => {
    const current = { id: "unknown-length", attributes: { name: "Track" } };
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: {
      queue: { items: [current], position: 0 }, nowPlayingItem: current,
    } });
    await window.__sidra!.goTo(latest(bridgeSend).currentOccurrenceId);
    expect(musicKit.seekToTime).toHaveBeenCalledWith(0);
  });

  it("does not rewind an unbounded radio station", async () => {
    const current = { id: "radio", attributes: { playParams: { kind: "radioStation" } } };
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: {
      queue: { items: [current], position: 0 }, nowPlayingItem: current,
    } });
    await window.__sidra!.goTo(latest(bridgeSend).currentOccurrenceId);
    expect(musicKit.seekToTime).not.toHaveBeenCalled();
    expect(musicKit.play).toHaveBeenCalledOnce();
  });

  it.each(["goTo", "openUri"])("waits for Stop rewind before %s", async operation => {
    const current = item(0);
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: {
      queue: { items: [current], position: 0 }, nowPlayingItem: current,
    } });
    let resolveSeek!: () => void;
    musicKit.seekToTime.mockReturnValueOnce(new Promise<void>(resolve => { resolveSeek = resolve; }));
    const stopped = window.__sidra!.stop(1);
    await Promise.resolve();
    const selected = operation === "goTo"
      ? window.__sidra!.goTo(latest(bridgeSend).currentOccurrenceId)
      : window.__sidra!.openUri("https://music.apple.com/album/123");
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(musicKit.seekToTime).toHaveBeenCalledOnce();
    expect(musicKit.play).not.toHaveBeenCalled();
    expect(musicKit.setQueue).not.toHaveBeenCalled();
    resolveSeek();
    await Promise.all([stopped, selected]);
    expect(bridgeSend).toHaveBeenCalledWith("playbackStopped", { requestId: 1, success: true }, 1);
    if (operation === "goTo") {
      expect(musicKit.seekToTime).toHaveBeenCalledTimes(2);
      expect(musicKit.play).toHaveBeenCalledOnce();
    } else expect(musicKit.setQueue).toHaveBeenCalledOnce();
  });

  it("does not play an occurrence removed during rewind", async () => {
    const current = item(0), next = item(1);
    const items = [current, next];
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: {
      queue: { items, position: 0 }, nowPlayingItem: current,
    } });
    let resolveSeek!: () => void;
    musicKit.seekToTime.mockReturnValueOnce(new Promise<void>(resolve => { resolveSeek = resolve; }));
    const task = window.__sidra!.goTo(latest(bridgeSend).currentOccurrenceId);
    await new Promise<void>(resolve => setImmediate(resolve));
    items.shift();
    resolveSeek();
    await task;
    expect(musicKit.play).not.toHaveBeenCalled();
  });

  it("does not navigate stale, removed or malformed identities", async () => {
    const items = [item(0), item(1)];
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: { queue: { items, position: 0 }, nowPlayingItem: items[0] } });
    const removed = latest(bridgeSend).items[1].occurrenceId;
    items.pop();
    for (const id of [removed, "d1_i1_o999", "/unknown", null]) await window.__sidra!.goTo(id);
    expect(musicKit.changeToMediaAtIndex).not.toHaveBeenCalled();
    expect(musicKit.seekToTime).not.toHaveBeenCalled();
    expect(musicKit.play).not.toHaveBeenCalled();
    expect(musicKit.setQueue).not.toHaveBeenCalled();
  });

  it("waits for the exact occurrence after SDK navigation resolves", async () => {
    const items = [item(0), item(1)];
    const { window, musicKit, musicKitListeners, bridgeSend } = createHarness({ musicKitOverrides: { queue: { items, position: 0 }, nowPlayingItem: items[0] } });
    const task = window.__sidra!.goTo(latest(bridgeSend).items[1].occurrenceId);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(musicKit.seekToTime).not.toHaveBeenCalled();
    Object.assign(musicKit, { nowPlayingItem: items[1] });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: items[1] });
    await task;
    expect(musicKit.seekToTime).toHaveBeenCalledWith(0);
  });

  it.each(["pagehide", "pause", "stop", "next", "previous", "seek", "instance"])("cancels a pending selection on %s", async action => {
    const items = [item(0), item(1)];
    const harness = createHarness({ musicKitOverrides: { queue: { items, position: 0 }, nowPlayingItem: items[0] } });
    const { window, musicKit, musicKitListeners } = harness;
    const task = window.__sidra!.goTo(latest(harness.bridgeSend).items[1].occurrenceId);
    await new Promise<void>(resolve => setImmediate(resolve));
    let command: unknown;
    if (action === "pagehide") harness.globalRegistrations.find(entry => entry.type === "pagehide")?.listener({});
    else if (action === "instance") { harness.replaceInstance(); harness.runMonitorCycles(1); }
    else command = window.__sidra![action](action === "stop" ? 1 : 0);
    Object.assign(musicKit, { nowPlayingItem: items[1] });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: items[1] });
    if (action === "instance") harness.runTimeouts();
    await Promise.all([task, command]);
    expect(musicKit.seekToTime).toHaveBeenCalledTimes(action === "seek" || action === "stop" ? 1 : 0);
    expect(musicKit.play).not.toHaveBeenCalled();
  });

  it("bounds SDK navigation waits and cannot seek or play after a late completion", async () => {
    const items = [item(0), item(1)];
    const { window, musicKit, musicKitListeners, bridgeSend, runTimeouts } = createHarness({ musicKitOverrides: { queue: { items, position: 0 }, nowPlayingItem: items[0] } });
    let resolveNavigation!: () => void;
    musicKit.changeToMediaAtIndex.mockReturnValueOnce(new Promise(resolve => { resolveNavigation = resolve; }));
    const task = window.__sidra!.goTo(latest(bridgeSend).items[1].occurrenceId);
    await new Promise<void>(resolve => setImmediate(resolve));
    runTimeouts();
    await task;
    await window.__sidra!.openUri("https://music.apple.com/album/999");
    expect(musicKit.setQueue).not.toHaveBeenCalled();
    Object.assign(musicKit, { nowPlayingItem: items[1] });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: items[1] });
    resolveNavigation();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(musicKit.seekToTime).not.toHaveBeenCalled();
    expect(musicKit.play).not.toHaveBeenCalled();
    await window.__sidra!.openUri("https://music.apple.com/album/1000");
    expect(musicKit.setQueue).toHaveBeenCalledOnce();
  });
});

describe("MusicKit queue command ordering", () => {
  const controls = ["next", "previous", "pause", "stop", "play", "playPause", "seek"];

  function pendingQueueHarness(operation: "goTo" | "openUri", arrives = true) {
    const items = Array.from({ length: 3 }, (_, index) => ({
      id: `song-${index}`,
      attributes: { name: `Track ${index}`, durationInMillis: 120_000 },
    }));
    const harness = createHarness({ musicKitOverrides: {
      queue: { items, position: 0 }, nowPlayingItem: items[0],
    } });
    const { musicKit, musicKitListeners, window, bridgeSend } = harness;
    let resolveSdk!: () => void;
    let rejectSdk!: (reason: Error) => void;
    const sdk = new Promise<void>((resolve, reject) => {
      resolveSdk = resolve;
      rejectSdk = reject;
    });
    const events: string[] = [];
    const finishSdk = async () => {
      await sdk;
      events.push("sdk-settled");
      if (!arrives) return;
      // Model the SDK committing its cursor/queue change and autoplay last.
      Object.assign(musicKit, { nowPlayingItem: items[1], isPlaying: true });
      Object.assign(musicKit.queue, { position: 1 });
      musicKitListeners.get("nowPlayingItemDidChange")?.({ item: items[1] });
      musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });
    };
    musicKit.changeToMediaAtIndex.mockImplementation(finishSdk);
    musicKit.setQueue.mockImplementation(finishSdk);
    musicKit.skipToNextItem.mockImplementation(() => {
      events.push("next");
      Object.assign(musicKit, { nowPlayingItem: items[2] });
    });
    musicKit.skipToPreviousItem.mockImplementation(() => {
      events.push("previous");
      Object.assign(musicKit, { nowPlayingItem: items[0] });
    });
    musicKit.pause.mockImplementation(() => {
      events.push("pause");
      Object.assign(musicKit, { isPlaying: false });
    });
    musicKit.play.mockImplementation(() => { events.push("play"); });
    musicKit.seekToTime.mockImplementation(() => { events.push("seek"); });
    const snapshot = bridgeSend.mock.calls.find(([channel]) => channel === "queueDidChange")![1] as QueueSnapshot;
    const queueCommand = operation === "goTo"
      ? window.__sidra!.goTo(snapshot.items[1].occurrenceId)
      : window.__sidra!.openUri("https://music.apple.com/album/123");
    return { ...harness, items, events, queueCommand, resolveSdk, rejectSdk };
  }

  it.each(controls.flatMap(control => [
    ["goTo", control], ["openUri", control],
  ] as const))("waits for slow %s before applying %s", async (operation, control) => {
    const harness = pendingQueueHarness(operation);
    const { window, musicKit, items, events, queueCommand, resolveSdk } = harness;
    await new Promise<void>(resolve => setImmediate(resolve));
    const command = window.__sidra![control](control === "stop" ? 1 : 42);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(events).toEqual([]);

    resolveSdk();
    await Promise.all([queueCommand, command]);
    const action = control === "stop" || control === "playPause" ? "pause" : control;
    expect(events).toEqual(control === "stop"
      ? ["sdk-settled", "pause", "seek"]
      : ["sdk-settled", action]);
    if (control === "next") expect(musicKit.nowPlayingItem).toBe(items[2]);
    if (control === "previous") expect(musicKit.nowPlayingItem).toBe(items[0]);
    if (["pause", "stop", "playPause"].includes(control)) expect(musicKit.isPlaying).toBe(false);
  });

  it.each(["goTo", "openUri"] as const)("keeps Pause behind timed-out %s until the SDK really settles", async operation => {
    const { window, musicKit, events, queueCommand, resolveSdk, runTimeouts } = pendingQueueHarness(operation);
    await new Promise<void>(resolve => setImmediate(resolve));
    runTimeouts();
    await queueCommand;
    const paused = window.__sidra!.pause();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(events).toEqual([]);
    resolveSdk();
    await paused;
    expect(events).toEqual(["sdk-settled", "pause"]);
    expect(musicKit.isPlaying).toBe(false);
  });

  it.each(["goTo", "openUri"] as const)("applies a queued control even when %s rejects", async operation => {
    const { window, events, queueCommand, rejectSdk } = pendingQueueHarness(operation);
    await new Promise<void>(resolve => setImmediate(resolve));
    const paused = window.__sidra!.pause();
    rejectSdk(new Error("private SDK error"));
    await Promise.all([queueCommand, paused]);
    expect(events).toEqual(["pause"]);
  });

  it.each(["pagehide", "instance"])("drops waiting controls when the %s changes", async change => {
    const harness = pendingQueueHarness("goTo");
    await new Promise<void>(resolve => setImmediate(resolve));
    const next = harness.window.__sidra!.next();
    if (change === "pagehide") harness.globalRegistrations.find(entry => entry.type === "pagehide")?.listener({});
    else { harness.replaceInstance(); harness.runMonitorCycles(1); }
    harness.resolveSdk();
    await Promise.all([harness.queueCommand, next]);
    expect(harness.musicKit.skipToNextItem).not.toHaveBeenCalled();
  });

  it("serialises controls with each other and a later queue replacement", async () => {
    let resolveNext!: () => void;
    const { window, musicKit } = createHarness();
    musicKit.skipToNextItem.mockReturnValueOnce(new Promise<void>(resolve => { resolveNext = resolve; }));
    const next = window.__sidra!.next();
    await new Promise<void>(resolve => setImmediate(resolve));
    const previous = window.__sidra!.previous();
    const paused = window.__sidra!.pause();
    const opened = window.__sidra!.openUri("https://music.apple.com/album/123");
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(musicKit.skipToPreviousItem).not.toHaveBeenCalled();
    expect(musicKit.pause).not.toHaveBeenCalled();
    expect(musicKit.setQueue).not.toHaveBeenCalled();
    resolveNext();
    await Promise.all([next, previous, paused, opened]);
    expect(musicKit.skipToPreviousItem.mock.invocationCallOrder[0]).toBeLessThan(musicKit.pause.mock.invocationCallOrder[0]);
    expect(musicKit.pause.mock.invocationCallOrder[0]).toBeLessThan(musicKit.setQueue.mock.invocationCallOrder[0]);
  });

  it.each(["play", "playPause"])("resumes with %s after Stop queued behind a late item change", async control => {
    const { window, events, queueCommand, resolveSdk } = pendingQueueHarness("goTo");
    await new Promise<void>(resolve => setImmediate(resolve));
    const stopped = window.__sidra!.stop(1);
    const resumed = window.__sidra![control]();
    resolveSdk();
    await Promise.all([queueCommand, stopped, resumed]);
    expect(events).toEqual(["sdk-settled", "pause", "seek", "play"]);
  });

  it("lets Stop supersede a queued resume without waiting on itself", async () => {
    const { window, musicKit, bridgeSend } = createHarness();
    const resumed = window.__sidra!.play();
    const stopped = window.__sidra!.stop(1);
    await Promise.all([resumed, stopped]);
    expect(musicKit.play).not.toHaveBeenCalled();
    expect(musicKit.pause).toHaveBeenCalledOnce();
    expect(bridgeSend).toHaveBeenCalledWith("playbackStopped", { requestId: 1, success: true }, 1);
  });

  it.each(["goTo", "openUri"].flatMap(operation => [
    [operation, "before SDK settlement"], [operation, "during the instance check"],
  ] as const))("does not let waiting %s depend on a later Stop %s", async (operation, timing) => {
    const items = [{ id: "song", attributes: { durationInMillis: 120_000 } }];
    const { window, musicKit, bridgeSend } = createHarness({ musicKitOverrides: {
      queue: { items, position: 0 }, nowPlayingItem: items[0],
    } });
    let resolveNext!: () => void;
    musicKit.skipToNextItem.mockReturnValueOnce(new Promise<void>(resolve => { resolveNext = resolve; }));
    const next = window.__sidra!.next();
    await new Promise<void>(resolve => setImmediate(resolve));
    const snapshot = bridgeSend.mock.calls.find(([channel]) => channel === "queueDidChange")![1] as QueueSnapshot;
    const queued = operation === "goTo"
      ? window.__sidra!.goTo(snapshot.currentOccurrenceId)
      : window.__sidra!.openUri("https://music.apple.com/album/123");
    let stopCompleted = false;
    const stop = () => {
      Promise.resolve(window.__sidra!.stop(1)).then(() => { stopCompleted = true; });
    };
    if (timing === "before SDK settlement") stop();
    else {
      const instance = window.__sidraHookedMk;
      let checked = false;
      // Re-enter Stop after valid() has sampled the request token, so cancellation
      // alone cannot protect the queue callback from awaiting its own successor.
      Object.defineProperty(window, "__sidraHookedMk", { get() {
        if (!checked) { checked = true; stop(); }
        return instance;
      } });
    }
    let queueCompleted = false;
    const completed = Promise.all([next, queued]).then(() => { queueCompleted = true; });
    resolveNext();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(queueCompleted).toBe(true);
    expect(stopCompleted).toBe(true);
    await completed;
    expect(musicKit.setQueue).not.toHaveBeenCalled();
    expect(musicKit.changeToMediaAtIndex).not.toHaveBeenCalled();
    expect(musicKit.pause).toHaveBeenCalledOnce();
    expect(musicKit.seekToTime).toHaveBeenCalledExactlyOnceWith(0);
    expect(musicKit.play).not.toHaveBeenCalled();
    expect(bridgeSend).toHaveBeenCalledWith("playbackStopped", { requestId: 1, success: true }, 1);
    await window.__sidra!.play();
    expect(musicKit.play).toHaveBeenCalledOnce();
  });

  it.each([...controls, "goTo", "openUri"].flatMap(control => [
    [control, "before"], [control, "after"],
  ] as const))("runs %s without GoTo arrival when cancelled %s SDK settlement", async (control, timing) => {
    const harness = pendingQueueHarness("goTo", false);
    const { window, musicKit, bridgeSend, musicKitListeners, items, events, queueCommand, resolveSdk } = harness;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(musicKit.changeToMediaAtIndex).toHaveBeenCalledExactlyOnceWith(1);
    if (timing === "after") {
      resolveSdk();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(events).toEqual(["sdk-settled"]);
    }
    const snapshot = bridgeSend.mock.calls.find(([channel]) => channel === "queueDidChange")![1] as QueueSnapshot;
    const argument = control === "goTo" ? snapshot.items[0].occurrenceId
      : control === "openUri" ? "https://music.apple.com/album/123"
      : control === "stop" ? 1 : 42;
    const command = window.__sidra![control](argument);
    if (timing === "before") {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(events).toEqual([]);
      resolveSdk();
    }
    let completed = false;
    const done = Promise.all([queueCommand, command]).then(() => { completed = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(completed).toBe(true);
    await done;
    const action = control === "playPause" ? "pause" : control;
    const expected = ["sdk-settled", ...(control === "stop" ? ["pause", "seek"]
      : control === "goTo" ? ["seek", "play"]
      : control === "openUri" ? ["sdk-settled"] : [action])];
    expect(events).toEqual(expected);
    expect(harness.pendingTimeoutCount()).toBe(0);
    Object.assign(musicKit, { nowPlayingItem: items[1] });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: items[1] });
    harness.runTimeouts();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(events).toEqual(expected);
  });
});

describe("MusicKit OpenUri", () => {
  it.each(["music.apple.com", "classical.music.apple.com"])(
    "queues and starts a URL on %s",
    async (host) => {
      const { window, musicKit } = createHarness();
      Object.assign(window.location, {
        hostname: host,
        origin: `https://${host}`,
      });
      const uri = `https://${host}/gb/album/123`;
      await window.__sidra!.openUri(uri);
      expect(musicKit.setQueue).toHaveBeenCalledExactlyOnceWith({
        url: uri,
        startPlaying: true,
      });
      expect(musicKit.play).not.toHaveBeenCalled();
    },
  );

  it.each([
    "invalid",
    "http://music.apple.com/album/1",
    "https://music.apple.com.evil.test/album/1",
    "https://classical.music.apple.com/album/1",
    "https://music.apple.com:1234/album/1",
    "https://user@music.apple.com/album/1",
  ])("rejects an invalid or wrong-service queue URL %#", async (uri) => {
    const { window, musicKit } = createHarness();
    await window.__sidra!.openUri(uri);
    expect(musicKit.setQueue).not.toHaveBeenCalled();
    expect(musicKit.play).not.toHaveBeenCalled();
  });

  it("does not play the old queue or log request data after setQueue rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { window, musicKit } = createHarness();
      const uri = "https://music.apple.com/album/private?token=secret";
      musicKit.setQueue.mockRejectedValueOnce(new Error(uri));
      const queue = musicKit.queue;
      await expect(window.__sidra!.openUri(uri)).resolves.toBeUndefined();
      expect(musicKit.play).not.toHaveBeenCalled();
      expect(musicKit.queue).toBe(queue);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "[Sidra] failed to open requested media",
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("reports readiness only after the command listener exists", () => {
    const { window, bridgeSend } = createHarness();
    const listenerIndex = window.addEventListener.mock.calls.findIndex(
      ([event]) => event === "message",
    );
    const readyIndex = bridgeSend.mock.calls.findIndex(
      ([channel]) => channel === "hookReady",
    );
    expect(bridgeSend.mock.calls[readyIndex]).toEqual(["hookReady", 1, 1]);
    expect(
      window.addEventListener.mock.invocationCallOrder[listenerIndex],
    ).toBeLessThan(bridgeSend.mock.invocationCallOrder[readyIndex]);
    expect(typeof window.__sidra!.openUri).toBe("function");
  });

  it("serialises queue replacement and drops superseded waiting requests", async () => {
    let resolveQueue!: () => void;
    const { window, musicKit } = createHarness();
    musicKit.setQueue.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveQueue = resolve;
      }),
    );
    const first = window.__sidra!.openUri("https://music.apple.com/album/1");
    await Promise.resolve();
    const superseded = window.__sidra!.openUri(
      "https://music.apple.com/album/2",
    );
    const latest = window.__sidra!.openUri("https://music.apple.com/album/3");
    expect(musicKit.setQueue).toHaveBeenCalledOnce();
    resolveQueue();
    await Promise.all([first, superseded, latest]);
    expect(musicKit.setQueue.mock.calls).toEqual([
      [{ url: "https://music.apple.com/album/1", startPlaying: true }],
      [{ url: "https://music.apple.com/album/3", startPlaying: true }],
    ]);
  });

  it.each(["resolve", "reject"])(
    "bounds queue waits without overlapping a timed-out operation that later %ss",
    async (settlement) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        let resolveQueue!: () => void;
        let rejectQueue!: (error: Error) => void;
        const { window, musicKit, runTimeouts } = createHarness();
        musicKit.setQueue.mockReturnValueOnce(
          new Promise<void>((resolve, reject) => {
            resolveQueue = resolve;
            rejectQueue = reject;
          }),
        );
        const first = window.__sidra!.openUri(
          "https://music.apple.com/album/1",
        );
        await Promise.resolve();
        const queued = window.__sidra!.openUri(
          "https://music.apple.com/album/2",
        );
        runTimeouts();
        await Promise.all([first, queued]);
        await window.__sidra!.openUri("https://music.apple.com/album/3");
        expect(musicKit.setQueue).toHaveBeenCalledOnce();
        expect(musicKit.play).not.toHaveBeenCalled();
        expect(warn.mock.calls).toEqual(
          Array(3).fill(["[Sidra] failed to open requested media"]),
        );

        if (settlement === "resolve") resolveQueue();
        else rejectQueue(new Error("private request data"));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(musicKit.setQueue).toHaveBeenCalledOnce();
        await window.__sidra!.openUri("https://music.apple.com/album/4");
        expect(musicKit.setQueue.mock.calls).toEqual([
          [{ url: "https://music.apple.com/album/1", startPlaying: true }],
          [{ url: "https://music.apple.com/album/4", startPlaying: true }],
        ]);
        expect(musicKit.play).not.toHaveBeenCalled();
        expect(
          warn.mock.calls.every(
            ([message]) => message === "[Sidra] failed to open requested media",
          ),
        ).toBe(true);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it("clears a completed queue timeout before another request", async () => {
    const { window, musicKit, runTimeouts } = createHarness();
    await window.__sidra!.openUri("https://music.apple.com/album/1");
    runTimeouts();
    await window.__sidra!.openUri("https://music.apple.com/album/2");
    expect(musicKit.setQueue).toHaveBeenCalledTimes(2);
  });

  it.each(["navigation", "instance"])(
    "discards a waiting queue request after %s changes",
    async (change) => {
      let resolveQueue!: () => void;
      const {
        window,
        musicKit,
        globalRegistrations,
        replaceInstance,
        runMonitorCycles,
      } = createHarness();
      musicKit.setQueue.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveQueue = resolve;
        }),
      );
      const first = window.__sidra!.openUri("https://music.apple.com/album/1");
      await Promise.resolve();
      const queued = window.__sidra!.openUri("https://music.apple.com/album/2");
      if (change === "navigation") {
        globalRegistrations
          .find(({ type }) => type === "pagehide")
          ?.listener({});
        globalRegistrations
          .find(({ type }) => type === "pageshow")
          ?.listener({});
      } else {
        replaceInstance();
        runMonitorCycles(1);
      }
      resolveQueue();
      await Promise.all([first, queued]);
      expect(musicKit.setQueue).toHaveBeenCalledOnce();
    },
  );
});

describe("MusicKit Stop", () => {
  function pendingSeekHarness() {
    let resolveSeek!: () => void;
    let rejectSeek!: (error: Error) => void;
    const seek = new Promise<void>((resolve, reject) => {
      resolveSeek = resolve;
      rejectSeek = reject;
    });
    const engineStop = vi.fn();
    const harness = createHarness({
      musicKitOverrides: {
        nowPlayingItem: { id: "song" },
        currentPlaybackDuration: 120,
        seekToTime: vi.fn(() => seek),
        stop: engineStop,
      },
    });
    return { ...harness, resolveSeek, rejectSeek, engineStop };
  }

  it.each(["play", "playPause"])(
    "waits for rewind before %s and preserves the queue",
    async (command) => {
      const { window, bridgeSend, musicKit, resolveSeek, engineStop } =
        pendingSeekHarness();
      const queue = musicKit.queue;
      const stopping = window.__sidra!.stop(1);
      const playing = window.__sidra![command]();
      await Promise.resolve();
      expect(musicKit.pause).toHaveBeenCalledOnce();
      expect(musicKit.seekToTime).toHaveBeenCalledExactlyOnceWith(0);
      expect(musicKit.pause.mock.invocationCallOrder[0]).toBeLessThan(
        musicKit.seekToTime.mock.invocationCallOrder[0],
      );
      expect(musicKit.play).not.toHaveBeenCalled();
      expect(
        bridgeSend.mock.calls.some(
          ([channel]) => channel === "playbackStopped",
        ),
      ).toBe(false);

      resolveSeek();
      await Promise.all([stopping, playing]);
      expect(musicKit.play).toHaveBeenCalledOnce();
      expect(bridgeSend).toHaveBeenCalledWith(
        "playbackStopped",
        { requestId: 1, success: true },
        1,
      );
      expect(engineStop).not.toHaveBeenCalled();
      expect(musicKit.queue).toBe(queue);
    },
  );

  it("coalesces repeated Stop calls and does not rewind an already stopped item", async () => {
    const { window, musicKit, resolveSeek } = pendingSeekHarness();
    const stopping = window.__sidra!.stop(1);
    expect(window.__sidra!.stop(1)).toBe(stopping);
    await Promise.resolve();
    resolveSeek();
    await stopping;
    await window.__sidra!.stop(2);
    expect(musicKit.pause).toHaveBeenCalledOnce();
    expect(musicKit.seekToTime).toHaveBeenCalledOnce();
  });

  it.each(["play", "playPause"])(
    "cancels a waiting %s on Pause without losing Stop completion",
    async (command) => {
      const { window, bridgeSend, musicKit, resolveSeek } =
        pendingSeekHarness();
      const stopping = window.__sidra!.stop(1);
      const playing = window.__sidra![command]();
      await Promise.resolve();
      window.__sidra!.pause();
      resolveSeek();
      await Promise.all([stopping, playing]);
      expect(musicKit.play).not.toHaveBeenCalled();
      expect(bridgeSend).toHaveBeenCalledWith(
        "playbackStopped",
        { requestId: 1, success: true },
        1,
      );
      await window.__sidra!.stop(2);
      expect(musicKit.seekToTime).toHaveBeenCalledOnce();
      await window.__sidra!.play();
      expect(musicKit.play).toHaveBeenCalledOnce();
    },
  );

  it.each(["item", "navigation", "playing"])(
    "clears completed Stop intent after %s changes",
    async (change) => {
      const {
        window,
        musicKit,
        musicKitListeners,
        globalRegistrations,
        resolveSeek,
      } = pendingSeekHarness();
      const stopping = window.__sidra!.stop(1);
      resolveSeek();
      await stopping;
      if (change === "item")
        musicKitListeners.get("nowPlayingItemDidChange")?.({
          item: { id: "other" },
        });
      else if (change === "playing")
        musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });
      else {
        globalRegistrations
          .find(({ type }) => type === "pagehide")
          ?.listener({});
        globalRegistrations
          .find(({ type }) => type === "pageshow")
          ?.listener({});
      }
      await window.__sidra!.stop(2);
      expect(musicKit.pause).toHaveBeenCalledTimes(2);
      expect(musicKit.seekToTime).toHaveBeenCalledTimes(2);
    },
  );

  it("reports seek failure and releases a waiting Play", async () => {
    const { window, bridgeSend, musicKit, rejectSeek } = pendingSeekHarness();
    const stopping = window.__sidra!.stop(1);
    const playing = window.__sidra!.play();
    await Promise.resolve();
    rejectSeek(new Error("seek failed"));
    await Promise.all([stopping, playing]);
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackStopped",
      { requestId: 1, success: false },
      1,
    );
    expect(musicKit.play).toHaveBeenCalledOnce();
  });

  it("releases a waiting Play when the seek never settles and ignores late completion", async () => {
    const { window, bridgeSend, musicKit, runTimeouts, resolveSeek } =
      pendingSeekHarness();
    const stopping = window.__sidra!.stop(1);
    const playing = window.__sidra!.play();
    await Promise.resolve();
    runTimeouts();
    await Promise.all([stopping, playing]);
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackStopped",
      { requestId: 1, success: false },
      1,
    );
    expect(musicKit.play).toHaveBeenCalledOnce();
    bridgeSend.mockClear();
    resolveSeek();
    await Promise.resolve();
    expect(bridgeSend).not.toHaveBeenCalled();
  });

  it.each(["item", "navigation", "instance", "playing"])(
    "discards a pending stop and Play after %s changes",
    async (change) => {
      const {
        window,
        bridgeSend,
        musicKit,
        musicKitListeners,
        globalRegistrations,
        replaceInstance,
        runMonitorCycles,
        resolveSeek,
      } = pendingSeekHarness();
      const stopping = window.__sidra!.stop(1);
      const playing = window.__sidra!.play();
      await Promise.resolve();
      if (change === "item") {
        musicKitListeners.get("nowPlayingItemDidChange")?.({
          item: { id: "other" },
        });
      } else if (change === "navigation") {
        globalRegistrations
          .find(({ type }) => type === "pagehide")
          ?.listener({});
        globalRegistrations
          .find(({ type }) => type === "pageshow")
          ?.listener({});
      } else if (change === "playing") {
        musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });
      } else {
        replaceInstance();
        runMonitorCycles(1);
      }
      resolveSeek();
      await Promise.all([stopping, playing]);
      expect(musicKit.play).not.toHaveBeenCalled();
      const results = bridgeSend.mock.calls.filter(
        ([channel]) => channel === "playbackStopped",
      );
      expect(results).toEqual(
        change === "item" || change === "playing"
          ? [["playbackStopped", { requestId: 1, success: false }, 1]]
          : [],
      );
    },
  );

  it.each([undefined, Infinity, 0])(
    "pauses without an invented seek when duration is %s",
    async (duration) => {
      const { window, bridgeSend, musicKit } = createHarness({
        musicKitOverrides: {
          nowPlayingItem: { id: "radio" },
          currentPlaybackDuration: duration,
        },
      });
      await window.__sidra!.stop(1);
      expect(musicKit.pause).toHaveBeenCalledOnce();
      expect(musicKit.seekToTime).not.toHaveBeenCalled();
      expect(bridgeSend).toHaveBeenCalledWith(
        "playbackStopped",
        { requestId: 1, success: true },
        1,
      );
    },
  );

  it("keeps the position for ordinary Pause followed by Play", async () => {
    const { window, musicKit } = createHarness();
    window.__sidra!.pause();
    await window.__sidra!.play();
    expect(musicKit.pause).toHaveBeenCalledOnce();
    expect(musicKit.play).toHaveBeenCalledOnce();
    expect(musicKit.seekToTime).not.toHaveBeenCalled();
  });
});

describe("MusicKit initial state and capabilities", () => {
  const item = {
    id: "episode",
    attributes: { name: "Episode", playParams: { kind: "radioStation" } },
  };

  it("publishes current metadata, playback state, position and modes on attach", () => {
    const { bridgeSend } = createHarness({
      musicKitOverrides: {
        nowPlayingItem: item,
        playbackState: 3,
        isPlaying: false,
        currentPlaybackDuration: 600,
        currentPlaybackTime: 42,
        repeatMode: 2,
        shuffleMode: 1,
      },
    });

    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackCapabilitiesDidChange",
      {
        canPlay: true,
        canPause: true,
        canSeek: true,
        durationUs: 600_000_000,
      },
      1,
    );
    expect(bridgeSend).toHaveBeenCalledWith(
      "nowPlayingItemDidChange",
      expect.objectContaining({ trackId: "episode", name: "Episode" }),
      1,
    );
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackStateDidChange",
      { status: false, state: 3 },
      1,
    );
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackTimeDidChange",
      42_000_000,
      1,
    );
    expect(bridgeSend).toHaveBeenCalledWith("repeatModeDidChange", 2, 1);
    expect(bridgeSend).toHaveBeenCalledWith("shuffleModeDidChange", 1, 1);
  });

  it("keeps radio seekability unknown without duration and refreshes through the existing poll", () => {
    const { bridgeSend, musicKit, musicKitListeners, runVolumePoll } =
      createHarness({
        musicKitOverrides: { nowPlayingItem: item },
      });
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackCapabilitiesDidChange",
      {
        canPlay: true,
        canPause: true,
        canSeek: null,
        durationUs: null,
      },
      1,
    );
    bridgeSend.mockClear();
    Object.assign(musicKit, { currentPlaybackDuration: 123.456789 });
    musicKitListeners.get("playbackTimeDidChange")?.();
    expect(
      bridgeSend.mock.calls.some(
        ([channel]) => channel === "playbackCapabilitiesDidChange",
      ),
    ).toBe(false);
    runVolumePoll();
    runVolumePoll();
    expect(
      bridgeSend.mock.calls.filter(
        ([channel]) => channel === "playbackCapabilitiesDidChange",
      ),
    ).toEqual([
      [
        "playbackCapabilitiesDidChange",
        {
          canPlay: true,
          canPause: true,
          canSeek: true,
          durationUs: 123_456_789,
        },
        1,
      ],
    ]);
    Object.assign(musicKit, { currentPlaybackDuration: Infinity });
    runVolumePoll();
    expect(bridgeSend).toHaveBeenLastCalledWith(
      "playbackCapabilitiesDidChange",
      {
        canPlay: true,
        canPause: true,
        canSeek: null,
        durationUs: null,
      },
      1,
    );
  });

  it("disables capabilities when the item clears and restores them on item change", () => {
    const { bridgeSend, musicKit, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: item },
    });
    Object.assign(musicKit, { nowPlayingItem: null });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: null });
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackCapabilitiesDidChange",
      {
        canPlay: false,
        canPause: false,
        canSeek: false,
        durationUs: null,
      },
      1,
    );
    Object.assign(musicKit, { nowPlayingItem: item });
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item });
    expect(
      bridgeSend.mock.calls.filter(
        ([channel]) => channel === "playbackCapabilitiesDidChange",
      ),
    ).toHaveLength(3);
  });

  it("uses callable controls as capability evidence", () => {
    const { bridgeSend } = createHarness({
      musicKitOverrides: {
        nowPlayingItem: item,
        currentPlaybackDuration: 600,
        play: undefined,
        pause: undefined,
        seekToTime: undefined,
      },
    });
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackCapabilitiesDidChange",
      {
        canPlay: false,
        canPause: false,
        canSeek: false,
        durationUs: 600_000_000,
      },
      1,
    );
  });

  it("publishes the replacement instance and ignores capability reports from the old instance", () => {
    const {
      bridgeSend,
      musicKit,
      musicKitListeners,
      replaceInstance,
      runMonitorCycles,
    } = createHarness({
      musicKitOverrides: { nowPlayingItem: item },
    });
    const replacement = replaceInstance();
    Object.assign(replacement, {
      nowPlayingItem: null,
      playbackState: 0,
      isPlaying: false,
    });
    runMonitorCycles(1);
    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackCapabilitiesDidChange",
      {
        canPlay: false,
        canPause: false,
        canSeek: false,
        durationUs: null,
      },
      1,
    );
    bridgeSend.mockClear();
    Object.assign(musicKit, { currentPlaybackDuration: 20 });
    musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });
    expect(
      bridgeSend.mock.calls.some(
        ([channel]) => channel === "playbackCapabilitiesDidChange",
      ),
    ).toBe(false);
  });
});

describe("musicKitHook", () => {
  const radioItem = {
    attributes: {
      playParams: { kind: "radioStation" },
      streamingRadioSubType: "Episode",
    },
  };
  const timedSong = {
    title: "Blue Monday",
    performer: "New Order",
    album: "Power, Corruption & Lies",
    links: [
      {
        description: "artworkURL_390x",
        url: "https://is1-ssl.mzstatic.com/image/thumb/radio.jpg",
      },
    ],
    storefrontAdamIds: { gb: "12345" },
  };

  it("forwards complete timed metadata for a live radio station or archived episode", () => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });

    musicKitListeners.get("timedMetadataDidChange")?.(timedSong);

    expect(bridgeSend).toHaveBeenCalledWith(
      "timedMetadataDidChange",
      {
        name: "Blue Monday",
        artistName: "New Order",
        albumName: "Power, Corruption & Lies",
        trackId: "12345",
        playParams: { catalogId: "12345", kind: "song" },
      },
      1,
    );
  });

  it("omits an unsafe catalogue identity from timed metadata", () => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });

    musicKitListeners.get("timedMetadataDidChange")?.({
      ...timedSong,
      storefrontAdamIds: { gb: "123\u0001" },
    });

    expect(bridgeSend).toHaveBeenCalledWith(
      "timedMetadataDidChange",
      {
        name: "Blue Monday",
        artistName: "New Order",
        albumName: "Power, Corruption & Lies",
        trackId: undefined,
        playParams: undefined,
      },
      1,
    );
  });

  it.each([
    ["normalises surrounding whitespace", "  Radio Album  ", "Radio Album"],
    ["omits forbidden controls", "Radio\u202eAlbum", undefined],
  ])("%s in optional album metadata", (_description, album, expected) => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });

    musicKitListeners.get("timedMetadataDidChange")?.({ ...timedSong, album });

    expect(bridgeSend).toHaveBeenCalledWith(
      "timedMetadataDidChange",
      expect.objectContaining({ albumName: expected }),
      1,
    );
  });

  it("marks two distinct radio songs as an initial item and a clean boundary", () => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });
    const listener = musicKitListeners.get("timedMetadataDidChange");

    listener?.(timedSong);
    listener?.({
      ...timedSong,
      title: "Temptation",
      storefrontAdamIds: { gb: "67890" },
    });

    const sends = bridgeSend.mock.calls.filter(
      ([channel]) => channel === "timedMetadataDidChange",
    );
    const player = new Player();
    const transitions: string[] = [];
    player.on("timedMetadataDidChange", (payload) =>
      transitions.push(payload.transition),
    );
    vi.useFakeTimers();
    try {
      player.handleNowPlayingItemDidChange({
        name: "Station",
        playParams: { kind: "radioStation" },
      });
      player.handleTimedMetadataDidChange(sends[0][1]);
      vi.advanceTimersByTime(1500);
      player.handleTimedMetadataDidChange(sends[1][1]);
      expect(transitions).toEqual(["initial", "clean"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores timed metadata outside a radioStation queue item", () => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: {
        nowPlayingItem: { attributes: { playParams: { kind: "song" } } },
      },
    });

    musicKitListeners.get("timedMetadataDidChange")?.(timedSong);

    expect(bridgeSend).not.toHaveBeenCalledWith(
      "timedMetadataDidChange",
      expect.anything(),
      1,
    );
  });

  it("forwards incomplete and repeated radio metadata for main-process classification", () => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });
    const listener = musicKitListeners.get("timedMetadataDidChange");

    listener?.({ ...timedSong, performer: "" });
    listener?.(timedSong);
    listener?.(timedSong);
    listener?.({ ...timedSong, title: "" });
    listener?.(timedSong);

    const sends = bridgeSend.mock.calls.filter(
      ([channel]) => channel === "timedMetadataDidChange",
    );
    expect(sends.filter(([, payload]) => payload !== null)).toHaveLength(3);
    expect(sends.filter(([, payload]) => payload === null)).toHaveLength(2);
  });

  it("preserves distinct catalogue identities end to end for the same artist and title", () => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });
    const listener = musicKitListeners.get("timedMetadataDidChange");
    const withoutId = { ...timedSong, storefrontAdamIds: {} };

    listener?.(withoutId);
    listener?.({ ...withoutId, storefrontAdamIds: { gb: "12345" } });
    listener?.({ ...withoutId, storefrontAdamIds: { gb: "67890" } });

    const sends = bridgeSend.mock.calls.filter(
      ([channel]) => channel === "timedMetadataDidChange",
    );
    expect(sends).toHaveLength(3);

    vi.useFakeTimers();
    try {
      const player = new Player();
      const delivered: Array<{ trackId?: string; transition: string }> = [];
      player.on("timedMetadataDidChange", (payload) => delivered.push(payload));
      player.handleNowPlayingItemDidChange({
        name: "Station",
        playParams: { kind: "radioStation" },
      });

      player.handleTimedMetadataDidChange(sends[0][1]);
      vi.advanceTimersByTime(1500);
      player.handleTimedMetadataDidChange(sends[1][1]);
      vi.advanceTimersByTime(1500);
      player.handleTimedMetadataDidChange(sends[2][1]);

      expect(delivered).toEqual([
        expect.objectContaining({ trackId: undefined, transition: "initial" }),
        expect.objectContaining({ trackId: "67890", transition: "clean" }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for unique artwork links during a radio transition", () => {
    const { bridgeSend, musicKitListeners } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });

    musicKitListeners.get("timedMetadataDidChange")?.({
      ...timedSong,
      links: [timedSong.links[0], timedSong.links[0]],
    });

    expect(bridgeSend).not.toHaveBeenCalledWith(
      "timedMetadataDidChange",
      expect.anything(),
      1,
    );
  });

  it("handles one player command after repeated injection before MusicKit loads", async () => {
    const skipToNextItem = vi.fn();
    const { messageListeners, window } = createHarness({
      musicKitOverrides: { skipToNextItem },
      repeatInjection: true,
    });

    const event = {
      data: { type: "sidra:command", channel: "player:next", args: [] },
      source: window,
    };
    for (const listener of messageListeners) listener(event);
    await Promise.resolve();

    expect(skipToNextItem).toHaveBeenCalledTimes(1);
  });

  it("does not throw when MusicKit.getInstance() throws during injection", () => {
    expect(() =>
      createHarness({ musicKitThrowsAtInjection: true }),
    ).not.toThrow();
  });

  it("still hooks MusicKit after a getInstance() that threw during injection", () => {
    const { musicKitListeners } = createHarness({
      musicKitThrowsAtInjection: true,
    });

    expect(musicKitListeners.has("playbackStateDidChange")).toBe(true);
  });

  it("keeps polling and attaches after getInstance() throws on the first poll", () => {
    // window.MusicKit exists at the first poll, but getInstance() still throws.
    // The poll must survive that lookup, because __sidraHookInjected blocks
    // re-injection and a cleared poll would leave native controls dead.
    const { bridgeSend, musicKit, musicKitListeners, window } = createHarness({
      musicKitThrowsAtFirstPoll: true,
    });

    expect(musicKitListeners.has("playbackStateDidChange")).toBe(true);
    expect(window.__sidraHookedMk).toBe(musicKit);
    expect(bridgeSend).toHaveBeenCalledWith("hookReady", 1, 1);
  });

  it("installs no second message listener when the script is injected again", () => {
    const { messageListeners, reinject } = createHarness();

    expect(messageListeners).toHaveLength(1);

    reinject();

    expect(messageListeners).toHaveLength(1);
  });

  // Claim __sidraHookedMk before attachment can throw.
  // Otherwise the 5-second monitor sees a stale marker and adds another set of listeners on every cycle.
  it("attaches each MusicKit listener once when the IPC bridge is missing", () => {
    const { musicKit, runMonitorCycles } = createHarness({
      bridgeMissing: true,
    });

    const afterInjection = musicKit.addEventListener.mock.calls.length;
    runMonitorCycles(3);

    expect(musicKit.addEventListener.mock.calls.length).toBe(afterInjection);
  });

  it("attaches each MusicKit listener once when a volume read throws", () => {
    const { musicKit, runMonitorCycles } = createHarness({
      volumeThrows: true,
    });

    const afterInjection = musicKit.addEventListener.mock.calls.length;
    runMonitorCycles(3);

    expect(musicKit.addEventListener.mock.calls.length).toBe(afterInjection);
  });

  it("marks the instance as hooked even when the attach throws part way", () => {
    const { musicKit, window } = createHarness({ volumeThrows: true });

    expect(window.__sidraHookedMk).toBe(musicKit);
  });

  it("drops a player command quietly when the initial attach threw", () => {
    // attachSafely() contains the failure and installs the message listener
    // anyway, so the listener is live with no window.__sidra behind it. An
    // unguarded index on undefined throws a TypeError out of the listener.
    const { messageListeners, window } = createHarness({ volumeThrows: true });

    expect(window.__sidra).toBeUndefined();

    const event = {
      data: { type: "sidra:command", channel: "player:next", args: [] },
      source: window,
    };

    expect(() => {
      for (const listener of messageListeners) listener(event);
    }).not.toThrow();
  });

  it("re-attaches once when MusicKit replaces its instance", () => {
    const { musicKit, replaceInstance, runMonitorCycles } = createHarness();

    const before = musicKit.addEventListener.mock.calls.length;
    const replacement = replaceInstance();
    runMonitorCycles(3);

    // The replacement takes one full set of listeners, and the old instance
    // gains none. Three further cycles add nothing, because the marker matches.
    expect(replacement.addEventListener.mock.calls.length).toBe(before);
    expect(musicKit.addEventListener.mock.calls.length).toBe(before);
  });

  it("ignores every event from a replaced instance while the replacement still reports", () => {
    const {
      bridgeSend,
      musicKit,
      musicKitListeners,
      replaceInstance,
      runMonitorCycles,
    } = createHarness({
      musicKitOverrides: { nowPlayingItem: radioItem },
    });
    const stale = new Map(musicKitListeners);
    const replacement = replaceInstance();
    runMonitorCycles(1);
    bridgeSend.mockClear();

    // The old instance keeps its listeners after re-attachment, and its events
    // carry the current document generation, so only the hook can reject them.
    // A delayed empty-item event from it must not clear the replacement's track.
    Object.assign(musicKit, {
      volume: 0.2,
      repeatMode: 1,
      shuffleMode: 1,
      currentPlaybackTime: 9,
    });
    stale.get("nowPlayingItemDidChange")?.({ item: null });
    stale.get("playbackStateDidChange")?.({ state: 0 });
    stale.get("playbackTimeDidChange")?.();
    stale.get("repeatModeDidChange")?.();
    stale.get("shuffleModeDidChange")?.();
    stale.get("playbackVolumeDidChange")?.();
    stale.get("timedMetadataDidChange")?.(timedSong);
    expect(bridgeSend).not.toHaveBeenCalled();

    const fresh = new Map(replacement.addEventListener.mock.calls);
    Object.assign(replacement, { volume: 0.3 });
    fresh.get("playbackVolumeDidChange")?.();
    fresh.get("nowPlayingItemDidChange")?.({
      item: { id: "next-song", attributes: { name: "Next" } },
    });
    expect(bridgeSend).toHaveBeenCalledWith("volumeDidChange", 0.3, 1);
    expect(bridgeSend).toHaveBeenCalledWith(
      "nowPlayingItemDidChange",
      expect.objectContaining({ trackId: "next-song" }),
      1,
    );
  });

  it("reports explicit media session position state on playback time changes", () => {
    const { mediaSession, musicKitListeners } = createHarness({
      musicKitOverrides: {
        currentPlaybackDuration: 180,
        currentPlaybackTime: 42,
      },
    });

    expect(() =>
      musicKitListeners.get("playbackTimeDidChange")?.(),
    ).not.toThrow();

    expect(mediaSession.setPositionState).toHaveBeenCalledWith({
      duration: 180,
      playbackRate: 1,
      position: 42,
    });
  });

  it("clears media session position state when the now-playing item becomes null", () => {
    const { mediaSession, musicKitListeners } = createHarness();

    expect(() =>
      musicKitListeners.get("nowPlayingItemDidChange")?.({ item: null }),
    ).not.toThrow();

    expect(mediaSession.setPositionState).toHaveBeenCalledWith();
  });

  it.each([0, undefined])(
    "clears media session position state when duration is %s",
    (currentPlaybackDuration) => {
      const { mediaSession, musicKitListeners } = createHarness({
        musicKitOverrides: {
          currentPlaybackDuration,
          currentPlaybackTime: 42,
        },
      });

      expect(() =>
        musicKitListeners.get("playbackTimeDidChange")?.(),
      ).not.toThrow();

      expect(mediaSession.setPositionState).toHaveBeenCalledWith();
    },
  );

  it("still forwards playback events over IPC when navigator.mediaSession is unavailable", () => {
    // Position-state failures must not suppress IPC forwarding to integrations.
    // Assert the sends because a caught exception alone does not prove that the listener completes.
    const { bridgeSend, musicKitListeners } = createHarness({
      navigatorOverrides: {},
      musicKitOverrides: {
        currentPlaybackDuration: 180,
        currentPlaybackTime: 42,
      },
    });

    musicKitListeners.get("playbackTimeDidChange")?.();
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: null });

    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackTimeDidChange",
      42 * 1_000_000,
      1,
    );
    expect(bridgeSend).toHaveBeenCalledWith("nowPlayingItemDidChange", null, 1);
  });

  it("still forwards playback events over IPC when setPositionState is missing", () => {
    // A mediaSession object does not guarantee a setPositionState method.
    // Both calls catch exceptions, so IPC sends establish that a missing method does not interrupt forwarding.
    const { bridgeSend, musicKitListeners } = createHarness({
      navigatorOverrides: { mediaSession: {} },
      musicKitOverrides: {
        currentPlaybackDuration: 180,
        currentPlaybackTime: 42,
      },
    });

    musicKitListeners.get("playbackTimeDidChange")?.();
    musicKitListeners.get("nowPlayingItemDidChange")?.({ item: null });

    expect(bridgeSend).toHaveBeenCalledWith(
      "playbackTimeDidChange",
      42 * 1_000_000,
      1,
    );
    expect(bridgeSend).toHaveBeenCalledWith("nowPlayingItemDidChange", null, 1);
  });

  it("reports the item duration in seconds when the playback duration is unavailable", () => {
    const { mediaSession, musicKitListeners } = createHarness({
      musicKitOverrides: {
        currentPlaybackDuration: undefined,
        currentPlaybackTime: 42,
        nowPlayingItem: { attributes: { durationInMillis: 180_000 } },
      },
    });

    expect(() =>
      musicKitListeners.get("playbackTimeDidChange")?.(),
    ).not.toThrow();

    expect(mediaSession.setPositionState).toHaveBeenCalledWith({
      duration: 180,
      playbackRate: 1,
      position: 42,
    });
  });

  it("prefers the playback duration over the item duration when both are usable", () => {
    const { mediaSession, musicKitListeners } = createHarness({
      musicKitOverrides: {
        currentPlaybackDuration: 180,
        currentPlaybackTime: 42,
        nowPlayingItem: { attributes: { durationInMillis: 999_000 } },
      },
    });

    expect(() =>
      musicKitListeners.get("playbackTimeDidChange")?.(),
    ).not.toThrow();

    expect(mediaSession.setPositionState).toHaveBeenCalledWith({
      duration: 180,
      playbackRate: 1,
      position: 42,
    });
  });

  it("clamps a position that runs past the duration", () => {
    const { mediaSession, musicKitListeners } = createHarness({
      musicKitOverrides: {
        currentPlaybackDuration: 180,
        currentPlaybackTime: 200,
      },
    });

    expect(() =>
      musicKitListeners.get("playbackTimeDidChange")?.(),
    ).not.toThrow();

    expect(mediaSession.setPositionState).toHaveBeenCalledWith({
      duration: 180,
      playbackRate: 1,
      position: 180,
    });
  });

  it("clears media session position state rather than reporting a negative position", () => {
    const { mediaSession, musicKitListeners } = createHarness({
      musicKitOverrides: {
        currentPlaybackDuration: 180,
        currentPlaybackTime: -5,
      },
    });

    expect(() =>
      musicKitListeners.get("playbackTimeDidChange")?.(),
    ).not.toThrow();

    expect(mediaSession.setPositionState).toHaveBeenCalledWith();
    expect(mediaSession.setPositionState).not.toHaveBeenCalledWith(
      expect.objectContaining({ position: -5 }),
    );
  });

  it("forwards a MusicKit volume change over the volumeDidChange IPC channel", () => {
    // Attachment already sends volume 1. Change the volume so that an attachment send cannot satisfy the listener assertion.
    const { bridgeSend, musicKit, musicKitListeners } = createHarness();

    musicKit.volume = 0.42;
    musicKitListeners.get("playbackVolumeDidChange")?.();

    expect(bridgeSend).toHaveBeenCalledWith("volumeDidChange", 0.42, 1);
  });

  it.each([
    ["music", musicVolumeTarget],
    ["classical", classicalVolumeTarget],
  ])(
    "lowers the volume a step when the wheel turns down over the %s volume control",
    (_service, makeTarget) => {
      const { dispatchWheel, musicKit } = createHarness({
        musicKitOverrides: { volume: 0.5 },
      });

      const event = dispatchWheel({ deltaY: 100, target: makeTarget() });

      expect(musicKit.volume).toBe(0.45);
      expect(event.preventDefault).toHaveBeenCalled();
    },
  );

  it("raises the volume a step when the wheel turns up over the volume control", () => {
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.5 },
    });

    dispatchWheel({ deltaY: -100, target: musicVolumeTarget() });

    expect(musicKit.volume).toBe(0.55);
  });

  it("leaves the volume and the page scroll alone away from the volume control", () => {
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.5 },
    });

    const event = dispatchWheel({ deltaY: 100, target: nonVolumeTarget() });

    expect(musicKit.volume).toBe(0.5);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("leaves a Ctrl+wheel zoom over the volume control alone", () => {
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.5 },
    });

    const event = dispatchWheel({
      ctrlKey: true,
      deltaY: 100,
      target: musicVolumeTarget(),
    });

    expect(musicKit.volume).toBe(0.5);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("clamps the volume at 0 when the wheel turns down past silence", () => {
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.02 },
    });

    dispatchWheel({ deltaY: 100, target: musicVolumeTarget() });

    expect(musicKit.volume).toBe(0);
  });

  it("clamps the volume at 1 when the wheel turns up past full", () => {
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.98 },
    });

    dispatchWheel({ deltaY: -100, target: musicVolumeTarget() });

    expect(musicKit.volume).toBe(1);
  });

  it("rounds away the binary floating point artefact of a step", () => {
    // 0.7 - 0.05 is 0.6499999999999999, which a volume readout would show as
    // 64% and MPRIS would report unrounded.
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.7 },
    });

    dispatchWheel({ deltaY: 100, target: musicVolumeTarget() });

    expect(musicKit.volume).toBe(0.65);
  });

  it("accumulates two half-notch wheel events into one volume step", () => {
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.5 },
    });
    const target = musicVolumeTarget();

    dispatchWheel({ deltaY: 50, target });

    expect(musicKit.volume).toBe(0.5);

    dispatchWheel({ deltaY: 50, target });

    expect(musicKit.volume).toBe(0.45);
  });

  it("steps immediately when the wheel direction reverses mid-accumulation", () => {
    const { dispatchWheel, musicKit } = createHarness({
      musicKitOverrides: { volume: 0.5 },
    });

    const target = musicVolumeTarget();

    dispatchWheel({ deltaY: -50, target });
    dispatchWheel({ deltaY: 100, target });

    expect(musicKit.volume).toBe(0.45);
  });

  // preventDefault requires a non-passive listener. Keep it on the control so only that region needs main-thread scrolling.
  // A window or document listener moves all scrolling off the compositor thread, even when the handler ignores unrelated wheel events.
  it("registers no wheel listener on window", () => {
    const { globalRegistrations } = createHarness();

    expect(
      globalRegistrations.filter((entry) => entry.type === "wheel"),
    ).toEqual([]);
  });

  it("registers the wheel listener on the volume control, non-passive", () => {
    const { hoverOver } = createHarness();
    const target = musicVolumeTarget();

    hoverOver(target);

    const registrations = wheelRegistrations(target);
    expect(registrations).toHaveLength(1);
    expect(registrations[0].options).toEqual({ passive: false });
    // On the control itself, so the non-fast-scrollable region is its own box.
    expect(volumeControl(target).registrations).toHaveLength(1);
  });

  it("registers the pointerover listener as passive so scrolling is unaffected", () => {
    const { globalRegistrations } = createHarness();

    const pointerOver = globalRegistrations.filter(
      (entry) => entry.type === "pointerover",
    );
    expect(pointerOver).toHaveLength(1);
    expect(pointerOver[0].options).toEqual({ passive: true });
  });

  it("binds nothing until the pointer reaches the control", () => {
    const { globalRegistrations } = createHarness();
    const target = musicVolumeTarget();

    expect(wheelRegistrations(target)).toEqual([]);
    expect(
      globalRegistrations.some((entry) => entry.type === "pointerover"),
    ).toBe(true);
  });

  it("leaves the pointer over a non-volume element unbound", () => {
    const { hoverOver } = createHarness();
    const target = nonVolumeTarget();

    hoverOver(target);

    expect(wheelRegistrations(target)).toEqual([]);
  });

  it("binds once however often the pointer re-enters the same control", () => {
    const { hoverOver } = createHarness();
    const target = musicVolumeTarget();

    hoverOver(target);
    hoverOver(target);
    hoverOver(target);

    expect(wheelRegistrations(target)).toHaveLength(1);
  });

  // Apple Music replaces the player bar on navigation and on a service switch,
  // so the binding has to move rather than accumulate on dead elements.
  it("moves the listener to a replacement control and releases the old one", () => {
    const { hoverOver } = createHarness();
    const first = musicVolumeTarget();
    const second = musicVolumeTarget();

    hoverOver(first);
    hoverOver(second);

    expect(wheelRegistrations(first)).toEqual([]);
    expect(wheelRegistrations(second)).toHaveLength(1);
  });

  it("installs no second pointerover listener when the script is injected again", () => {
    const { reinject, pointerOverListeners } = createHarness();

    reinject();

    expect(pointerOverListeners).toHaveLength(1);
  });

  it("clears media session position state for a radio stream with no duration", () => {
    const { mediaSession, musicKitListeners } = createHarness({
      musicKitOverrides: {
        currentPlaybackDuration: Number.POSITIVE_INFINITY,
        currentPlaybackTime: 42,
        nowPlayingItem: { attributes: {} },
      },
    });

    expect(() =>
      musicKitListeners.get("playbackTimeDidChange")?.(),
    ).not.toThrow();

    expect(mediaSession.setPositionState).toHaveBeenCalledWith();
  });
  // A shuffle click makes Apple redraw the whole Up next list for seconds. With the panel closed
  // the click is cheap, so the first click closes the panel, the clicks are counted, one real click
  // is made for an odd count, and the panel opens again.
  describe("shuffle clicks with Up next open", () => {
    const AREA = { x: 315, y: 715 };
    const elsewhere = () => nonVolumeTarget();
    const setup = (open = true) => {
      const harness = createHarness();
      const panel = upNextButtonTarget(open);
      harness.setUpNextButton(panel);
      return { ...harness, panel, button: shuffleButtonTarget() };
    };

    it("registers one capture-phase click and one dblclick listener, also after a second injection", () => {
      const { globalRegistrations, reinject } = createHarness();
      reinject();

      for (const type of ["click", "dblclick"]) {
        const found = globalRegistrations.filter((entry) => entry.type === type);
        expect(found).toHaveLength(1);
        expect(found[0].options).toBe(true);
      }
    });

    it("leaves a shuffle click alone while the panel is closed", () => {
      const { dispatchClick, button, panel, pendingTimeoutCount } = setup(false);

      const event = dispatchClick({ target: button });

      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(panel.click).not.toHaveBeenCalled();
      expect(pendingTimeoutCount()).toBe(0);
    });

    it("leaves a shuffle click alone when there is no Up next button on the page", () => {
      const { dispatchClick, button, setUpNextButton } = setup();
      setUpNextButton(null);

      const event = dispatchClick({ target: button });

      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("closes the panel on the first click and holds the click back", () => {
      const { dispatchClick, button, panel } = setup();

      const event = dispatchClick({ target: button, ...AREA });

      expect(event.stopImmediatePropagation).toHaveBeenCalledTimes(1);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
      expect(panel.click).toHaveBeenCalledTimes(1);
      expect(button.click).not.toHaveBeenCalled();
    });

    it("makes one click for one held click, then opens the panel again", () => {
      const { dispatchClick, button, panel, runNextTimeout } = setup();

      dispatchClick({ target: button, ...AREA });
      runNextTimeout();
      expect(button.click).toHaveBeenCalledTimes(1);
      expect(panel.click).toHaveBeenCalledTimes(1);

      runNextTimeout();
      expect(panel.click).toHaveBeenCalledTimes(2);
      expect(panel.tokens).toContain("active");
    });

    it("makes no click for an even count, which cancels out, and still opens the panel", () => {
      const { dispatchClick, button, panel, runTimeouts } = setup();

      for (let i = 0; i < 6; i++) dispatchClick({ target: button, ...AREA });
      runTimeouts();

      expect(button.click).not.toHaveBeenCalled();
      expect(panel.click).toHaveBeenCalledTimes(2);
    });

    it("makes exactly one click for an odd count", () => {
      const { dispatchClick, button, runTimeouts } = setup();

      for (let i = 0; i < 9; i++) dispatchClick({ target: button, ...AREA });
      runTimeouts();

      expect(button.click).toHaveBeenCalledTimes(1);
    });

    it("closes the panel once however many clicks arrive", () => {
      const { dispatchClick, button, panel } = setup();

      for (let i = 0; i < 9; i++) dispatchClick({ target: button, ...AREA });

      expect(panel.click).toHaveBeenCalledTimes(1);
    });

    it("waits for the clicks to stop: each click restarts the settle timer, with one timer pending", () => {
      const { dispatchClick, button, pendingTimeoutCount } = setup();

      for (let i = 0; i < 5; i++) dispatchClick({ target: button, ...AREA });

      expect(pendingTimeoutCount()).toBe(1);
    });

    it("counts a click inside the area the button left as a shuffle click, and keeps it from the page under it", () => {
      const { dispatchClick, button, runNextTimeout } = setup();
      dispatchClick({ target: button, ...AREA });

      const under = dispatchClick({ target: elsewhere(), ...AREA });
      runNextTimeout();

      expect(under.stopImmediatePropagation).toHaveBeenCalledTimes(1);
      expect(under.preventDefault).toHaveBeenCalledTimes(1);
      // Two clicks cancel out.
      expect(button.click).not.toHaveBeenCalled();
    });

    it("leaves a click outside that area alone while the panel is closed", () => {
      const { dispatchClick, button } = setup();
      dispatchClick({ target: button, ...AREA });

      const event = dispatchClick({ target: elsewhere(), x: 900, y: 100 });

      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("counts the shuffle button itself wherever it moved to", () => {
      const { dispatchClick, button, runNextTimeout } = setup();
      dispatchClick({ target: button, ...AREA });

      const moved = dispatchClick({ target: shuffleButtonTarget(), x: 600, y: 715 });
      runNextTimeout();

      expect(moved.stopImmediatePropagation).toHaveBeenCalledTimes(1);
      expect(button.click).not.toHaveBeenCalled();
    });

    it("keeps a double click inside the area from reaching the page", () => {
      const { dispatchClick, button } = setup();
      dispatchClick({ target: button, ...AREA });

      const inside = dispatchClick({ target: elsewhere(), type: "dblclick", ...AREA });
      const outside = dispatchClick({ target: elsewhere(), type: "dblclick", x: 900, y: 100 });

      expect(inside.stopImmediatePropagation).toHaveBeenCalledTimes(1);
      expect(outside.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("leaves a double click alone when no shuffle click closed the panel", () => {
      const { dispatchClick } = setup();

      const event = dispatchClick({ target: elsewhere(), type: "dblclick", ...AREA });

      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("does not open the panel again when the person opened or closed it themselves", () => {
      const { dispatchClick, button, panel, runTimeouts } = setup();
      dispatchClick({ target: button, ...AREA });

      dispatchClick({ target: panel });
      runTimeouts();

      // One close by the guard, and the person's own click is not one of the mock's calls.
      expect(panel.click).toHaveBeenCalledTimes(1);
    });

    // The held clicks must be made while the list is off the page. After the person's own click the
    // panel is open again, and a shuffle click then is the redraw this guard avoids.
    it("makes the held shuffle clicks before the person's own Up next click goes through", () => {
      const { dispatchClick, button, panel, pendingTimeoutCount } = setup();
      dispatchClick({ target: button, ...AREA });
      const clicksWhenPanelOpens: number[] = [];

      const own = dispatchClick({ target: panel });
      clicksWhenPanelOpens.push(button.click.mock.calls.length);

      expect(clicksWhenPanelOpens).toEqual([1]);
      expect(own.stopImmediatePropagation).not.toHaveBeenCalled();
      expect(pendingTimeoutCount()).toBe(0);
    });

    it("makes no shuffle click for an even held count when the person clicks Up next", () => {
      const { dispatchClick, button, panel } = setup();
      dispatchClick({ target: button, ...AREA });
      dispatchClick({ target: button, ...AREA });

      dispatchClick({ target: panel });

      expect(button.click).not.toHaveBeenCalled();
    });

    it("makes nothing for a click on Up next when no shuffle click is held", () => {
      const { dispatchClick, panel, pendingTimeoutCount } = setup();

      dispatchClick({ target: panel });

      expect(pendingTimeoutCount()).toBe(0);
    });

    it("does not click the panel open when it is already open at the end", () => {
      const { dispatchClick, button, panel, runTimeouts } = setup();
      dispatchClick({ target: button, ...AREA });
      panel.tokens.push("active");

      runTimeouts();

      expect(panel.click).toHaveBeenCalledTimes(1);
    });

    it("never touches a click made by script", () => {
      const { dispatchClick, button, panel, pendingTimeoutCount } = setup();

      const event = dispatchClick({ target: button, trusted: false });

      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
      expect(panel.click).not.toHaveBeenCalled();
      expect(pendingTimeoutCount()).toBe(0);
    });

    it("leaves a click on any other control alone", () => {
      const { dispatchClick, panel, pendingTimeoutCount } = setup();

      const event = dispatchClick({ target: elsewhere(), ...AREA });

      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
      expect(panel.click).not.toHaveBeenCalled();
      expect(pendingTimeoutCount()).toBe(0);
    });

    it("falls back to MusicKit when the button has left the page", () => {
      const { dispatchClick, button, musicKit, runNextTimeout } = setup();
      Object.assign(musicKit, { shuffleMode: 0 });
      Object.assign(button, { isConnected: false });
      dispatchClick({ target: button, ...AREA });

      runNextTimeout();

      expect(button.click).not.toHaveBeenCalled();
      expect(musicKit.shuffleMode).toBe(1);
    });

    it("asks for the settle, reopen and area delays the page needs", () => {
      const { dispatchClick, button, runNextTimeout, pendingTimeoutDelays, advanceClock } = setup();

      dispatchClick({ target: button, ...AREA });
      expect(pendingTimeoutDelays()).toEqual([100]);
      runNextTimeout();
      expect(pendingTimeoutDelays()).toEqual([1000]);

      // The old area counts as the button for 600 ms after the last held click, and not after.
      advanceClock(599);
      expect(dispatchClick({ target: elsewhere(), ...AREA }).stopImmediatePropagation).toHaveBeenCalledTimes(1);
    });

    it("stops treating the old area as the button 600 ms after the last held click", () => {
      const { dispatchClick, button, advanceClock } = setup();
      dispatchClick({ target: button, ...AREA });

      advanceClock(601);
      const late = dispatchClick({ target: elsewhere(), ...AREA });
      const lateDouble = dispatchClick({ target: elsewhere(), type: "dblclick", ...AREA });

      expect(late.stopImmediatePropagation).not.toHaveBeenCalled();
      expect(lateDouble.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("restarts the 600 ms for every held click", () => {
      const { dispatchClick, button, advanceClock } = setup();
      dispatchClick({ target: button, ...AREA });
      advanceClock(500);
      dispatchClick({ target: button, ...AREA });
      advanceClock(500);

      const under = dispatchClick({ target: elsewhere(), ...AREA });

      expect(under.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    });

    it("leaves the panel closed and the click alone when the person clicks something else meanwhile", () => {
      const { dispatchClick, button, panel, runTimeouts } = setup();
      dispatchClick({ target: button, ...AREA });

      // Lyrics, or anything outside the old area: Apple's own click goes through.
      const other = dispatchClick({ target: elsewhere(), x: 900, y: 100 });
      runTimeouts();

      expect(other.stopImmediatePropagation).not.toHaveBeenCalled();
      expect(other.preventDefault).not.toHaveBeenCalled();
      // The click already held is still made, and the panel is not opened over what they chose.
      expect(button.click).toHaveBeenCalledTimes(1);
      expect(panel.click).toHaveBeenCalledTimes(1);
    });

    it("still makes the held click with the button when the person clicks something else, then Up next, before it settles", () => {
      const { dispatchClick, button, panel, musicKit } = setup();
      Object.assign(musicKit, { shuffleMode: 0 });
      dispatchClick({ target: button, ...AREA });

      dispatchClick({ target: elsewhere(), x: 900, y: 100 });
      dispatchClick({ target: panel });

      expect(button.click).toHaveBeenCalledTimes(1);
      expect(musicKit.shuffleMode).toBe(0);
    });

    it("ends the hold on a click on Up next by the person, so the old area is the page's again", () => {
      const { dispatchClick, button, panel } = setup();
      dispatchClick({ target: button, ...AREA });
      dispatchClick({ target: panel });

      const under = dispatchClick({ target: elsewhere(), ...AREA });

      expect(under.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("does not count a keyboard click, which has no pointer position, as a click in the old area", () => {
      const { dispatchClick, button } = setup();
      dispatchClick({ target: button, ...AREA });

      const keyboard = dispatchClick({ target: elsewhere(), detail: 0, ...AREA });

      expect(keyboard.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("does not count anything as inside an old area that has no size", () => {
      const { dispatchClick, button } = setup();
      Object.assign(button, { getBoundingClientRect: () => ({ bottom: 0, left: 0, right: 0, top: 0 }) });
      dispatchClick({ target: button, x: 0, y: 0 });

      const under = dispatchClick({ target: elsewhere(), x: 0, y: 0 });

      expect(under.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("never touches a double click made by script", () => {
      const { dispatchClick, button } = setup();
      dispatchClick({ target: button, ...AREA });

      const scripted = dispatchClick({ target: elsewhere(), type: "dblclick", trusted: false, ...AREA });

      expect(scripted.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it("takes a shuffle click made between the settle and the reopen as a new burst and opens the panel once", () => {
      const { dispatchClick, button, panel, runNextTimeout, pendingTimeoutDelays } = setup();
      dispatchClick({ target: button, ...AREA });
      runNextTimeout(); // settle: one real click, reopen now pending

      dispatchClick({ target: button, ...AREA });
      // The reopen that was waiting is gone, so the panel cannot open in the middle of the burst.
      expect(pendingTimeoutDelays()).toEqual([100]);
      runNextTimeout(); // second settle
      runNextTimeout(); // reopen

      expect(button.click).toHaveBeenCalledTimes(2);
      // One close at the start and one reopen at the end.
      expect(panel.click).toHaveBeenCalledTimes(2);
    });

    it("still opens the panel again when the held click throws", () => {
      const { dispatchClick, button, panel, runNextTimeout } = setup();
      button.click.mockImplementation(() => {
        throw new Error("click failed");
      });
      dispatchClick({ target: button, ...AREA });

      expect(() => runNextTimeout()).toThrow("click failed");
      runNextTimeout();

      expect(panel.click).toHaveBeenCalledTimes(2);
    });

    it("counts from zero for the next burst", () => {
      const { dispatchClick, button, runTimeouts } = setup();

      dispatchClick({ target: button, ...AREA });
      runTimeouts();
      dispatchClick({ target: button, ...AREA });
      dispatchClick({ target: button, ...AREA });
      runTimeouts();

      expect(button.click).toHaveBeenCalledTimes(1);
    });
  });
});

describe("idle playback lease release", () => {
  function sendRelease(harness: ReturnType<typeof createHarness>): void {
    for (const listener of harness.messageListeners) {
      listener({
        source: harness.window,
        data: {
          type: "sidra:command",
          channel: "player:releasePlayback",
          args: [],
        },
      });
    }
  }

  it("calls mk.stop() while paused and restores the saved position on resume", async () => {
    const stop = vi.fn(() => Promise.resolve());
    const track = { id: "track-1", attributes: { durationInMillis: 240_000 } };
    const harness = createHarness({
      musicKitOverrides: {
        isPlaying: false,
        playbackState: 3,
        currentPlaybackDuration: 240,
        currentPlaybackTime: 95,
        nowPlayingItem: track,
        stop,
      },
    });

    sendRelease(harness);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));

    Object.assign(harness.musicKit, {
      isPlaying: true,
      playbackState: 2,
      currentPlaybackTime: 0,
    });
    harness.musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });

    expect(harness.musicKit.seekToTime).toHaveBeenCalledTimes(1);
    expect(harness.musicKit.seekToTime).toHaveBeenCalledWith(95);
  });

  it.each([
    ["playing", { isPlaying: true, playbackState: 2 }],
    ["stopped", { isPlaying: false, playbackState: 4 }],
  ])("skips mk.stop() when playback is %s", async (_label, overrides) => {
    const stop = vi.fn(() => Promise.resolve());
    const harness = createHarness({
      musicKitOverrides: {
        currentPlaybackDuration: 240,
        currentPlaybackTime: 60,
        nowPlayingItem: { id: "track-1", attributes: { durationInMillis: 240_000 } },
        stop,
        ...overrides,
      },
    });

    sendRelease(harness);
    await Promise.resolve();
    await Promise.resolve();

    expect(stop).not.toHaveBeenCalled();
  });

  it("drops the saved resume position when switching to a different track", async () => {
    const stop = vi.fn(() => Promise.resolve());
    const first = { id: "track-1", attributes: { durationInMillis: 240_000 } };
    const second = { id: "track-2", attributes: { durationInMillis: 180_000 } };
    const harness = createHarness({
      musicKitOverrides: {
        isPlaying: false,
        playbackState: 3,
        currentPlaybackDuration: 240,
        currentPlaybackTime: 95,
        nowPlayingItem: first,
        stop,
      },
    });

    sendRelease(harness);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));

    Object.assign(harness.musicKit, { nowPlayingItem: second, currentPlaybackTime: 0 });
    harness.musicKitListeners.get("nowPlayingItemDidChange")?.({ item: second });
    Object.assign(harness.musicKit, { isPlaying: true, playbackState: 2 });
    harness.musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });

    expect(harness.musicKit.seekToTime).not.toHaveBeenCalled();
  });

  it("does not seek on resume for live radio streams without finite duration", async () => {
    const stop = vi.fn(() => Promise.resolve());
    const station = { id: "ra.1", attributes: { playParams: { kind: "radioStation" } } };
    const harness = createHarness({
      musicKitOverrides: {
        isPlaying: false,
        playbackState: 3,
        currentPlaybackDuration: Number.POSITIVE_INFINITY,
        currentPlaybackTime: 42,
        nowPlayingItem: station,
        stop,
      },
    });

    sendRelease(harness);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));

    Object.assign(harness.musicKit, { isPlaying: true, playbackState: 2, currentPlaybackTime: 0 });
    harness.musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });

    expect(harness.musicKit.seekToTime).not.toHaveBeenCalled();
  });

  it("discards pending resume position if another control runs while mk.stop() is in flight", async () => {
    let resolveStop!: () => void;
    const stop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = resolve;
        }),
    );
    const track = { id: "track-1", attributes: { durationInMillis: 240_000 } };
    const harness = createHarness({
      musicKitOverrides: {
        isPlaying: false,
        playbackState: 3,
        currentPlaybackDuration: 240,
        currentPlaybackTime: 95,
        nowPlayingItem: track,
        stop,
      },
    });

    sendRelease(harness);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));

    // A concurrent Stop arrives while mk.stop() is still pending.
    for (const listener of harness.messageListeners) {
      listener({
        source: harness.window,
        data: {
          type: "sidra:command",
          channel: "player:stop",
          args: [1],
        },
      });
    }

    resolveStop();
    await vi.waitFor(() =>
      expect(harness.musicKit.seekToTime).toHaveBeenCalledWith(0),
    );
    harness.musicKit.seekToTime.mockClear();

    Object.assign(harness.musicKit, {
      isPlaying: true,
      playbackState: 2,
      currentPlaybackTime: 0,
    });
    harness.musicKitListeners.get("playbackStateDidChange")?.({ state: 2 });

    expect(harness.musicKit.seekToTime).not.toHaveBeenCalled();
  });
});
