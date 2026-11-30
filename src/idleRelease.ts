import { app, BrowserWindow } from "electron";
import log from "electron-log/main";
import {
  Player,
  PlaybackState,
  PlaybackStatePayload,
  IntegrationContext,
} from "./player";
import { createPauseTimer, type PauseTimer } from "./pauseTimer";
import { liveWebContents } from "./utils";

const idleLog = log.scope("idleRelease");

// Release Apple Music's active web-player stream session after a sustained
// pause so Widevine/MusicKit lease renewals stop interrupting other devices on
// single-stream Apple Music plans.
export const IDLE_RELEASE_TIMEOUT_MS = 5 * 60 * 1000;

let playerRef: Player | null = null;
let pauseTimer: PauseTimer | null = null;
let armed = false;
let initialised = false;

function releaseIfStillPaused(getWin: () => BrowserWindow | null): void {
  armed = false;
  if (playerRef?.playbackSnapshot().state !== PlaybackState.Paused) return;

  const contents = liveWebContents(getWin());
  const result = contents ? "sent" : "dropped";
  idleLog.info(
    `source=idleRelease channel=player:releasePlayback reason=paused-idle result=${result}`,
  );
  contents?.send("player:releasePlayback" satisfies ReceiveChannel);
}

/**
 * Cancel any pending idle-release timer. A reload and a service switch call
 * this so a timer from the previous document cannot fire into the new page.
 */
export function reset(): void {
  armed = false;
  pauseTimer?.cancel();
}

/** Attach the idle-release monitor once because its state is module-scoped. */
export function init(ctx: IntegrationContext): void {
  const { player, getMainWindow: getWin } = ctx;

  if (initialised) {
    idleLog.warn("idle release already initialised, ignoring repeat init");
    return;
  }
  initialised = true;

  playerRef = player;
  pauseTimer = createPauseTimer(IDLE_RELEASE_TIMEOUT_MS, () =>
    releaseIfStillPaused(getWin),
  );

  // Named reference lets will-quit remove the exact listener.
  const onPlaybackStateDidChange = (payload: PlaybackStatePayload): void => {
    if (payload?.state === PlaybackState.Paused) {
      if (!armed) {
        armed = true;
        pauseTimer?.start();
      }
      return;
    }

    if (armed) {
      armed = false;
      pauseTimer?.cancel();
    }
  };

  player.on("playbackStateDidChange", onPlaybackStateDidChange);

  app.on("will-quit", () => {
    armed = false;
    pauseTimer?.destroy();
    pauseTimer = null;
    playerRef = null;
    player.removeListener("playbackStateDidChange", onPlaybackStateDidChange);
  });

  idleLog.info("idle release initialised");
}
