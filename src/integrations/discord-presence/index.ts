import { app } from "electron";
import { join } from "node:path";
import log from "electron-log/main";
import {
  Client,
  IPC,
  SetActivity,
  StatusDisplayType,
} from "@xhayper/discord-rpc";
import { ActivityType } from "discord-api-types/v10";
import {
  Player,
  NowPlayingPayload,
  PlaybackState,
  PlaybackStatePayload,
  IntegrationContext,
  getShareUrl,
} from "../../player";
import { getDiscordEnabled, getMusicService } from "../../config";
import { getService } from "../../musicService";
import { createPauseEdgeTimer } from "../../pauseTimer";
import { getDiscordArtistText, getDiscordPlayOnText } from "../../i18n";

const discordLog = log.scope("discord");

const CLIENT_ID = "1485248818688688318";
const DEBOUNCE_MS = 1000;
const PAUSE_TIMEOUT_MS = 30_000;
const RECONNECT_BASE_MS = 2000;
const RECONNECT_CAP_MS = 60_000;
const CLEAR_ACTIVITY_TIMEOUT_MS = 2000;
const MAX_STRING_LEN = 128;
const MIN_STRING_LEN = 2;
const MAX_IMAGE_URL_LEN = 256;

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "\u2026";
}

// Discord rejects an activity string shorter than MIN_STRING_LEN, and the
// refusal costs the whole update, so a one-character track title is padded
// with zero-width spaces instead.
function padMin(s: string, min: number): string {
  while (s.length < min) {
    s += "\u200b";
  }
  return s;
}

let trackName: string | null = null;
let artistName: string | null = null;
let albumName: string | null = null;
let artworkUrl: string | undefined;
let durationMs = 0;
let trackUrl: string | undefined;

function clearTrackMetadata(): void {
  trackName = null;
  artistName = null;
  albumName = null;
  artworkUrl = undefined;
  durationMs = 0;
  trackUrl = undefined;
}

// `init()` assigns `playerRef` before creating a client. Internal request
// functions take `Player` directly, so only `enable()` and `disable()` need a
// nullable reference.
let playerRef: Player | null = null;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;

let client: Client | undefined;
// The client whose `login()` has not settled. `connect()` can take up to 10
// seconds, and a reconnect armed meanwhile would replace that client.
let pendingLogin: Client | undefined;

const pauseTimeout = createPauseEdgeTimer(PAUSE_TIMEOUT_MS, () => {
  discordLog.debug("pause timeout reached, clearing activity");
  client?.user?.clearActivity().catch(() => {});
});

function createClient(player: Player): Client {
  const created = new Client({ clientId: CLIENT_ID });
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (
    process.platform === "linux" &&
    runtimeDir &&
    created.transport instanceof IPC.IPCTransport
  ) {
    created.transport.pathList = [
      ...created.transport.pathList,
      {
        platform: ["linux"],
        format: (id) =>
          join(
            runtimeDir,
            ".flatpak",
            "dev.vencord.Vesktop",
            "xdg-run",
            `discord-ipc-${id}`,
          ),
      },
    ];
  }

  created.on("ready", () => {
    discordLog.info("connected to Discord");
    retryCount = 0;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    scheduleUpdate(player);
  });

  created.on("disconnected", () => {
    discordLog.info("disconnected from Discord");
    scheduleReconnect(player);
  });

  return created;
}

// Remove listeners before `destroy()` because closing the transport emits
// `disconnected` and can otherwise start another reconnect timer. Wait for
// `clearActivity()` before closing the transport, but bound the wait because a
// silent peer can leave the RPC unresolved. `destroyOnce()` prevents duplicate
// destruction when the timeout and RPC settle together. The try/catch contains
// synchronous `destroy()` failures.
function retireClient(retiring: Client, clearActivity: boolean): void {
  retiring.removeAllListeners();

  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const destroyOnce = (): void => {
    if (destroyed) return;
    destroyed = true;
    if (timer) clearTimeout(timer);
    try {
      retiring.destroy().catch(() => {});
    } catch {
      // Client disposal failures must not interrupt the caller.
    }
  };

  if (!clearActivity || !retiring.user) {
    destroyOnce();
    return;
  }

  timer = setTimeout(destroyOnce, CLEAR_ACTIVITY_TIMEOUT_MS);
  void retiring.user
    .clearActivity()
    .catch(() => {})
    .then(destroyOnce);
}

// `Client.connect()` retains a `connected` listener on both failure paths. A
// transport rejection also leaves `connectionPromise` rejected, so a reused
// instance cannot retry. Replacing the instance avoids both failure states.
function replaceClient(player: Player, clearActivity = false): Client {
  if (client) {
    retireClient(client, clearActivity);
  }
  client = createClient(player);
  return client;
}

// Route every login failure through one backoff path. The reconnect callback
// replaces the failed client before it retries.
function loginOrRetry(player: Player, target: Client, context: string): void {
  pendingLogin = target;
  target
    .login()
    .finally(() => {
      if (pendingLogin === target) pendingLogin = undefined;
    })
    .catch((err: Error) => {
      discordLog.warn(`${context} failed:`, err.message);
      scheduleReconnect(player);
    });
}

// Let `ready` schedule the activity after login. A client that is down goes to
// the backoff timer, never straight to `login()`: when Discord closes its
// socket, @xhayper/discord-rpc 1.5.1 can leave the transport flagged connected
// without emitting `disconnected`, so `login()` on that client emits `ready`
// at once, `ready` calls back here, and the loop never yields to the event
// loop. The timer replaces the client, and the fresh transport has no stale
// flag.
function scheduleUpdate(player: Player): void {
  if (!getDiscordEnabled() || !client) return;

  if (!client.isConnected) {
    if (pendingLogin !== client) scheduleReconnect(player);
    return;
  }

  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    sendActivity(player);
  }, DEBOUNCE_MS);
}

function disconnectClient(player: Player): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  pauseTimeout.cancel();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  retryCount = 0;

  replaceClient(player, true);
  discordLog.info("disconnected from Discord (disabled via toggle)");
}

// `scheduleUpdate()` arms this callback only while enabled, and `disable()`
// cancels it so turning presence off cannot send stale activity.
function sendActivity(player: Player): void {
  if (!client) return;

  if (!trackName) {
    discordLog.debug("no track metadata, clearing activity");
    client.user?.clearActivity().catch(() => {});
    return;
  }

  const details = padMin(truncate(trackName, MAX_STRING_LEN), MIN_STRING_LEN);
  const state = padMin(
    truncate(getDiscordArtistText(artistName), MAX_STRING_LEN),
    MIN_STRING_LEN,
  );

  const largeImageKey =
    artworkUrl && artworkUrl.length <= MAX_IMAGE_URL_LEN
      ? artworkUrl
      : "sidra_logo";
  const largeImageText = albumName
    ? truncate(albumName, MAX_STRING_LEN)
    : undefined;

  const buttons: Array<{ label: string; url: string }> = [
    { label: app.getName(), url: "https://github.com/wimpysworld/sidra" },
  ];
  if (trackUrl) {
    const displayName = getService(getMusicService()).displayName;
    buttons.push({ label: getDiscordPlayOnText(displayName), url: trackUrl });
  }

  const activity: SetActivity = {
    type: ActivityType.Listening,
    statusDisplayType: StatusDisplayType.DETAILS,
    details,
    state,
    largeImageKey,
    largeImageText,
    smallImageKey: "sidra_logo",
    smallImageText: app.getName(),
    buttons,
  };

  // Discord draws the progress bar from absolute timestamps, so the start is
  // back-dated by the current playhead and the end sits one duration past it.
  const snap = player.playbackSnapshot();
  if (snap.isPlaying && durationMs > 0) {
    const currentPositionMs = snap.positionUs / 1000;
    const now = Date.now();
    activity.startTimestamp = new Date(now - currentPositionMs);
    activity.endTimestamp = new Date(now - currentPositionMs + durationMs);
  }

  client.user
    ?.setActivity(activity)
    .then(() => {
      discordLog.debug("activity updated:", trackName);
    })
    .catch((err: Error) => {
      discordLog.warn("failed to set activity:", err.message);
    });
}

function scheduleReconnect(player: Player): void {
  if (!getDiscordEnabled()) return;
  if (reconnectTimer) return;

  const delay = Math.min(RECONNECT_BASE_MS * 2 ** retryCount, RECONNECT_CAP_MS);
  retryCount++;
  discordLog.info(`scheduling reconnect in ${delay}ms (attempt ${retryCount})`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (client?.isConnected) return;
    discordLog.info("attempting reconnect");
    loginOrRetry(player, replaceClient(player), "reconnect");
  }, delay);
}

/** Connects an idle presence client when the tray toggle turns on. */
export function enable(): void {
  const player = playerRef;
  if (!player || !client) return;
  if (!client.isConnected) {
    discordLog.info("enabling Discord presence");
    loginOrRetry(player, client, "enable login");
  }
}

/** Clears presence and cancels activity and reconnect timers when the tray toggle turns off. */
export function disable(): void {
  const player = playerRef;
  if (!player || !client) return;
  disconnectClient(player);
}

/** Starts the presence client and mirrors player events into a Discord activity. */
export function init(ctx: IntegrationContext): void {
  const { player } = ctx;
  playerRef = player;
  discordLog.info("discord presence module initialised");

  client = createClient(player);

  if (getDiscordEnabled()) {
    loginOrRetry(player, client, "initial login");
  }

  // Named listeners let will-quit remove the same function references.
  const onNowPlayingItemDidChange = (
    payload: NowPlayingPayload | null,
  ): void => {
    if (payload) {
      trackName = payload.name ?? null;
      artistName = payload.artistName ?? null;
      albumName = payload.albumName ?? null;
      artworkUrl = payload.artworkUrl;
      durationMs = payload.durationInMillis ?? 0;
      // getShareUrl() rebuilds the link from the catalogue id when payload.url
      // is absent, which it always is on a library item.
      trackUrl = getShareUrl(payload);
    } else {
      clearTrackMetadata();
    }

    // A track change supersedes an earlier pause, so the pending clear-activity
    // timer must not fire over the new track.
    pauseTimeout.cancel();

    scheduleUpdate(player);
  };

  const onPlaybackStateDidChange = (payload: PlaybackStatePayload): void => {
    pauseTimeout.report(payload?.state === PlaybackState.Playing);
    scheduleUpdate(player);
  };

  player.on("nowPlayingItemDidChange", onNowPlayingItemDidChange);
  player.on("playbackStateDidChange", onPlaybackStateDidChange);

  app.on("will-quit", () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    pauseTimeout.destroy();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    // Do not wait for `clearActivity()` because shutdown must not wait on Discord RPC.
    if (client) {
      retireClient(client, false);
      client = undefined;
    }

    player.removeListener("nowPlayingItemDidChange", onNowPlayingItemDidChange);
    player.removeListener("playbackStateDidChange", onPlaybackStateDidChange);

    clearTrackMetadata();
    retryCount = 0;
  });
}
