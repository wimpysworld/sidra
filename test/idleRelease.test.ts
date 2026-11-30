import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { app } from "electron";

import { PlaybackState } from "../src/player";
import type { IntegrationContext } from "../src/player";
import { FakePlayer } from "./mocks/player";
import { quit } from "./mocks/appLifecycle";

type IdleReleaseModule = typeof import("../src/idleRelease");

describe("idleRelease", () => {
  let player: FakePlayer;
  let send: ReturnType<typeof vi.fn>;
  let destroyed: boolean;
  let idleRelease: IdleReleaseModule;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.mocked(app.on).mockClear();
    vi.resetModules();

    player = new FakePlayer();
    send = vi.fn();
    destroyed = false;

    const fakeWindow = {
      isDestroyed: () => destroyed,
      get webContents() {
        if (destroyed) throw new Error("Object has been destroyed");
        return {
          isDestroyed: () => false,
          send,
        };
      },
    };

    idleRelease = await import("../src/idleRelease");
    idleRelease.init({
      player,
      getMainWindow: () => fakeWindow,
    } as unknown as IntegrationContext);
  });

  afterEach(() => {
    quit();
    vi.useRealTimers();
  });

  it("sends player:releasePlayback after a sustained pause", () => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS - 1);
    expect(send).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("player:releasePlayback");
  });

  it("does not postpone expiry on repeated Paused reports", () => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS / 2);
    player.emitPlaybackState(PlaybackState.Paused);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS / 2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("player:releasePlayback");
  });

  it("cancels release when playback resumes before timeout", () => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS - 1000);
    player.emitPlaybackState(PlaybackState.Playing);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS * 2);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    PlaybackState.Stopped,
    PlaybackState.Ended,
    PlaybackState.Completed,
    PlaybackState.None,
  ])("cancels release when state moves to %i before timeout", (nextState) => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS / 2);
    player.emitPlaybackState(nextState);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS);
    expect(send).not.toHaveBeenCalled();
  });

  it("cancels a pending timer on reset()", () => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS / 2);
    idleRelease.reset();

    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS);
    expect(send).not.toHaveBeenCalled();
  });

  it("re-arms cleanly on a subsequent pause after a release", () => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);
    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS);
    expect(send).toHaveBeenCalledTimes(1);

    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);
    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("drops the command without throwing when the window has been destroyed", () => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);
    destroyed = true;

    expect(() =>
      vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS),
    ).not.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("removes listeners and stops timers on will-quit", () => {
    player.emitPlaybackState(PlaybackState.Playing);
    player.emitPlaybackState(PlaybackState.Paused);

    quit();

    expect(player.eventNames()).toEqual([]);
    vi.advanceTimersByTime(idleRelease.IDLE_RELEASE_TIMEOUT_MS * 2);
    expect(send).not.toHaveBeenCalled();
  });

  it("ignores repeat init calls", () => {
    idleRelease.init({
      player,
      getMainWindow: () => null,
    } as unknown as IntegrationContext);

    expect(player.listenerCount("playbackStateDidChange")).toBe(1);
  });
});
