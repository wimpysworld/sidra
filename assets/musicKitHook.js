(function () {
  // Keep this flag for the document lifetime to prevent duplicate message and pointerover listeners.
  // The five-second monitor handles MusicKit instance replacement without re-injection.
  if (window.__sidraHookInjected) return;
  window.__sidraHookInjected = true;
  const injectedDocumentGeneration = __SIDRA_DOCUMENT_GENERATION__;
  const serviceHosts = new Set(__SIDRA_SERVICE_HOSTS__);

  const waitForMK = setInterval(() => {
    if (!window.MusicKit) return;
    // MusicKit can be present while getInstance() still throws during its own
    // initialisation. Resolve the instance before clearing the poll: a throw
    // after the clear would end setup for the document lifetime, because
    // __sidraHookInjected blocks re-injection.
    let mk;
    try {
      mk = MusicKit.getInstance();
    } catch (_) {
      return;
    }
    clearInterval(waitForMK);

    /** @type {number | null} Timer ID for the volume polling fallback. */
    let volumePollTimer = null;
    let documentGeneration = 0;
    let documentActive = true;
    let instanceGeneration = 0;
    let resetStopForDocument = () => {};
    window.addEventListener("pagehide", () => {
      documentGeneration += 1;
      documentActive = false;
      resetStopForDocument();
    });
    window.addEventListener("pageshow", () => {
      documentActive = true;
    });
    const unsafeTimedText =
      /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

    /**
     * Send to the main process, tolerating an absent bridge.
     *
     * The injected hook cannot assume that the preload bridge exists.
     * Guard every send, including the initial volume report, against an absent bridge.
     *
     * @param {string} channel - IPC channel name
     * @param {unknown} [payload] - Channel payload
     * @returns {void}
     */
    function sendToMain(channel, payload) {
      const bridge = window.AMWrapper;
      if (!bridge || !bridge.ipcRenderer) return;
      bridge.ipcRenderer.send(channel, payload, injectedDocumentGeneration);
    }

    /**
     * Resolve the current media session only when it supports setPositionState.
     * The injected hook cannot assume that the page provides this method.
     *
     * @returns {MediaSession | null} The usable media session, or null
     */
    function getPositionSink() {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaSession ||
        typeof navigator.mediaSession.setPositionState !== "function"
      ) {
        return null;
      }
      return navigator.mediaSession;
    }

    /**
     * Clear media session position state for OS media controls.
     * @returns {void}
     */
    function clearPositionState() {
      const sink = getPositionSink();
      if (!sink) return;

      try {
        sink.setPositionState();
      } catch (_) {
        // MediaSession failures must not break MusicKit event handling.
      }
    }

    function effectiveDuration(mk) {
      const itemDurationMs = mk.nowPlayingItem?.attributes?.durationInMillis;
      const duration =
        Number.isFinite(mk.currentPlaybackDuration) &&
        mk.currentPlaybackDuration > 0
          ? mk.currentPlaybackDuration
          : Number.isFinite(itemDurationMs)
            ? itemDurationMs / 1000
            : null;
      return Number.isFinite(duration) &&
        duration > 0 &&
        duration <= Number.MAX_SAFE_INTEGER / 1_000_000
        ? duration
        : null;
    }

    /**
     * Report explicit media session position state for OS media controls.
     *
     * Report on every playbackTimeDidChange event because Apple writes to the same MediaSession.
     * Do not debounce these writes: continuous position events would keep postponing the update.
     *
     * @param {object} mk - The MusicKit.getInstance() singleton
     * @returns {void}
     */
    function reportPositionState(mk) {
      const sink = getPositionSink();
      if (!sink) return;

      // An unresolvable duration or position clears the state rather than
      // reporting duration: Infinity, because the hook cannot tell genuinely
      // unbounded media (a radio station) from a duration not yet resolved.
      const duration = effectiveDuration(mk);
      if (duration === null) {
        clearPositionState();
        return;
      }

      const position = mk.currentPlaybackTime;
      if (!Number.isFinite(position) || position < 0) {
        clearPositionState();
        return;
      }

      try {
        sink.setPositionState({
          duration,
          playbackRate: 1,
          position: Math.min(position, duration),
        });
      } catch (_) {
        // Keep the listener active after rejection. The next playbackTimeDidChange event reports again.
      }
    }

    /**
     * Wrap an instance-owned listener so events from a replaced instance are ignored.
     *
     * The monitor attaches to a replacement without detaching the old instance's
     * listeners, and the old instance keeps emitting under the same document
     * generation, so the main process cannot reject its events.
     *
     * @param {object} mk - The instance the listener is attached to
     * @param {(...args: unknown[]) => void} listener - The instance-owned listener
     * @returns {(...args: unknown[]) => void} The guarded listener
     */
    function whileHooked(mk, listener) {
      return (...args) => {
        if (window.__sidraHookedMk !== mk) return;
        listener(...args);
      };
    }

    /** Copy only the metadata fields in the hook contract. */
    function serialiseItem(item, occurrenceId) {
      const pp = item.attributes?.playParams;
      return {
        occurrenceId,
        name: item.attributes?.name,
        albumName: item.attributes?.albumName,
        artistName: item.attributes?.artistName,
        durationInMillis: item.attributes?.durationInMillis,
        genreNames: item.attributes?.genreNames,
        artworkUrl: item.attributes?.artwork?.url
          ?.replace("{w}", "512")
          .replace("{h}", "512"),
        trackId: item.id,
        trackNumber: item.attributes?.trackNumber,
        url: item.attributes?.url,
        discNumber: item.attributes?.discNumber,
        composerName: item.attributes?.composerName,
        releaseDate: item.attributes?.releaseDate,
        playParams: pp
          ? {
              catalogId: pp.catalogId,
              globalId: pp.globalId,
              kind: pp.kind,
              isLibrary: pp.isLibrary,
            }
          : undefined,
        // The persisted service may change before this document's metadata clears.
        sourceHost: window.location.hostname,
      };
    }

    /**
     * Register the playback listeners that forward state, metadata, position,
     * repeat and shuffle to the main process.
     *
     * Called once per attach, so a replaced instance receives its own set.
     *
     * @param {object} mk - The MusicKit.getInstance() singleton
     * @param {() => void} resetStop - Invalidates stopped intent and pending commands
     * @param {(item: object) => string | null} occurrenceId - Resolves object identity
     * @param {() => void} reportQueue - Reports changed queue context
     * @param {() => void} reportPause - Records pauses during asynchronous controls
     * @returns {() => void} Refreshes changed playback capabilities
     */
    function attachPlaybackListeners(
      mk,
      resetStop,
      occurrenceId,
      reportQueue,
      reportPause,
      onPlaying,
      onItemChange,
    ) {
      let lastCapabilities;
      function reportCapabilities(item = mk.nowPlayingItem) {
        if (window.__sidraHookedMk !== mk) return;
        const duration = item ? effectiveDuration(mk) : null;
        const capabilities = {
          canPlay: !!item && typeof mk.play === "function",
          canPause: !!item && typeof mk.pause === "function",
          canSeek:
            !item || typeof mk.seekToTime !== "function"
              ? false
              : duration === null
                ? null
                : true,
          durationUs:
            duration === null ? null : Math.trunc(duration * 1_000_000),
        };
        const serialised = JSON.stringify(capabilities);
        if (serialised === lastCapabilities) return;
        lastCapabilities = serialised;
        sendToMain("playbackCapabilitiesDidChange", capabilities);
      }
      /**
       * Forward playback state changes to the main process.
       * @param {{ state: number }} event - MusicKit playbackStateDidChange event
       */
      function reportPlaybackState({ state }) {
        if (state === MusicKit.PlaybackStates.playing) {
          resetStop();
          onPlaying();
        }
        if (state === MusicKit.PlaybackStates.paused) reportPause();
        sendToMain("playbackStateDidChange", {
          status: state === MusicKit.PlaybackStates.playing,
          state,
        });
        reportCapabilities();
      }
      mk.addEventListener(
        "playbackStateDidChange",
        whileHooked(mk, reportPlaybackState),
      );

      /**
       * Forward now-playing metadata to the main process.
       * Send null when the queue has no current item.
       * @param {{ item: object | null }} event - MusicKit nowPlayingItemDidChange event
       */
      function reportNowPlaying({ item }) {
        resetStop();
        onItemChange(item);
        reportCapabilities(item);
        if (!item) {
          sendToMain("nowPlayingItemDidChange", null);
          clearPositionState();
          reportQueue();
          return;
        }
        sendToMain(
          "nowPlayingItemDidChange", serialiseItem(item, occurrenceId(item)),
        );
        reportQueue();
      }
      mk.addEventListener(
        "nowPlayingItemDidChange",
        whileHooked(mk, reportNowPlaying),
      );
      mk.addEventListener("queueItemsDidChange", whileHooked(mk, reportQueue));
      mk.addEventListener("queuePositionDidChange", whileHooked(mk, reportQueue));

      /**
       * Forward complete songs embedded in a radio station or archived show.
       * @param {object} metadata - MusicKit timedMetadataDidChange payload
       */
      mk.addEventListener(
        "timedMetadataDidChange",
        whileHooked(mk, (metadata) => {
          if (
            mk.nowPlayingItem?.attributes?.playParams?.kind !== "radioStation"
          )
            return;

          const title =
            typeof metadata?.title === "string" ? metadata.title.trim() : "";
          const artist =
            typeof metadata?.performer === "string"
              ? metadata.performer.trim()
              : "";
          if (!title || !artist) {
            sendToMain("timedMetadataDidChange", null);
            return;
          }

          const links = Array.isArray(metadata.links) ? metadata.links : [];
          const descriptions = links
            .map((link) =>
              typeof link?.description === "string" ? link.description : null,
            )
            .filter((description) => description !== null);
          if (new Set(descriptions).size !== descriptions.length) return;

          const adamIds =
            metadata.storefrontAdamIds &&
            typeof metadata.storefrontAdamIds === "object" &&
            !Array.isArray(metadata.storefrontAdamIds)
              ? [
                  ...new Set(
                    Object.values(metadata.storefrontAdamIds)
                      .filter((value) => typeof value === "string")
                      .map((value) => value.trim())
                      .filter(
                        (value) =>
                          value !== "" &&
                          value.length <= 128 &&
                          !unsafeTimedText.test(value),
                      ),
                  ),
                ]
              : [];
          const catalogId = adamIds.length === 1 ? adamIds[0] : null;
          const album =
            typeof metadata.album === "string"
              ? metadata.album.trim()
              : undefined;
          if (title.length > 512 || artist.length > 512) return;
          sendToMain("timedMetadataDidChange", {
            name: title,
            artistName: artist,
            albumName:
              album !== undefined &&
              album.length <= 512 &&
              !unsafeTimedText.test(album)
                ? album
                : undefined,
            trackId: catalogId ?? undefined,
            playParams: catalogId ? { catalogId, kind: "song" } : undefined,
          });
        }),
      );

      /**
       * Forward playback position (in microseconds) to the main process and
       * refresh the media session position state.
       */
      mk.addEventListener(
        "playbackTimeDidChange",
        whileHooked(mk, () => {
          sendToMain(
            "playbackTimeDidChange",
            mk.currentPlaybackTime * 1_000_000,
          );
          reportPositionState(mk);
        }),
      );

      mk.addEventListener(
        "repeatModeDidChange",
        whileHooked(mk, () => {
          sendToMain("repeatModeDidChange", mk.repeatMode);
        }),
      );

      mk.addEventListener(
        "shuffleModeDidChange",
        whileHooked(mk, () => {
          sendToMain("shuffleModeDidChange", mk.shuffleMode);
        }),
      );
      reportNowPlaying({ item: mk.nowPlayingItem ?? null });
      reportPlaybackState({
        state:
          mk.playbackState ??
          (mk.isPlaying ? MusicKit.PlaybackStates.playing : 0),
      });
      sendToMain("playbackTimeDidChange", mk.currentPlaybackTime * 1_000_000);
      sendToMain("repeatModeDidChange", mk.repeatMode);
      sendToMain("shuffleModeDidChange", mk.shuffleMode);
      return reportCapabilities;
    }

    /**
     * Stop the volume poll.
     *
     * The poll closes over the instance it was started for, so a re-hook must
     * stop it rather than leave two timers reporting different volumes.
     *
     * @returns {void}
     */
    function stopVolumePoll() {
      if (volumePollTimer === null) return;
      clearInterval(volumePollTimer);
      volumePollTimer = null;
    }

    /**
     * Report the current volume, then keep reporting it by listener and by
     * poll. Called once per attach, after stopVolumePoll().
     *
     * @param {object} mk - The MusicKit.getInstance() singleton
     * @param {() => void} reportCapabilities - Refreshes changed playback capabilities
     * @param {() => void} reportQueue - Catches unannounced queue edits
     * @returns {void}
     */
    function attachVolume(mk, reportCapabilities, reportQueue) {
      /**
       * Last value sent over the volumeDidChange IPC channel, so volumePollTimer
       * does not re-send a value that the listener already reported.
       * @type {number}
       */
      let lastVolume = mk.volume;
      // Send the initial volume so MPRIS (and any other listener) receives the
      // real value immediately, not just on subsequent changes.
      sendToMain("volumeDidChange", lastVolume);
      // MusicKit publishes playbackVolumeDidChange, not volumeDidChange.
      // Sidra's separate IPC channel keeps the volumeDidChange name.
      mk.addEventListener(
        "playbackVolumeDidChange",
        whileHooked(mk, () => {
          lastVolume = mk.volume;
          sendToMain("volumeDidChange", mk.volume);
        }),
      );
      // Poll every 250 ms for volume changes that do not reach the listener.
      // The player bar's write path is unknown, so both reporting paths are necessary.
      volumePollTimer = setInterval(() => {
        reportCapabilities();
        reportQueue();
        const v = mk.volume;
        if (v !== lastVolume) {
          lastVolume = v;
          sendToMain("volumeDidChange", v);
        }
      }, 250);
    }

    /**
     * Attach event listeners to a MusicKit instance and expose control
     * methods on window.__sidra.
     *
     * Called on initial hook and whenever MusicKit replaces its singleton.
     *
     * @param {object} mk - The MusicKit.getInstance() singleton
     * @returns {void}
     */
    function attachToInstance(mk) {
      // Claim the instance before attachment can throw, or the monitor adds duplicate listeners on each cycle.
      // attachSafely() logs partial attachment without retrying the same instance.
      window.__sidraHookedMk = mk;

      // Object identity distinguishes duplicate songs and survives queue edits.
      const instanceId = ++instanceGeneration;
      const occurrences = new WeakMap();
      let nextOccurrence = 0;
      function occurrenceId(item) {
        if (!item || typeof item !== "object") return null;
        if (!occurrences.has(item)) {
          occurrences.set(
            item, `d${injectedDocumentGeneration}_i${instanceId}_o${++nextOccurrence}`,
          );
        }
        return occurrences.get(item);
      }
      function queueItems() {
        return Array.isArray(mk.queue?.items) ? mk.queue.items : [];
      }
      let lastQueue;
      let goToArrival = null;
      function publishQueue(snapshot) {
        const serialised = JSON.stringify(snapshot);
        if (serialised === lastQueue) return;
        lastQueue = serialised;
        sendToMain("queueDidChange", snapshot);
      }
      function reportQueue() {
        if (!documentActive || window.__sidraHookedMk !== mk) return;
        try {
          readQueueContext();
        } catch (_) {
          goToArrival?.cancel();
          publishQueue({ items: [], currentOccurrenceId: null });
        }
      }
      function readQueueContext() {
        goToArrival?.check();
        const items = queueItems();
        const currentOccurrenceId = occurrenceId(mk.nowPlayingItem);
        const currentIndex = items.indexOf(mk.nowPlayingItem);
        const position = Number.isSafeInteger(mk.queue?.position)
          ? mk.queue.position : 0;
        const anchor = Math.max(
          0, Math.min(items.length - 1, currentIndex < 0 ? position : currentIndex),
        );
        const width = Math.min(21, items.length);
        const start = Math.min(Math.max(0, anchor - 10), items.length - width);
        const windowItems = items.slice(start, start + width);
        // A repeated reference cannot identify a unique occurrence safely.
        const unambiguous = new Set(items).size === items.length &&
          windowItems.every((item) => item && typeof item === "object");
        const snapshot = {
          currentOccurrenceId,
          items: unambiguous
            ? windowItems.map((item) => serialiseItem(item, occurrenceId(item)))
            : [],
        };
        publishQueue(snapshot);
      }

      let generation = 0;
      let resumeGeneration = 0;
      let pauseGeneration = 0;
      let pendingStop = null;
      let stopped = false;
      let releasedResume = null;
      let releaseGeneration = 0;
      let queueRequest = 0;
      function clearReleasedResume() {
        releaseGeneration += 1;
        releasedResume = null;
      }
      let queueTask = Promise.resolve();
      let blockedQueue = null;
      function resetStop() {
        generation += 1;
        // Earlier queue events do not cancel a Stop that has not started yet.
        if (pendingStop?.started) {
          const { requestId } = pendingStop;
          pendingStop = null;
          if (documentActive && window.__sidraHookedMk === mk) {
            sendToMain("playbackStopped", { requestId, success: false });
          }
        }
        stopped = false;
      }
      function cancelGoTo() {
        queueRequest += 1;
        goToArrival?.cancel();
      }
      resetStopForDocument = () => {
        resetStop();
        clearReleasedResume();
        pendingStop = null;
        cancelGoTo();
      };
      function current(operationGeneration, pageGeneration) {
        return (
          documentActive &&
          window.__sidraHookedMk === mk &&
          generation === operationGeneration &&
          documentGeneration === pageGeneration
        );
      }
      function stop(requestId) {
        if (!Number.isSafeInteger(requestId) || requestId <= 0)
          return Promise.resolve();
        clearReleasedResume();
        cancelGoTo();
        resumeGeneration += 1;
        if (pendingStop) return pendingStop.task;
        const intent = { requestId, generation, started: false, task: null };
        const pageGeneration = documentGeneration;
        const task = queueTask
          .then(async () => {
            if (!documentActive || documentGeneration !== pageGeneration ||
              window.__sidraHookedMk !== mk) return;
            // A queue operation ahead of Stop can legitimately change the item.
            intent.generation = generation;
            intent.started = true;
            if (!stopped) {
              mk.pause();
              if (
                mk.nowPlayingItem &&
                effectiveDuration(mk) !== null &&
                typeof mk.seekToTime === "function"
              ) {
                let timeout;
                try {
                  await Promise.race([
                    mk.seekToTime(0),
                    new Promise((_, reject) => {
                      timeout = setTimeout(
                        () => reject(new Error("Stop seek timed out")),
                        5000,
                      );
                    }),
                  ]);
                } finally {
                  clearTimeout(timeout);
                }
              }
            }
            if (!current(intent.generation, pageGeneration)) return;
            stopped = true;
            sendToMain("playbackStopped", { requestId, success: true });
          })
          .catch(() => {
            console.warn("[Sidra] failed to stop playback");
            if (current(intent.generation, pageGeneration)) {
              sendToMain("playbackStopped", { requestId, success: false });
            }
          })
          .finally(() => {
            if (pendingStop === intent) pendingStop = null;
          });
        intent.task = task;
        pendingStop = intent;
        queueTask = task;
        return task;
      }
      function resume(toggle, afterStop = pendingStop) {
        const operationGeneration = afterStop?.generation ?? generation;
        const resumeToken = resumeGeneration;
        const pageGeneration = documentGeneration;
        const run = () => {
          if (
            resumeToken !== resumeGeneration ||
            !current(operationGeneration, pageGeneration)
          )
            return;
          return toggle && !afterStop && !stopped && mk.isPlaying
            ? mk.pause()
            : mk.play();
        };
        try {
          return (
            afterStop ? afterStop.task.then(run) : Promise.resolve(run())
          ).catch(() => {
            console.warn("[Sidra] failed to resume playback");
          });
        } catch (_) {
          console.warn("[Sidra] failed to resume playback");
          return Promise.resolve();
        }
      }

      // Cancellation suppresses GoTo's continuation, not the SDK call already
      // running. Keep later controls behind its real settlement, even after timeout.
      function runPlaybackCommand(operation) {
        cancelGoTo();
        const pageGeneration = documentGeneration;
        queueTask = queueTask.then(() => {
          if (!documentActive || documentGeneration !== pageGeneration ||
            window.__sidraHookedMk !== mk) return;
          return operation();
        }).catch(() => {
          console.warn("[Sidra] failed to control playback");
        });
        return queueTask;
      }

      function restoreReleasedResume() {
        if (!releasedResume) {
          releaseGeneration += 1;
          return;
        }
        const saved = releasedResume;
        clearReleasedResume();
        if (
          mk.nowPlayingItem?.id !== saved.itemId ||
          typeof mk.seekToTime !== "function"
        ) {
          return;
        }
        const currentPos =
          typeof mk.currentPlaybackTime === "number" &&
          Number.isFinite(mk.currentPlaybackTime)
            ? mk.currentPlaybackTime
            : 0;
        if (currentPos < 2) {
          Promise.resolve(mk.seekToTime(saved.position)).catch(() => {
            console.warn("[Sidra] failed to restore paused playback position");
          });
        }
      }

      function releasePlayback() {
        return runPlaybackCommand(async () => {
          if (
            mk.isPlaying ||
            mk.playbackState !== MusicKit.PlaybackStates.paused ||
            typeof mk.stop !== "function"
          ) {
            return;
          }
          const releaseToken = releaseGeneration;
          const pageGeneration = documentGeneration;
          const item = mk.nowPlayingItem;
          const duration = item ? effectiveDuration(mk) : null;
          const position =
            duration !== null &&
            typeof mk.currentPlaybackTime === "number" &&
            Number.isFinite(mk.currentPlaybackTime) &&
            mk.currentPlaybackTime > 0 &&
            mk.currentPlaybackTime < duration
              ? mk.currentPlaybackTime
              : 0;
          const pendingResume =
            position > 0 && item?.id
              ? { itemId: item.id, position }
              : null;
          await mk.stop();
          if (
            releaseToken === releaseGeneration &&
            documentActive &&
            documentGeneration === pageGeneration &&
            window.__sidraHookedMk === mk
          ) {
            releasedResume = pendingResume;
          }
        });
      }

      function resumeAfterQueue(toggle) {
        const resumeToken = resumeGeneration;
        const afterStop = pendingStop;
        return runPlaybackCommand(() => {
          if (resumeToken !== resumeGeneration) return;
          return resume(toggle, afterStop);
        });
      }

      // Queue replacement and cursor navigation share one SDK operation chain.
      async function runQueueCommand(
        operation, failureMessage = "[Sidra] failed to navigate queue",
      ) {
        if (blockedQueue) throw new Error("Queue operation still pending");
        const request = ++queueRequest;
        const pageGeneration = documentGeneration;
        // A later Stop is chained behind this work and must never be awaited here.
        const afterStop = pendingStop;
        const valid = () => request === queueRequest &&
          pageGeneration === documentGeneration && documentActive &&
          window.__sidraHookedMk === mk;
        queueTask = queueTask
          .then(async () => {
            if (!valid()) return;
            if (afterStop) await afterStop.task;
            if (!valid()) return;
            resetStop();
            await operation(valid);
          })
          .catch(() => { console.warn(failureMessage); });
        let timeout;
        try {
          await Promise.race([
            queueTask,
            new Promise((_, reject) => {
              timeout = setTimeout(() => {
                if (!blockedQueue) {
                  cancelGoTo();
                  blockedQueue = queueTask;
                  // The SDK still owns the queue after the caller stops waiting.
                  blockedQueue.then(() => { blockedQueue = null; });
                }
                reject(new Error("Queue operation timed out"));
              }, 5000);
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      }

      async function goTo(id) {
        try {
          if (typeof id !== "string" || id.length > 96 ||
            !/^d\d+_i\d+_o\d+$/.test(id) || !documentActive ||
            window.__sidraHookedMk !== mk) return;
          cancelGoTo();
          clearReleasedResume();
          await runQueueCommand(async (valid) => {
            const pageGeneration = documentGeneration;
            const items = queueItems();
            const matches = items
              .map((item, index) => occurrenceId(item) === id ? index : -1)
              .filter((index) => index !== -1);
            if (matches.length !== 1) return;
            const index = matches[0];
            const target = items[index];
            if (mk.nowPlayingItem !== target) {
              if (typeof mk.changeToMediaAtIndex !== "function") return;
              let timeout;
              const arrival = new Promise((resolve) => {
                const finish = (success) => {
                  clearTimeout(timeout);
                  goToArrival = null;
                  resolve(success);
                };
                goToArrival = {
                  cancel: () => finish(false),
                  check: () => {
                    if (!documentActive || pageGeneration !== documentGeneration ||
                      window.__sidraHookedMk !== mk || !queueItems().includes(target)) finish(false);
                    else if (mk.nowPlayingItem === target) finish(true);
                  },
                };
                timeout = setTimeout(() => finish(false), 4500);
              });
              try {
                await mk.changeToMediaAtIndex(index);
                goToArrival?.check();
                if (!(await arrival)) return;
              } finally {
                goToArrival?.cancel();
              }
            }
            if (!valid() || mk.nowPlayingItem !== target ||
              !queueItems().includes(target)) return;
            const canRewind = typeof mk.seekToTime === "function" &&
              (effectiveDuration(mk) !== null || target.attributes?.playParams?.kind !== "radioStation");
            // Observe pauses after arrival, not intermediate selection states.
            const pauseToken = pauseGeneration;
            if (canRewind) {
              await mk.seekToTime(0);
            }
            if (valid() && pauseToken === pauseGeneration && mk.nowPlayingItem === target &&
              queueItems().includes(target)) await mk.play();
            reportQueue();
          });
        } catch (_) {
          console.warn("[Sidra] failed to navigate queue");
        }
      }

      // Stop the old poll before attachPlaybackListeners() or attachVolume() can throw,
      // otherwise two timers can report volumes from different instances.
      stopVolumePoll();
      const reportCapabilities = attachPlaybackListeners(
        mk,
        resetStop,
        occurrenceId,
        reportQueue,
        () => {
          pauseGeneration += 1;
        },
        restoreReleasedResume,
        (item) => {
          if (item && (!releasedResume || item.id !== releasedResume.itemId)) {
            clearReleasedResume();
          }
        },
      );
      attachVolume(mk, reportCapabilities, reportQueue);

      /**
       * Control methods exposed to the preload script via window.postMessage.
       *
       * Assign only after listener attachment succeeds. A failure leaves the previous
       * hook object, or none on the first attachment, so the message listener checks it.
       *
       * @type {SidraHook}
       * @see {SidraHook} in src/types/hook.d.ts
       */
      window.__sidra = {
        goTo,
        openUri: async (uri) => {
          try {
            // Restrict queue changes to credential-free HTTPS URLs for the active service origin.
            const url = new URL(uri);
            if (
              url.protocol !== "https:" ||
              !serviceHosts.has(url.hostname) ||
              url.origin !== window.location.origin ||
              url.username ||
              url.password ||
              !documentActive ||
              window.__sidraHookedMk !== mk
            )
              return;
            cancelGoTo();
            clearReleasedResume();
            await runQueueCommand(async () => {
              await mk.setQueue({ url: url.href, startPlaying: true });
              reportQueue();
            }, "[Sidra] failed to open requested media");
          } catch (_) {
            console.warn("[Sidra] failed to open requested media");
          }
        },
        play: () => resumeAfterQueue(false),
        pause: () => {
          resumeGeneration += 1;
          return runPlaybackCommand(() => mk.pause());
        },
        stop,
        releasePlayback,
        playPause: () => resumeAfterQueue(true),
        next: () => {
          clearReleasedResume();
          return runPlaybackCommand(() => mk.skipToNextItem());
        },
        previous: () => {
          clearReleasedResume();
          return runPlaybackCommand(() => mk.skipToPreviousItem());
        },
        seek: (secs) => {
          clearReleasedResume();
          return runPlaybackCommand(() => mk.seekToTime(secs));
        },
        setVolume: (v) => {
          mk.volume = v;
        },
        setRepeat: (m) => {
          mk.repeatMode = m;
        },
        setShuffle: (m) => {
          mk.shuffleMode = m;
        },
      };
      sendToMain("hookReady", injectedDocumentGeneration);
    }

    /**
     * Attach to an instance, containing any failure.
     *
     * attachToInstance() claims the marker first, so the monitor does not retry partial attachment.
     * Log here because the monitor suppresses errors, and an initial failure must not prevent message and pointerover listener registration.
     *
     * @param {object} mk - The MusicKit.getInstance() singleton
     * @returns {void}
     */
    function attachSafely(mk) {
      try {
        attachToInstance(mk);
      } catch (err) {
        console.error("[Sidra] failed to attach to the MusicKit instance", err);
      }
    }

    /**
     * Allowed commands dispatched via window.postMessage from the
     * preload script. Must stay in sync with RECEIVE_CHANNELS in
     * src/preload.ts and keyof SidraHook in src/types/hook.d.ts.
     * @type {Set<string>}
     */
    const COMMANDS = new Set([
      "play",
      "pause",
      "stop",
      "releasePlayback",
      "playPause",
      "next",
      "previous",
      "openUri",
      "goTo",
      "seek",
      "setVolume",
      "setRepeat",
      "setShuffle",
    ]);

    /**
     * Bridge: the preload script (isolated world) forwards IPC commands via
     * window.postMessage because it cannot access window.__sidra directly.
     * @param {MessageEvent} event - The postMessage event
     * @see {SidraCommandMessage} in src/types/hook.d.ts for the payload shape
     */
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      if (!event.data || event.data.type !== "sidra:command") return;

      const { channel, args } = event.data;
      const method = channel.replace("player:", "");
      if (!COMMANDS.has(method)) {
        console.warn(`[Sidra] blocked unrecognised command: "${method}"`);
        return;
      }
      // A failed initial attachment leaves no hook object, but this listener still runs.
      if (typeof window.__sidra?.[method] === "function") {
        window.__sidra[method](...(args || []));
      }
    });
    attachSafely(mk);

    /**
     * Apply a fixed volume step per accumulated wheel notch. Both wheels and
     * touchpads report DOM_DELTA_PIXEL, so per-event scaling gives inconsistent steps.
     */
    const VOLUME_STEP = 0.05;
    /** Chromium's default deltaY, in pixels, for one mouse wheel notch. */
    const WHEEL_NOTCH_DELTA = 100;
    /**
     * Wheel delta not yet consumed by a step, so a touchpad accumulates
     * smoothly instead of needing a full notch per event.
     * @type {number}
     */
    let wheelDelta = 0;

    /**
     * Match the shared class on music.apple.com's div and Classical's amp-chrome-volume.
     * Element names differ, and Svelte scope hashes change between Apple builds.
     */
    const VOLUME_SELECTOR = ".chrome-volume";

    /**
     * The control the wheel listener is currently bound to, or null.
     * @type {Element | null}
     */
    let boundVolumeControl = null;

    /**
     * Change the volume when the wheel turns over the player bar volume
     * control. MusicKit's playbackVolumeDidChange event forwards mk.volume writes
     * through Sidra's volumeDidChange IPC channel.
     *
     * @param {WheelEvent} event - The wheel event
     * @returns {void}
     */
    function onVolumeWheel(event) {
      // Ctrl+scroll and pinch are zoom gestures, not volume ones.
      if (event.ctrlKey) return;
      // Stop the page scrolling under the control, even when this event only
      // accumulates and moves the volume nowhere.
      event.preventDefault();

      const hookedMk = window.__sidraHookedMk;
      if (!hookedMk) return;

      // A reversal starts from zero, so a residual from scrolling one way does
      // not delay the first step the other way.
      const direction = Math.sign(event.deltaY);
      if (direction !== 0 && direction !== Math.sign(wheelDelta))
        wheelDelta = 0;
      wheelDelta += event.deltaY;

      const steps = Math.trunc(wheelDelta / WHEEL_NOTCH_DELTA);
      if (steps === 0) return;
      wheelDelta -= steps * WHEEL_NOTCH_DELTA;

      // Read the live volume every time. If MusicKit drops a write, the next notch
      // self-corrects. Scrolling down (positive deltaY) lowers the volume, and the
      // result is clamped because MusicKit throws outside 0 to 1.
      const volume = hookedMk.volume - steps * VOLUME_STEP;
      hookedMk.volume = Math.min(
        1,
        Math.max(0, Math.round(volume * 100) / 100),
      );
    }

    /**
     * Move the wheel listener from the previous volume control to the current one.
     * A non-passive listener on window or document makes every scroll wait for
     * Apple's busy main thread, even when the handler does not cancel the event.
     * Binding only to the control limits that cost to its bounds.
     *
     * @param {Element} control - The volume control to bind
     * @returns {void}
     */
    function bindVolumeWheel(control) {
      if (control === boundVolumeControl) return;
      if (boundVolumeControl) {
        boundVolumeControl.removeEventListener("wheel", onVolumeWheel);
      }
      boundVolumeControl = control;
      control.addEventListener("wheel", onVolumeWheel, { passive: false });
    }

    /**
     * Find the volume control and bind to it when the pointer reaches it.
     *
     * Navigation and service switches replace the control, so resolve it when the pointer arrives.
     * A passive pointerover listener leaves compositor scrolling available and avoids
     * the allocation cost of observing every DOM mutation.
     *
     * @param {PointerEvent} event - The pointerover event
     * @returns {void}
     */
    function onPointerOver(event) {
      const target = event.target;
      if (typeof target?.closest !== "function") return;
      const control = target.closest(VOLUME_SELECTOR);
      if (control) bindVolumeWheel(control);
    }

    window.addEventListener("pointerover", onPointerOver, { passive: true });

    // A shuffle click makes Apple's page redraw the whole Up next list, about 3 seconds for a
    // 1,800 song queue, and clicks made meanwhile each cost another redraw. With the panel closed the
    // same click takes well under 100 ms, because the list is not on the page. So the first shuffle
    // click made while Up next is open closes the panel and is held. Closing it moves the player bar,
    // so the pointer is no longer over the button; a click inside the area the button had still counts
    // as a shuffle click and never reaches the page under it. A moment after the last click the
    // odd ones are applied as one real click, and a moment after that the panel opens again.
    const SHUFFLE_BUTTON_CLASS = "button--shuffle";
    const UP_NEXT_BUTTON_CLASS = "up-next-queue__button";
    const SHUFFLE_SETTLE_MS = 100;
    const UP_NEXT_REOPEN_MS = 1000;
    // How long after the last held click the button's old area still counts as the button. Mashing
    // stays well inside it, and a click made later on whatever sits under that area is the person's own.
    const SHUFFLE_AREA_MS = 600;
    let upNextHidden = false;
    let heldShuffleButton = null;
    let heldShuffleClicks = 0;
    let shuffleArea = null;
    let shuffleSettleTimer;
    let shuffleAreaUntil = 0;
    let upNextReopenTimer;

    const findUpNextButton = () => document.querySelector(`.${UP_NEXT_BUTTON_CLASS}`);
    const isUpNextOpen = (button) => Boolean(button?.classList?.contains("active"));
    const inside = (rect, x, y) =>
      Boolean(rect) &&
      rect.right > rect.left &&
      rect.bottom > rect.top &&
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom;
    // A pointer click made inside the area the shuffle button left. A keyboard click has detail 0 and
    // no pointer position, so it never counts as one.
    const inArea = (event) =>
      event.detail > 0 && Date.now() <= shuffleAreaUntil && inside(shuffleArea, event.clientX, event.clientY);

    // The person has moved on to something else, so the panel is left closed and nothing is held.
    function endHold() {
      upNextHidden = false;
      shuffleArea = null;
      clearTimeout(upNextReopenTimer);
    }

    function reopenUpNext() {
      upNextReopenTimer = undefined;
      if (!upNextHidden) return;
      upNextHidden = false;
      shuffleArea = null;
      heldShuffleButton = null;
      const button = findUpNextButton();
      if (button && !isUpNextOpen(button)) button.click();
    }

    // Applies the held clicks: an even count cancels out, an odd one is one real shuffle change.
    function settleShuffleClicks(button) {
      shuffleSettleTimer = undefined;
      const odd = heldShuffleClicks % 2 === 1;
      heldShuffleClicks = 0;
      try {
        if (odd) {
          if (button && button.isConnected !== false) {
            button.click();
          } else {
            const mk = window.__sidraHookedMk;
            if (mk) mk.shuffleMode = mk.shuffleMode === 1 ? 0 : 1;
          }
        }
      } finally {
        // The panel opens again even when the click above threw, or it would stay closed with
        // the old area swallowing clicks.
        upNextReopenTimer = setTimeout(reopenUpNext, UP_NEXT_REOPEN_MS);
      }
    }

    function holdShuffleClick(button) {
      heldShuffleClicks += 1;
      clearTimeout(shuffleSettleTimer);
      clearTimeout(upNextReopenTimer);
      shuffleSettleTimer = setTimeout(() => settleShuffleClicks(button), SHUFFLE_SETTLE_MS);
      shuffleAreaUntil = Date.now() + SHUFFLE_AREA_MS;
    }

    /**
     * Keep a shuffle click from redrawing Apple's Up next list: close the list first, then apply
     * the click.
     *
     * @param {MouseEvent} event - The click event, seen in the capture phase
     * @returns {void}
     */
    function onShuffleClick(event) {
      if (event.isTrusted === false) return;
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      const has = (name) => path.find((node) => node?.classList?.contains?.(name));
      // The person opening or closing the panel themselves ends any reopen still waiting. Shuffle
      // clicks still held are made now, while the list is off the page, and not after it is back.
      if (has(UP_NEXT_BUTTON_CLASS)) {
        if (shuffleSettleTimer !== undefined) {
          clearTimeout(shuffleSettleTimer);
          settleShuffleClicks(heldShuffleButton);
        }
        endHold();
        return;
      }
      const shuffle = has(SHUFFLE_BUTTON_CLASS);
      if (upNextHidden) {
        if (!shuffle && !inArea(event)) {
          // A click on Lyrics or anything else: do not open Up next over it later.
          endHold();
          return;
        }
        event.stopImmediatePropagation();
        event.preventDefault();
        holdShuffleClick(shuffle || heldShuffleButton);
        return;
      }
      if (!shuffle) return;
      const panelButton = findUpNextButton();
      if (!isUpNextOpen(panelButton)) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      shuffleArea = shuffle.getBoundingClientRect();
      heldShuffleButton = shuffle;
      upNextHidden = true;
      panelButton.click();
      holdShuffleClick(shuffle);
    }

    window.addEventListener("click", onShuffleClick, true);
    // A double click made by mashing over the area the button left would play the song under it.
    window.addEventListener(
      "dblclick",
      (event) => {
        if (upNextHidden && event.isTrusted !== false && inArea(event)) {
          event.stopImmediatePropagation();
          event.preventDefault();
        }
      },
      true,
    );

    console.log("[Sidra] MusicKit hooked successfully");

    // MusicKit instance replacement raises no event, so compare the live instance with the marker.
    setInterval(() => {
      try {
        const currentMk = MusicKit.getInstance();
        if (
          currentMk !== window.__sidraHookedMk &&
          typeof currentMk.addEventListener === "function"
        ) {
          attachSafely(currentMk);
          console.log("[Sidra] MusicKit re-hooked (instance replaced)");
        }
      } catch (_) {
        // Skip this cycle if MusicKit.getInstance() throws during re-initialisation.
      }
    }, 5000);
  }, 500);
})();
