# Sidra - Specification

A minimal Apple Music desktop client. CastLabs Electron wraps `music.apple.com` and `classical.music.apple.com` directly, injecting a lightweight hook script to bridge MusicKit.js events to native platform media controls. `src/musicService.ts` holds the registry of both services. Apple maintains the UI; Sidra maintains the bridge.

The codebase is tightly focused and as lean as possible. Five runtime dependencies.

---

## Table of Contents

- [Technology Stack](#technology-stack)
- [Architecture](#architecture)
- [Source Structure](#source-structure)
- [Dependencies](#dependencies)
- [IPC Event Flow](#ipc-event-flow)
- [Controller Navigation](#controller-navigation)
- [Fast Playlist Start](#fast-playlist-start)
- [MusicKit Hook Script](#musickit-hook-script)
- [Platform Media Controls](#platform-media-controls)
- [MPRIS Specification](#mpris-specification)
- [Volume Sync](#volume-sync)
- [Region and Storefront](#region-and-storefront)
- [Apple Music Classical](#apple-music-classical)
- [Authentication](#authentication)
- [Theming](#theming)
- [Discord Rich Presence](#discord-rich-presence)
- [Last.fm Scrobbling](#lastfm-scrobbling)
- [Track Change Notifications](#track-change-notifications)
- [Settings Window](#settings-window)
- [Tray](#tray)
- [macOS Dock](#macos-dock)
- [Windows Taskbar](#windows-taskbar)
- [Progress Bar](#progress-bar)
- [Share Sheet](#share-sheet)
- [Application Menu](#application-menu)
- [Auto-update](#auto-update)
- [Feature Inventory](#feature-inventory)
- [Risk Assessment](#risk-assessment)

---

## Technology Stack

| Component | Choice | Rationale |
|---|---|---|
| Shell | `castlabs/electron-releases` (wvcus) | Widevine CDM - no alternative exists |
| Language | TypeScript | Type safety, ecosystem match |
| Renderer content | `music.apple.com` and `classical.music.apple.com` | Zero UI code; Apple maintains it |
| MusicKit hook | Injected JS script post-page-load | Hooks `MusicKit.getInstance()` events |
| Preload | Isolated IPC bridge and Gamepad polling | Renderer bridge and controller navigation without Node.js exposure |
| MPRIS (Linux) | `dbus-next` directly | Full control, clean service name |
| Windows controls | Chromium `mediaSession` → GSMTC | Built-in bridge, identity via `setAppUserModelId` |
| Windows taskbar | `win.setThumbarButtons()` + `win.setOverlayIcon()` | Thumbnail toolbar and overlay badge |
| macOS controls | Chromium `mediaSession` → MPNowPlayingInfoCenter | Built-in bridge, identity via bundle name |
| macOS dock | `app.dock.setMenu()` + `win.setProgressBar()` | Right-click menu and progress bar |
| Config | `electron-conf` | Persistent config (storefront, theme, preferences) |
| Build | `electron-builder` | AppImage + deb + rpm (Linux), DMG (macOS), NSIS (Windows) |
| Package manager | npm | Simplest option; avoids pnpm's strict semver parsing issues with CastLabs `+wvcus` tag |

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│ CastLabs Electron (Widevine CDM auto-installed)                  │
│                                                                  │
│  ┌──────────────────────┐      ┌─────────────────────────────┐   │
│  │  Main Process        │◄─IPC─│  Renderer Process           │   │
│  │                      │      │  music.apple.com            │   │
│  │  ┌────────────────┐  │      │  classical.music.apple.com  │   │
│  │  │ IPC event hub  │  │      │  ┌──────────────┐           │   │
│  │  │ (player.ts)    │  │      │  │ MusicKit.js  │           │   │
│  │  └───────┬────────┘  │      │  └──────┬───────┘           │   │
│  │          │           │      │         │ events            │   │
│  │  ┌───────▼────────┐  │      │  ┌──────▼───────┐           │   │
│  │  │ Integrations   │  │      │  │ Hook script  │           │   │
│  │  │ ├─ MPRIS       │◄─┼──────┼──┤(injected JS) │           │   │
│  │  │ ├─ Discord RPC │  │      │  └──────────────┘           │   │
│  │  │ ├─ Notifier    │  │      │                             │   │
│  │  │ └─ Taskbar/Dock│  │      │  ┌──────────────┐           │   │
│  │  └───────┬────────┘  │      │  │  preload.ts  │           │   │
│  │          │           │      │  │ IPC + Gamepad│           │   │
│  │  ┌───────▼────────┐  │      │  └──────────────┘           │   │
│  │  │ electron-conf  │  │      └─────────────────────────────┘   │
│  │  └────────────────┘  │                                        │
│  └──────────────────────┘                                        │
└──────────────────────────────────────────────────────────────────┘
         │ D-Bus (Linux)
    ┌────▼───────┐
    │  playerctl │
    │  KDE/GNOME │
    │  etc.      │
    └────────────┘
```

The sandboxed isolated preload owns standard Gamepad polling for both services. It sends private controller actions to the main process, which dispatches native key pairs or uses guarded navigation history. This path does not enter Apple's main world or query Apple's DOM.

---

## Source Structure

```
sidra/
├── src/
│   ├── main.ts                    - bootstrap, Widevine wait, window, IPC hub
│   ├── preload.ts                 - contextBridge exposure plus isolated standard Gamepad polling
│   ├── controller.ts              - private controller actions, channel constants, and guards
│   ├── controllerIPC.ts           - action validation, native key input, and guarded Back navigation
│   ├── config.ts                  - electron-conf wrapper
│   ├── i18n.ts                    - locale detection, JSON loader, and re-exported translation records
│   ├── paths.ts                   - getAssetPath() and getProductInfo() utilities
│   ├── player.ts                  - TypedEmitter, PlayerEvents, PlaybackState (0-9), IntegrationContext
│   ├── storefront.ts              - buildAppleMusicURL(), buildItmsRouteURL(), extractStorefrontFromURL(), handleStorefrontNavigation()
│   ├── musicService.ts            - music service registry (MUSIC_SERVICES): host, origin, start pages, navigation allowlist
│   ├── serviceSwitch.ts           - switchService() and routeToMusicService(); the one service-switch sequence
│   ├── contentReady.ts            - CONTENT_READY_SELECTOR and contentReadyProbeScript()
│   ├── itms.ts                    - pure itms:// URL parser and argv extraction
│   ├── types/
│   │   ├── electron.d.ts          - module augmentations for CastLabs type gaps
│   │   └── hook.d.ts              - hook-preload contract: SidraHook, AMWrapperBridge, SendChannel, ReceiveChannel, SidraCommandMessage, Window augmentations
│   ├── theme.ts                   - theme lifecycle: ThemeName, resolveTheme(), getThemeCss(), applyTheme(), injectThemeCss(), initThemeCSS()
│   ├── palettes.ts                - bundled theme registry (BUNDLED_THEMES), BundledThemeName, themeLabel()
│   ├── customTheme.ts             - validates the custom JSON colour palette
│   ├── themeTemplate.ts           - pure palette→CSS renderer (buildThemeCss())
│   ├── artwork.ts                 - downloadArtwork(), cleanArtworkCache(); UUID-based multi-file cache
│   ├── autoUpdate.ts              - isAutoUpdateSupported(), initAutoUpdate(), quitAndInstall(); electron-updater
│   ├── update.ts                  - checkForUpdates() via GitHub API; UpdateInfo state
│   ├── wedgeDetector.ts           - detects playback stalls and auto-skips forward
│   ├── pauseTimer.ts              - createPauseTimer() factory; shared by tray, dock, Discord integrations
│   ├── utils.ts                   - errorMessage() utility
│   ├── notify.ts                  - notification gate: createNotification(), notificationsAvailable(), initNotificationProbe()
│   ├── notificationDaemon.ts      - D-Bus probe for org.freedesktop.Notifications (Linux only)
│   ├── linuxNotifications.ts      - Track notifications and actions over D-Bus (Linux only)
│   ├── utils/
│   │   └── progressBar.ts         - updateProgressBar() / clearProgressBar(); platform-agnostic win.setProgressBar()
│   ├── aboutWindow.ts             - showAboutWindow() and related constants (extracted from tray.ts)
│   ├── tray.ts                    - system tray icon, context menu, tray state manager
│   └── integrations/
│       ├── mpris/
│       │   └── index.ts           - D-Bus MPRIS service (Linux only)
│       ├── discord-presence/
│       │   └── index.ts           - Discord RPC with retry/debounce
│       ├── lastfm/
│       │   └── index.ts           - Last.fm auth, now-playing and scrobble submission
│       ├── notifications/
│       │   └── index.ts           - Track change desktop notifications
│       ├── macos-dock/
│       │   └── index.ts           - Dock right-click menu + progress bar (macOS only)
│       └── windows-taskbar/
│           └── index.ts           - Thumbnail toolbar + overlay icon + progress bar (Windows only)
├── assets/
│   ├── musicKitHook.js            - Injected post-load into music.apple.com and
│   │                                 classical.music.apple.com. Must be listed in
│   │                                 electron-builder's `asarUnpack`: it is read with
│   │                                 readFileSync at runtime and will crash AppImage
│   │                                 builds if packed inside the asar archive
│   ├── fastPlaylistQueue.js       - Injected post-load; starts library playlists from a saved track list
│   │                                 (see Fast Playlist Start). Must be listed in `asarUnpack`
│   ├── navigationBar.js           - Injected post-load; adds back/forward/reload buttons to sidebar.
│   │                                 Its `__SIDRA_NAV_LABELS__` placeholder is replaced with the
│   │                                 localised aria-labels when src/main.ts reads the file
│   ├── authFrameFix.js            - Injected into Apple's sign-in iframe; hides the passkey and
│   │                                 "Sign in with iPhone" options. Its `__SIDRA_AUTH_FIX__`
│   │                                 placeholder is replaced with the stylesheet and container
│   │                                 selectors when src/main.ts reads the file. Must be listed
│   │                                 in electron-builder's `asarUnpack`
│   ├── about.html                 - About window content, receives product info via query params
│   ├── splash.html                - Splash screen shown during startup
│   ├── windowChrome.css           - Chrome shared by splash.html and about.html: the reset, the
│   │                                 background, the body layout and the icon rule. Both pages
│   │                                 load it with a <link>, so both carry `style-src 'self'` in
│   │                                 their CSP. Must be listed in `asarUnpack`
│   ├── sidra-logo.png             - Product logo used in About window
│   ├── locales/
│   │   ├── loading.json           - 1 translation record: LOADING_TEXT
│   │   ├── tray.json              - 37 translation records: tray menu, dock, Windows taskbar
│   │   │                             and navigation bar labels
│   │   ├── about.json             - 4 translation records: about window labels
│   │   └── update.json            - 5 translation records: auto-update labels
│   ├── styleFix.css               - CSS overrides injected via webContents.insertCSS()
│   │                                 Hides "Get the app" and "Open in Music" banners
│   │                                 that Apple shows to push users toward native apps
│   ├── authStyleFix.css           - CSS injected into Apple auth iframes to hide
│   │                                 unsupported passkey and "Sign in with iPhone" options
│   └── icons/
│       ├── sidraTemplate.png      - macOS tray (template image)
│       ├── sidra-tray.png         - Windows tray
│       ├── sidra-tray-outline.png - GNOME tray (outlined icon)
│       ├── sidra-tray-dark.png    - Other Linux trays (dark theme)
│       ├── sidra-tray-light.png   - Other Linux trays (light theme)
│       └── tray/menu/
│           ├── dark/              - 18px dark-theme menu item PNGs
│           └── light/             - 18px light-theme menu item PNGs
├── build/
│   ├── icon.png, icon.icns, icon.ico
│   └── afterPack.cjs
├── package.json
└── tsconfig.json
```

---

## Dependencies

Sidra keeps runtime dependencies narrow and purpose-driven. Each package must provide a platform integration or maintenance function that Electron, Node.js, or the standard library does not already cover.

`package.json` is the source of truth for direct dependency names and version ranges. `package-lock.json` is the source of truth for resolved packages.

Current dependency roles:

- CastLabs Electron - application shell and Widevine CDM support
- electron-builder - distributable package creation
- TypeScript and Vitest - type checking and unit tests
- electron-log - application logging
- electron-conf - persistent user configuration
- electron-updater - AppImage and NSIS update checks and installs
- dbus-next - Linux MPRIS integration
- Discord RPC - optional Discord Rich Presence

### Logging

`electron-log` handles all application logging. Use structured log levels consistently:

- `log.info` - startup, integration lifecycle (enabled/disabled), MusicKit hook confirmation, and MPRIS command provenance except successful `Volume` commands
- `log.warn` - recoverable issues, process health warnings, and wedge command provenance
- `log.error` - failures that end a required process, including a renderer process loss
- `log.debug` - IPC event flow, state transitions, and successful MPRIS `Volume` command provenance (noisy, off by default)

The `main` scope records these process events with fixed, allow-listed fields:

| Event | Level | Message |
|---|---|---|
| `unresponsive` | `warn` | `event=unresponsive processType=renderer` |
| `responsive` | `info` | `event=responsive processType=renderer` |
| `render-process-gone` | `error` | `event=render-process-gone processType=renderer reason=<reason> exitCode=<exitCode>` |
| `preload-error` | `warn` | `event=preload-error processType=renderer preloadPath=<basename> errorName=<standard name\|UnknownError>` |
| `child-process-gone` | `warn` | `event=child-process-gone processType=<type> reason=<reason> exitCode=<exitCode> [serviceName=<JSON string>]` |

`preloadPath` contains only the basename. The fixed `errorName` allowlist contains `AggregateError`, `Error`, `EvalError`, `RangeError`, `ReferenceError`, `SyntaxError`, `TypeError`, and `URIError`. Every other value becomes `UnknownError`. Diagnostic logs exclude user-supplied arguments, full URLs, other paths, metadata, messages, stacks, titles, artists, playlist names, usernames, tokens, and credentials.

Diagnostic logging only records existing outcomes. It leaves recovery, dependencies, feature flags, process switches, timers, queues, coalescing, notification gates, and playback behaviour unchanged.

---

## IPC Event Flow

MusicKit events flow from the renderer hook to `player.ts`, which emits them to all integrations. Controller actions use a separate private path from the isolated preload to `controllerIPC.ts`.

When a full-document navigation commits, `main.ts` calls `Player.resetForDocumentReplacement()` before the new hook reports events. The reset sets playback to `PlaybackState.None`, clears the playing flag and position, then emits `playbackStateDidChange` before `nowPlayingItemDidChange(null)`. Same-document navigation does not reset the player. Repeat, shuffle, and volume stay unchanged.

### Renderer → Main (via `ipcRenderer.send`)

| Event | Payload | Consumers |
|---|---|---|
| `playbackStateDidChange` | `{ status: bool, state }` | MPRIS, Discord, Last.fm, Notifications, Dock, Taskbar |
| `nowPlayingItemDidChange` | `NowPlayingPayload` (see `src/player.ts`) or `null` | MPRIS, Discord, Last.fm, Notifications, Dock, Taskbar |
| `queueDidChange` | Validated `QueueSnapshot`, at most 21 occurrences | MPRIS TrackList |
| `timedMetadataDidChange` | Bounded song candidate, or an incomplete-transition marker | Last.fm, MPRIS, Notifications |
| `playbackCapabilitiesDidChange` | `PlaybackCapabilities` | MPRIS |
| `playbackStopped` | `{ requestId, success }` | MPRIS |
| `hookReady` | Injected document generation, validated against the current document | MPRIS |
| `playbackTimeDidChange` | Position in microseconds | MPRIS, Dock, Taskbar |
| `repeatModeDidChange` | Mode integer (0/1/2) | MPRIS |
| `shuffleModeDidChange` | Mode integer | MPRIS |
| `volumeDidChange` | Volume float (0.0-1.0) | MPRIS |
| `nav:back` | (none) | Main process navigation |
| `nav:forward` | (none) | Main process navigation |
| `nav:reload` | (none) | Main process navigation |

`controller:action` is not part of `SendChannel` or `SEND_CHANNELS`. The isolated preload sends this private channel directly, and `initControllerIPC()` accepts only the six `ControllerAction` values from the main window's `webContents`. It ignores controller input while the window is not focused.

### MusicKit.js Enum Values

MusicKit.js exposes enums as integer values. These are the concrete mappings observed at runtime:

**`MusicKit.PlaybackStates`:**

| Value | State |
|---|---|
| 0 | none |
| 1 | loading |
| 2 | playing |
| 3 | paused |
| 4 | stopped |
| 5 | ended |
| 6 | seeking |
| 7 | waiting |
| 8 | stalled |
| 9 | completed |

**`MusicKit.PlayerRepeatMode`:**

| Value | Mode |
|---|---|
| 0 | none |
| 1 | one |
| 2 | all |

**`MusicKit.PlayerShuffleMode`:**

| Value | Mode |
|---|---|
| 0 | off |
| 1 | songs |

### Main → Renderer (via `webContents.send` + preload bridge)

Integrations send commands to the renderer via a two-stage bridge:

1. Main process calls `webContents.send(channel, ...args)` for each command channel
2. Preload script receives via `ipcRenderer.on(channel)` for each channel in `RECEIVE_CHANNELS`
3. Preload forwards to the main world via `window.postMessage({ type: 'sidra:command', channel, args }, window.location.origin)`
4. `musicKitHook.js` listens for `sidra:command` messages and dispatches to `window.__sidra` methods

The `window.location.origin` target keeps the bridge service-agnostic: it passes the sandbox same-origin check on both `music.apple.com` and `classical.music.apple.com` without a hardcoded origin.

The command bridge uses the `RECEIVE_CHANNELS` allowlist in `src/preload.ts` and the `COMMANDS` allowlist in `assets/musicKitHook.js`, which must stay in sync. `src/types/hook.d.ts` declares `SendChannel` and `ReceiveChannel` union types used by `src/preload.ts` (`Set<SendChannel>`, `Set<ReceiveChannel>`), enforcing channel sync at compile time. Contract tests in `test/player.test.ts` verify alignment via `expectTypeOf`.

The MPRIS and wedge dispatch sites log command provenance without command arguments. `result=sent` means that Sidra invoked the local action. `result=dropped` means that the required main window was unavailable. The result does not confirm that the renderer completed the command.

| Control | Method | Triggered by |
|---|---|---|
| Play | `window.__sidra.play()` | MPRIS `Play()` |
| Pause | `window.__sidra.pause()` | MPRIS `Pause()` |
| Stop | `window.__sidra.stop(requestId)` | MPRIS `Stop()` |
| Play/Pause toggle | `window.__sidra.playPause()` | MPRIS `PlayPause()` |
| Next track | `window.__sidra.next()` | MPRIS `Next()` |
| Previous track | `window.__sidra.previous()` | MPRIS `Previous()` |
| Seek | `window.__sidra.seek(seconds)` | MPRIS `Seek()`, `SetPosition()` |
| Set volume | `window.__sidra.setVolume(float)` | MPRIS volume property |
| Set repeat mode | `window.__sidra.setRepeat(mode)` | MPRIS `LoopStatus` |
| Set shuffle mode | `window.__sidra.setShuffle(mode)` | MPRIS `Shuffle` |
| Open media URL | `window.__sidra.openUri(url)` | MPRIS `OpenUri()` |
| Select queued occurrence | `window.__sidra.goTo(occurrenceId)` | MPRIS TrackList `GoTo()` |

---

## Controller Navigation

The same sandboxed `src/preload.ts` runs for Apple Music and Apple Music Classical. It uses the browser Gamepad API only for connected controllers whose `mapping` is `standard`.

### Input mapping

| Standard button | Controller action | Main-process result |
|---|---|---|
| 12 | `up` | `keyDown` then `keyUp` for `Up` |
| 13 | `down` | `keyDown` then `keyUp` for `Down` |
| 14 | `left` | `keyDown` then `keyUp` for `Left` |
| 15 | `right` | `keyDown` then `keyUp` for `Right` |
| 0 | `select` | `keyDown` then `keyUp` for `Enter` |
| 1 | `back` | `navigationHistory.goBack()` only when `canGoBack()` returns true |

The native fixed-key mapping lets Apple's existing keyboard navigation choose the focused element. Controller support does not add Apple DOM selectors, main-world injection, media controls, settings, translations, dependencies, or runtime assets.

### Preload lifecycle

Polling uses one `requestAnimationFrame` loop. The loop starts only when a standard controller is present and the page is visible, active, and focused. It stops when no standard controller remains or the page cannot accept input.

A D-pad press repeats after 400 ms and then every 100 ms. Select and Back do not repeat. Each controller index has independent button state.

The preload suppresses buttons that are held during its initial sample. It applies the same release-before-input rule after `controller:reset`, window blur, a hidden document, `pagehide`, or a frame gap above 1,000 ms. The main process sends `controller:reset` on every main-frame `did-start-navigation`, so navigation cannot carry a held press into a replacement document.

The sandboxed preload must compile as one runtime file. Its only runtime `require()` is `electron`, so controller types use type-only imports and the channel literals in `preload.ts` use `satisfies` checks.

### Private IPC

`controller:action` carries one validated `ControllerAction` from the preload to the main process. `controller:reset` runs in the reverse direction. Neither channel is exposed through `window.AMWrapper`, routed through `window.postMessage()`, or added to the MusicKit hook allowlists.

### Tests

`test/controller.test.ts` checks the action union and channel guards. `test/controllerIPC.test.ts` checks sender and payload validation, focus gating, ordered key pairs, and guarded Back navigation. `test/preload.test.ts` checks the single-file preload, demand-driven polling, mappings, repeat timing, lifecycle resets, held-input suppression, controller isolation, and the private IPC boundary. `test/main.test.ts` checks IPC initialisation, shared guarded Back navigation, and main-frame navigation resets. These tests are automated. No physical controller validation is recorded.

---

## Fast Playlist Start

`assets/fastPlaylistQueue.js` is injected after the MusicKit hook. Starting a song, Play or Shuffle in a large library playlist makes Apple's page call `setQueue({ playlists: [id] })`, and MusicKit then fetches the tracks one page at a time before playback, which took 17 to 22 seconds on a 1,787-track playlist. The script wraps `setQueue` for requests that play one library playlist (`p.` IDs), fetches the complete track list eight pages at a time or reads it from storage, and passes it as `items`. MusicKit builds the same queue in under 100 ms. The script never reads or changes the DOM, never starts playback and never writes `shuffleMode`.

### Saved data

The playlist's tracks are saved in IndexedDB (`sidra-fast-queue`) on the user's machine, because MusicKit needs each track's title and artwork. That takes about 0.65 KB a track, and sign-out deletes it. Every play that takes the fast path first asks the API for the playlist's modified date and track total. If they match the saved copy, the copy is used. If they differ, the playlist is fetched again, played from the fresh list and saved for the next play. A reorder changes the modified date, and an added or removed song changes the total. Opening a playlist page prepares it in the background.

The saved data is limited to 20 playlists, 5 MB in total and 30 days since a playlist was saved, and the oldest go first. A playlist over 5 MB is not saved and is fetched on each play. `mk.unauthorize()` deletes everything and tries again, up to three times, when the delete does not commit.

A page request or change check that fails is tried once more. MusicKit returns an HTTP error such as a 429 or 500 as a body instead of throwing, and that counts as a failure too. A storage call that does not answer within three seconds counts as failed, so a broken or cleared database never holds up playback, and the database is opened again on the next use.

### When Apple's request runs instead

The script sends Apple's own `setQueue` request, unchanged, for anything it cannot queue exactly as Apple would:

- requests that are not a single library playlist, and `startPlaying: false`
- a chosen song while shuffle is on, because MusicKit ignores `startWith` then
- a song that is not in the list, an empty list, or a list that could not be fetched completely
- a playlist that repeats a song, because MusicKit keeps one copy of an item ID passed in `items` while Apple's queue keeps repeats
- a fast request that throws or builds an empty queue, in which case Apple's request is sent once

MusicKit drops tracks without play parameters, so the script leaves them out. The first play of a playlist that has not been prepared waits for the whole list. That is faster than Apple's page-by-page fetch and slower than a play from saved data.

---

## MusicKit Hook Script

Injected into `music.apple.com` and `classical.music.apple.com` after page load via `webContents.executeJavaScript()`. Polls for `MusicKit` availability, hooks events, and exposes the `window.__sidra` control object. `isAllowedNavigationUrl()` gates both injection sites, so the hook never reaches a third host.

`assets/musicKitHook.js` is read with `fs.readFileSync` at runtime in the main process. It must be listed in the `asarUnpack` array in `electron-builder` configuration; without it, AppImage builds will crash on startup because the file is inaccessible inside the packed asar archive.

```javascript
// Structure of assets/musicKitHook.js
// Not inlined in full; see the source file for the complete implementation.

(function () {
  // Injection guard: set synchronously at IIFE top level and never cleared.
  // Re-running the IIFE would install duplicate message listeners (#154, #153).
  if (window.__sidraHookInjected) return;
  window.__sidraHookInjected = true;

  function attachToInstance(mk) {
    // Per-instance marker, read by the 5-second monitor below. It is not an
    // injection guard: __sidraHookInjected is. The assignment is the first
    // statement, before anything that can throw. A marker assigned last went
    // stale on a throw, so the monitor re-attached on every cycle and added
    // a duplicate set of listeners each time.
    window.__sidraHookedMk = mk;

    // Then, in this order: stopVolumePoll(), attachPlaybackListeners(mk),
    // attachVolume(mk). The stop runs first so a throw in either attach
    // cannot leave a second timer polling the replaced instance.

    // Event listeners: playbackStateDidChange, nowPlayingItemDidChange,
    // playbackTimeDidChange (forwards the position, then calls
    // reportPositionState()), repeatModeDidChange, shuffleModeDidChange,
    // playbackVolumeDidChange

    // reportPositionState() writes navigator.mediaSession.setPositionState().
    // clearPositionState() runs when nowPlayingItemDidChange delivers null.

    // nowPlayingItemDidChange sends ALL fields including:
    // audioTraits, trackNumber, targetBitrate, discNumber, composerName,
    // releaseDate, contentRating, itemType, containerId, containerType,
    // containerName, isrc, queueLength, queueIndex

    // Volume polling: stores lastVolume, sends initial volume on attach,
    // polls mk.volume at 250ms intervals, sends IPC only on change

    // window.__sidra control object, assigned last:
    //   play, pause, stop, playPause, next, previous, openUri,
    //   seek, setVolume, setRepeat, setShuffle
  }

  // Contains an attachment failure and logs it. The monitor's own catch
  // would swallow the error silently, and a throw on the first call must
  // not abort the message and pointerover listeners below.
  function attachSafely(mk) {
    try { attachToInstance(mk); } catch (err) { console.error(/* ... */); }
  }

  const waitForMK = setInterval(() => {
    if (!window.MusicKit) return;
    clearInterval(waitForMK);

    // sidra:command message listener for preload bridge:
    //   window.addEventListener('message', ...) dispatches
    //   incoming { type: 'sidra:command', channel, args } messages
    //   to the matching window.__sidra method via a COMMANDS allowlist.
    //   It indexes window.__sidra?.[method], because a failed attach
    //   leaves no hook object while the listener still runs.

    attachSafely(MusicKit.getInstance());

    // A passive pointerover listener on window resolves the current volume
    // control with target.closest('.chrome-volume'). bindVolumeWheel() removes
    // the old control's wheel listener, then adds a non-passive wheel listener
    // to the current control. The handler steps the live instance volume by 5%.

    // 5-second monitor: compares MusicKit.getInstance() against
    // window.__sidraHookedMk and calls attachSafely() when the singleton
    // is replaced.
    setInterval(() => { /* ... */ }, 5000);
  }, 500);
})();
```

### Media session position state

`reportPositionState()` gives the OS media controls an explicit position rather than letting Chromium infer one. It runs on every `playbackTimeDidChange` tick. Duration comes from `mk.currentPlaybackDuration` when that value is finite and positive, otherwise from `nowPlayingItem.attributes.durationInMillis / 1000`. Position is clamped with `Math.min(position, duration)`.

Every bail-out calls `clearPositionState()`, so no return path leaves the previous item's state installed. An unresolvable duration or position clears the state instead of reporting `duration: Infinity`, because the hook cannot tell genuinely unbounded media (a radio station) from a duration that has not resolved yet.

### Audio Quality Metadata Caveats

MusicKit.js does not expose the actual codec, bitrate, or sample rate of the audio stream. Quality negotiation happens at the HLS/CDN level, invisible to JavaScript. The available properties are misleading if taken at face value:

- `item.attributes.audioTraits` (e.g. `['lossless', 'lossy-stereo']`) indicates what formats the track *supports*, not what is currently playing. Values observed: `atmos`, `lossless`, `lossy-stereo`, `hi-res-lossless`.
- `mk.bitrate` reflects the *target* bitrate preference (`MusicKit.PlaybackBitrate.HIGH` = 256, `STANDARD` = 64), not actual playback quality. Apple's own documentation states it "does not necessarily represent the actual bit rate of the item being played". Log it as `targetBitrate` to make the semantics explicit.

---

## Platform Media Controls

The correct approach differs by platform. Conflating them is what goes wrong.

### Linux: Explicit MPRIS via dbus-next

**Service name**: `org.mpris.MediaPlayer2.sidra`

Chromium has a built-in MPRIS bridge (via `navigator.mediaSession`) that must be disabled to avoid conflicts. It registers as `org.mpris.MediaPlayer2.chromium.instance{PID}`, which is useless for app identity. Both Cider and apple-music-wrapper disable it and implement their own D-Bus service.

```typescript
// In main.ts, before app.whenReady()
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-features', 'UseOzonePlatform,WaylandWindowDecorations');
  app.commandLine.appendSwitch('disable-features', 'MediaSessionService,WaylandWpColorManagerV1,AudioServiceOutOfProcess');
  app.setDesktopName('sidra.desktop');
}
```

**PulseAudio stream identity**: Chromium hard-codes `application.name = "Chromium"` and `application.icon_name = "chromium-browser"` on PulseAudio/PipeWire streams via explicit API calls; `PULSE_PROP_*` environment variables are ineffective. Sidra fixes this by disabling `AudioServiceOutOfProcess` (moves audio in-process so `SetGlobalAppName` reaches PulseAudio) and calling `app.setDesktopName('sidra.desktop')` (sets `CHROME_DESKTOP` for `GetXdgAppId()`). See [electron/electron#27581](https://github.com/electron/electron/issues/27581).

### macOS: Chromium's Built-in mediaSession Bridge

Chromium maps `navigator.mediaSession` to `MPNowPlayingInfoCenter` automatically. The **app bundle name** determines what appears in the Now Playing widget (Control Centre, Lock Screen). electron-builder takes this name from the top-level `productName` in `package.json`.

### macOS: Dock Menu and Progress Bar

`src/integrations/macos-dock/index.ts` adds a right-click dock icon menu via `app.dock.setMenu()`. When a track is playing the menu shows the track and artist name (display-only), a Share item (if a URL is available), and play/pause, next, previous controls. With no track the header is the localised "Not Playing" label. The menu clears to that idle form after 30 seconds of pause (matching the tray timeout). The dock progress bar uses `win.setProgressBar()` via `src/utils/progressBar.ts`, updated on every `playbackTimeDidChange` event and cleared on stop, idle, or pause timeout.

Guarded with `process.platform === 'darwin'`.

### Windows: Chromium's GSMTC Bridge

Chromium maps `navigator.mediaSession` to Global System Media Transport Controls. Identity is set by:

```typescript
// main.ts - must run before app.whenReady()
if (process.platform === 'win32') {
  app.setAppUserModelId('com.wimpysworld.sidra');
}
```

The GSMTC overlay (media flyout on Windows 11) will show "Sidra" as the controlling app. `app.setAppUserModelId()` is also required for desktop notifications to appear on Windows - without it, `Notification.show()` is silently ignored.

### Windows: Taskbar Thumbnail Toolbar and Overlay Icon

`src/integrations/windows-taskbar/index.ts` provides three integrations via the Windows taskbar thumbnail preview:

**Thumbnail toolbar** (`win.setThumbarButtons()`): previous, play/pause, and next buttons, tooltipped from `getTrayStrings()`. Icons are loaded from the 18px tray PNGs via `nativeImage.createFromPath()`, picking the dark or light variant from `nativeTheme.shouldUseDarkColorsForSystemIntegratedUI` and reloading on `nativeTheme.updated`. Button registration is deferred until `win.once('show', ...)` - Windows silently drops `setThumbarButtons()` calls on hidden windows.

**Overlay icon** (`win.setOverlayIcon()`): displays a play or pause badge on the taskbar button, with the matching localised label as its accessibility description. Cleared on stop or idle. Skipped during transient states (Loading, Seeking, Waiting, Stalled) to prevent flicker.

**Progress bar** (`win.setProgressBar()`): uses the shared `src/utils/progressBar.ts` utility.

Guarded with `process.platform === 'win32'`.

---

## MPRIS Specification

The `org.mpris.MediaPlayer2.Player` interface exposes the following properties and methods.

### Properties

| Property | Access | Sidra approach |
|---|---|---|
| `PlaybackStatus` | Read | From `playbackStateDidChange` |
| `LoopStatus` | Read/Write | Bidirectional via `repeatModeDidChange` |
| `Rate` | Read/Write | Always 1.0. Writing 0 pauses. Other writes leave the rate unchanged |
| `Shuffle` | Read/Write | Bidirectional via `shuffleModeDidChange` |
| `Metadata` | Read | Queue-item metadata, effective duration, and timed radio song updates |
| `Volume` | Read/Write | Bidirectional with suppression flag |
| `Position` | Read | Updated from `playbackTimeDidChange` (microseconds) |
| `MinimumRate` | Read | 1.0 |
| `MaximumRate` | Read | 1.0 |
| `CanGoNext` | Read | true |
| `CanGoPrevious` | Read | true |
| `CanPlay` | Read | Current item exists and MusicKit exposes `play()` |
| `CanPause` | Read | Current item exists and MusicKit exposes `pause()` |
| `CanSeek` | Read | False without an item or seek method. True when seekability is known or unknown |
| `CanControl` | Read | true |

### Methods

| Method | Sidra approach |
|---|---|
| `Next()` | `mk.skipToNextItem()` |
| `Previous()` | `mk.skipToPreviousItem()` |
| `PlayPause()` | Toggle based on `mk.isPlaying`, or resume after pending Stop |
| `Play()` | `mk.play()`, after pending Stop completes |
| `Pause()` | `mk.pause()` |
| `Stop()` | Pause, then rewind finite media without clearing the queue. Confirm completion by request ID |
| `Seek(Offset)` | Add the microsecond offset. Clamp below zero. Skip forward beyond known duration |
| `SetPosition(id, pos)` | Seek only for the current track ID and a valid position within known duration |
| `OpenUri(uri)` | Validate an Apple Music service URL, then ask the ready hook to start that media |

The hook reports changed capabilities on item and playback changes, and through the existing 250 ms poll. Document replacement clears capabilities and hook readiness.
Unknown duration does not prove that seeking is unavailable. MPRIS keeps `CanSeek` true when the hook reports unknown seekability.
Both seek methods respect `CanSeek`. A relative seek beyond known duration skips forward before numeric conversion.
Other targets must permit safe conversion to seconds. Arithmetic stays in `BigInt` until that check passes.

Stop waits up to five seconds for the rewind and reports success or failure. MPRIS accepts only the current request's success and expires unanswered requests after six seconds.
Play and Play/Pause wait for a pending Stop. A later Pause cancels deferred resume. Item changes and document replacement invalidate stale commands.

`OpenUri` accepts credential-free HTTPS URLs on `music.apple.com` and `classical.music.apple.com`, with the registered origin and default port.
An already-ready page on the requested service receives the command directly. Otherwise, `switchService()` navigates and waits up to ten seconds for the matching hook.
Same-origin redirects update that match. Superseding navigation cancels the pending request.
The hook serialises `mk.setQueue({ url, startPlaying: true })` calls and bounds each wait to five seconds.
A timed-out SDK call stays serialised until it settles. Playback still depends on MusicKit accepting the URL.

MPRIS command provenance uses `source=mpris method=<method> [channel=<channel>] result=sent|dropped`. A successful `Volume` command logs at `debug`. A dropped `Volume` command and all other results log at `info`. Renderer commands include their channel. `OpenUri` also logs navigation without a channel. `Raise` and `Quit` omit the channel. Rejected values and URIs use generic warnings without request data.

### Signals

| Signal | Behaviour |
|---|---|
| `Seeked` | Emit on item resets and position discontinuities above approximately one second. Ordinary position updates change the cached value only |

### Metadata Mapping

| MPRIS property | MusicKit source |
|---|---|
| `mpris:trackid` | `/org/sidra/tracklist/{occurrenceId}`, matching the TrackList occurrence; legacy payloads without occurrence identity use `/org/sidra/track/{item.id}` |
| `mpris:length` | Effective finite playback duration in microseconds, with item duration as fallback |
| `mpris:artUrl` | `artwork.url` (512x512) |
| `xesam:title` | `attributes.name` |
| `xesam:album` | `attributes.albumName` |
| `xesam:artist` | `[attributes.artistName]` (array) |
| `xesam:genre` | `attributes.genreNames` |
| `xesam:url` | `getShareUrl()` (`attributes.url` → `/song/{catalogId}` → `/song/{globalId}`) |

Library items without `attributes.url` use a catalogue ID to reconstruct `/song/{id}`. Without a URL or catalogue ID, Sidra omits `xesam:url`.
Timed radio metadata updates title, artist, album and share URL while retaining the station track ID, artwork, duration and position.
Missing song fields clear the previous song's fields. A missing song URL falls back to the station URL when available.

### Read-only TrackList

Sidra exports `org.mpris.MediaPlayer2.TrackList` on the existing `/org/mpris/MediaPlayer2` object and reports `HasTrackList=true`. It exposes the current queue occurrence, up to ten before it and up to ten after it. At either end, the window shifts to retain 21 entries when available; shorter queues expose every entry. A loaded queue with no current item uses the clamped MusicKit queue position as its anchor. An empty queue exposes an empty list.

The hook assigns opaque IDs using a `WeakMap` of MusicKit item objects. Separate appearances of the same catalogue recording receive distinct IDs. Retained objects keep their IDs through queue edits and context slides; document or MusicKit instance replacement starts a new namespace. If MusicKit reuses one object for multiple entries, Sidra declines to publish the ambiguous context. Player metadata still identifies the current item. When the current object cannot be associated with the queue, replacement signals report `NoTrack` as the TrackList's current occurrence.

`queueDidChange` carries only the bounded context through the existing generation-checked renderer IPC. `Player` validates its exact shape, identities, uniqueness and metadata fields, caches independent snapshots, and clears them on committed document replacement. The hook observes `queueItemsDidChange`, `queuePositionDidChange` and item changes. The existing 250 ms poll checks for edits MusicKit does not announce; unchanged snapshots send no IPC. Position ticks do not report the queue.

| Member | Behaviour |
|---|---|
| `Tracks` | Ordered occurrence object paths, zero to 21 entries |
| `CanEditTracks` | Always false |
| `GetTracksMetadata(ids)` | Metadata for known exposed IDs, in request order; ignores unknown IDs |
| `GoTo(id)` | Resolve an exposed identity against the live queue, navigate with `changeToMediaAtIndex()`, then rewind seekable media and play; unbounded radio stations resume |
| `AddTrack`, `RemoveTrack` | Return `org.freedesktop.DBus.Error.NotSupported` |

Queue selection shares the serial SDK command chain with `OpenUri`, waits only for a Stop already pending when enqueued, and never replaces queue contents. Queue commands capture that Stop intent at enqueue time so they cannot depend on a later Stop chained behind them. It checks exact occurrence arrival before seeking to zero, including when identical recordings appear twice or the selected entry is already current. Queue requests have bounded waits; timed-out SDK operations retain ownership until they actually settle. Next, Previous, Pause, Stop, Play, PlayPause and Seek cancel stale selection continuations immediately, but issue their SDK calls in order on that same chain, including after a queue timeout. Pause and Stop suppress superseded pending resumes. Stop captures its item generation when it starts, so the preceding queue operation's item change does not discard the newer Stop. Document changes and replaced instances discard waiting controls. Stale or removed identities cause no navigation.

A changed exposed sequence emits `TrackListReplaced`, followed by `PropertiesChanged` with `Tracks` invalidated and no replacement value. In-place metadata edits emit `TrackMetadataChanged` for affected visible occurrences. Changing the current item within an unchanged window uses Player metadata instead of a false replacement signal. Current duration, cached artwork and timed radio labels also refresh the corresponding TrackList metadata. Queue inspection never downloads artwork; only the current item's existing local cache is exposed. `TrackAdded` and `TrackRemoved` are declared but not emitted. Position, volume, repeat and playback-status changes alone cause no TrackList traffic.

The wire-level test runs on a disposable session bus:

```bash
dbus-run-session -- env SIDRA_TEST_MPRIS_BUS=1 npm test -- test/mprisBus.test.ts
```

Live playback verification should additionally cover Apple Music and Classical queues, duplicate recordings, shuffle, service switching and natural gapless advancement. Passing the isolated bus test does not establish MusicKit's behaviour on a live Apple page.

---

## Volume Sync

Cider's MPRIS volume sync is one-directional (MPRIS to MusicKit only, no reliable MusicKit to MPRIS), with a feedback loop on `volumeDidChange`. Sidra fixes this with an ordered queue of pending echoes:

```
MPRIS sets Volume
  → typed player:setVolume command reaches the preload
    → window.postMessage() bridges it to the hook, which sets mk.volume
      → mk fires playbackVolumeDidChange
        → IPC sends the volume back to main
          → the pending-echo queue swallows the echo
```

The `set Volume` accessor in `src/integrations/mpris/index.ts` clamps and rounds the value, schedules its own `Volume` property emission, pushes the value onto `_pendingVolumes` and sends the command. Without the emission, only the client that made the change would know the new value.

`updateVolume()` matches an incoming value against every pending entry within `VOLUME_ECHO_TOLERANCE` (0.01, absorbing floating-point rounding), then discards the matched entry and every older one: echoes arrive in order, so an overtaken set left in the queue would suppress a later in-app change. An unmatched value is an in-app change and is published.

The queue is bounded by `MAX_PENDING_VOLUMES` (8). A full queue drops the value being added, never the oldest entry. The oldest entry is the one the next echo matches, so evicting it would make that echo read as an in-app change and pull the cached volume back behind the level the player reached - the same fault a single pending slot had, where a 0.5, 0.6, 0.7 drag burst left the cached volume one echo behind. An untracked newest value is harmless: its echo matches nothing and writes the level the player actually reached.

A 2000ms safety timeout (`_volumeSafetyMs`) drops the whole queue when no echo arrives, so a missed echo cannot suppress volume updates for the rest of the session.

**PulseAudio sink input volume is intentionally not synced.** MPRIS `Volume` controls MusicKit's software volume (`HTMLMediaElement.volume`) only. The PulseAudio/PipeWire sink input volume shown in pulsemixer and pavucontrol is independent and left to the user via their system mixer. This matches the behaviour of Rhythmbox, Spotify, VLC, mpv, and Clementine. Syncing both would cause double-volume multiplication (e.g. 0.5 × 0.5 = 0.25, −12 dB instead of the expected −6 dB) and would require a `libpulse` binding or fragile `pactl` subprocess calls.

### Volume Event Reporting

`assets/musicKitHook.js` binds `playbackVolumeDidChange`. A CDP session against a running Sidra confirmed that a `mk.volume` write fires that event once and never fires `volumeDidChange`. The hook was bound to `volumeDidChange` until then, so the listener never fired and the 250ms poll was the only reporting path.

The 250ms poll stays as a fallback. On the tested Music page, focus or hover over the volume button exposed `input[type=range][data-testid=volume-control-range]`. Its `input` events changed MusicKit volume and `HTMLMediaElement.volume`, then MPRIS volume. This check did not cover Classical. The poll sends IPC only when the value differs from the last one sent.

The IPC channel is still named `volumeDidChange`. That is Sidra's own channel name, not the MusicKit event name, and the two differ on purpose.

### Scroll to Change Volume

Pointing at the player bar volume control and scrolling changes the volume in 5% steps, up on wheel-up. A passive `pointerover` listener on `window` finds the current control with `event.target.closest('.chrome-volume')`. `bindVolumeWheel()` removes the `wheel` listener from the previous control, then adds a non-passive listener to the current control. The handler writes `window.__sidraHookedMk.volume`, so the value reaches the tray and MPRIS through the existing `volumeDidChange` route. No `sidra:command` channel was added.

The selector matches the `chrome-volume` class token. The two services differ in the element that carries it:

| Service | Volume control | Carries `chrome-volume` |
|---|---|---|
| `music.apple.com` | `div.chrome-volume` wrapping `div.chrome-volume__slider` and `button.chrome-volume__button` | A `div` |
| `classical.music.apple.com` | `div.chrome-player__volume` wrapping `amp-chrome-volume.chrome-volume`, which contains `button.chrome-volume__indicator` and `amp-volume-control` | An `amp-chrome-volume` element |

Matching the element name alone works on Classical and does nothing on Apple Music. A missing range input before focus or hover does not establish that the page has none. Svelte scope hashes are deliberately absent from the selector because they change on any Apple rebuild.

Handler behaviour:

- `event.ctrlKey` returns early, so Ctrl+scroll and pinch still zoom.
- `preventDefault()` fires for each non-zoom event that reaches the bound control, so the page never scrolls under the control. Nothing calls `stopPropagation()`, so Apple's own handlers still see the event.
- `deltaY` accumulates and each 100 pixels applies one step, carrying the remainder. 100 is Chromium's default `deltaY` for one wheel notch, so a mouse gets exactly one step per notch and a touchpad accumulates smoothly. A direction reversal resets the accumulator. The step is never scaled by `deltaY` magnitude: Chromium reports a wheel and a touchpad identically as `DOM_DELTA_PIXEL`, so magnitude would give a wheel a full-range jump and a touchpad an invisible nudge.
- The value is clamped to 0 and 1 and rounded to two decimal places, because MusicKit throws on an out-of-range value and `0.7 - 0.05` is `0.6499999999999999` in binary floating point.
- The base value is read from `window.__sidraHookedMk.volume` on every event, never from a cached local or captured instance, so a dropped MusicKit write self-corrects on the next notch and a replaced instance is used at once.

The non-passive listener stays on the volume control. Putting it on `window` or `document` marks the whole document as a non-fast-scrollable region and makes every wheel event wait for the main thread. The volume control does not exist when the hook runs and is replaced on navigation and service switches, so the passive `pointerover` listener resolves it lazily. It is installed beside the `message` listener in the `waitForMK` callback, where the `__sidraHookInjected` guard covers it once. A `MutationObserver` is not used because one in this file previously cost 180 MiB/s (#153).

---

## Region and Storefront

Loading bare `https://music.apple.com` causes Apple's server to 301-redirect all clients to `/us/new`, regardless of location. Users outside the US see the wrong catalogue on every launch.

### Storefront detection

`app.getLocaleCountryCode()` returns the OS region as an uppercase ISO 3166-1 alpha-2 code (e.g. `GB`, `CH`). Lowercasing this value produces the Apple Music storefront path segment directly. No validation against Apple's API is required - Apple's server redirects any unrecognised storefront code to `/us/new` with a clean 301, so the failure mode is identical to the current bare-URL behaviour.

Fallback chain at startup:

```
1. Read persisted storefront from electron-conf
2. If found → use it
3. If not found → app.getLocaleCountryCode().toLowerCase()
4. If empty string (LC_ALL=C, unset locale) → 'us'
5. Build URL: https://music.apple.com/{storefront}/new[?l={language}]
```

### Persistence

Both services share the `storefront` key, for example `gb`. Each service keeps its own language preference, selected through Apple's language chooser:

| Key | Service | Value |
|---|---|---|
| `language` | Apple Music | BCP 47 tag from `?l=` or the document language, or `null` for no override |
| `classical.language` | Apple Music Classical | BCP 47 tag from `?l=` or the document language, or `null` for no override |

On first launch after upgrade, `config.ts` copies the legacy `language` into an absent `classical.language` before any preference reads or writes. An absent legacy value becomes explicit `null`. An existing Classical value, including `null`, stays unchanged. Later Music changes never seed Classical again.

The `did-navigate` and `did-navigate-in-page` listeners capture explicit `l` parameters against the service identified by the URL host. A missing `l` leaves the preference unchanged in this URL-only handler.

`initPageLanguageTracking()` reads `document.documentElement.lang` after full loads and main-frame in-page navigation when `l` is absent. Apple omits default languages from chooser URLs, so `/jp/new` with document language `ja` records Japanese without a query parameter. Sidra validates and normalises the tag with `Intl.Locale`. An unavailable or invalid document language preserves the preference. Explicit `l` queries take priority.

The asynchronous read must still match the navigation generation, live window, exact service origin, current URL and active service before it updates the preference. Unchanged values cause no write. Sidra adds no separate language control in Settings and does not infer language from the storefront.

### Storefront codes

Apple Music storefront codes are ISO 3166-1 alpha-2 codes lowercased (e.g. `gb`, `us`, `ch`). Apple supports 167+ storefronts. The `?l=` parameter selects a supported UI language. The storefront determines catalogue availability. Apple controls the available translations and catalogue metadata. Sidra does not translate titles, composer names or other metadata.

---

## Apple Music Classical

Sidra loads two Apple web apps from one shell. `src/musicService.ts` holds the registry that describes them. It imports nothing from `electron`, `electron-log`, or `config`, so `src/itms.ts` and the tests can import it without loading Electron.

### Service registry

`MUSIC_SERVICES` maps each `MusicServiceId` to a record with these fields:

| Field | Purpose |
|---|---|
| `id` | `'music'` or `'classical'` |
| `host` | Hostname, matched exactly by the navigation allowlist |
| `origin` | URL prefix used by `buildAppleMusicURL()` |
| `displayName` | Label shown in the tray Player submenu |
| `authFrameHosts` | Authentication iframe hostnames `setupAuthFrameInjection()` accepts |
| `contentReadySelector` | Selector probed to detect an interactive web app |
| `startPages` | Ordered start page entries rendered in the tray Start Page submenu |
| `defaultStartPage` | Start page id used when nothing is persisted |

`defineService()` infers the page id union from `startPages` alone and wraps `defaultStartPage` in `NoInfer`, so a typo there fails to compile instead of widening the union.

Accessors: `isMusicServiceId()`, `getService()`, `getServiceByHost()` and `allServices()`. `getService()` is total at runtime as well as in the type: `?? MUSIC_SERVICES[DEFAULT_SERVICE_ID]` catches an unknown id. Every call runs while the tray menu and the Settings state are built, the app's two settings surfaces.

### The two services

| | Apple Music | Apple Music Classical |
|---|---|---|
| `id` | `music` | `classical` |
| `host` | `music.apple.com` | `classical.music.apple.com` |
| Start pages | Home (`home`), New (`new`), Radio (`radio`), All Playlists (`library/all-playlists/`) | Home (empty path), Browse (`browse/catalog`), Playlists (`browse/playlists`), Search (`search`) |
| Default | `new` | `home` |

Classical has no library route. Both services accept `last`, which restores the page the user left.

### Navigation allowlist

`ALLOWED_NAVIGATION_HOSTS` is built from every service `host` plus its `authFrameHosts`, so adding a service widens the allowlist without a second edit. `isAllowedNavigationUrl()` takes a URL string, parses it, and compares `URL.hostname` exactly: a subdomain, a suffix, or a userinfo prefix of an allowed host is not an allowed host.

The `will-navigate` handler in `src/main.ts` calls `event.preventDefault()` when the predicate returns false. Main-process `loadURL()` calls do not raise `will-navigate`, so launch, service switching and `itms://` routing are unaffected. The same predicate gates hook injection at both injection sites.

The main-frame `did-start-navigation` handler also sends `controller:reset` to the isolated preload. The reset suppresses held controller input until release while the document changes.

### Persistence and URL building

Each service keeps its own start page, last page and language. `SERVICE_ACCESSORS` in `src/config.ts` maps each service to its typed accessors.

`buildAppleMusicURL()` in `src/storefront.ts` reads the active service's preferences through those accessors. It reads the stored path only when the start page is `'last'`. The Classical home entry has an empty path and keeps its bare `/gb` form without a trailing slash.

`handleLastPageNavigation()` resolves the host of each navigation through `getServiceByHost()` and writes to `setClassicalLastPageUrl()` or `setLastPageUrl()` accordingly. It stores the path with its query string, so `/gb/search?term=jazz` resumes as the search it was, and drops the fragment, which is renderer state rather than a page address.

`applyLanguage()` applies the service's stored preference to launch URLs through `URL.searchParams`. A string replaces any stale `l` parameters in a saved last-page URL. A null or unset preference removes them. Other query parameters stay intact.

`buildItmsRouteURL()` always uses Apple Music's origin and language, even when Classical is active. Incoming catalogue links keep their explicit query parameters. `transformItmsUrl()` in `src/itms.ts` validates the host and removes the `app` parameter.

### Themes across services

Themes are service-agnostic. `resolveTheme()` does not branch on the active service, and `injectThemeCss()` runs on every page load. Settings exposes the same Style choices under both services. Both sites are separate builds of one Svelte design system and share an identical `:root` custom property block, so every token `src/themeTemplate.ts` overrides carries the same value on Classical.

### Switching

`switchService(id, targetUrl?)` in `src/serviceSwitch.ts` is the only switch sequence that ships. Both the tray Player submenu and `itms://` routing call it. In order:

1. `resetWedgeDetector()` clears `skipAttempts` and stops the timer. Stopping the timer suppresses a spurious skip-forward after the page re-initialises
2. `setMusicService(id)` persists the new service
3. `rebuildTrayMenu(tray)` runs when a tray exists
4. `notifyDocumentReplacing()` queues a clear of the tracked inserted-CSS key. The queue orders it after any in-flight insert and before the next document's injection, so the next injection does not call `removeInsertedCSS()` with a key from the old document
5. `loadURL(targetUrl ?? buildAppleMusicURL())`. The default resolves after step 2, so it reads the service just persisted

`routeToMusicService(url)` handles `itms://` links. When the active service is not `music` it calls `switchService('music', url)`, otherwise it navigates directly. Passing the link into `switchService()` rather than navigating after it keeps the switch to one navigation.

`main.ts` owns the window and the tray but cannot be imported, because it runs `app.whenReady()` at import. It supplies both through `initServiceSwitch({ getTray, loadURL })`.

---

## Authentication

Non-issue by design. Cider's auth breaks because it uses MusicKit.js with a developer token it controls and the OAuth user-token flow. Sidra loads `music.apple.com` - Apple handles authentication entirely. Identical to opening Chrome and navigating to `music.apple.com`.

The only implementation requirement: use a named persistent partition so cookies and localStorage survive between launches.

### Passkeys and "Sign in with iPhone"

Apple's sign-in page can offer passkey and "Sign in with iPhone" options inside auth iframes served from `auth.music.apple.com` and `idmsa.apple.com`. These flows rely on WebAuthn's cross-device hybrid transport (`caBLE`) and expect Chromium's `//chrome` product layer to render the QR-code modal. Electron only ships Chromium's `//content` layer, so the modal never appears and `navigator.credentials.get()` can hang behind a spinner. No command-line switch enables this missing UI; see [electron/electron#24573](https://github.com/electron/electron/issues/24573).

Sidra treats these options as unsupported desktop auth paths and hides them before users can enter the dead-end flow. Password sign-in remains Apple's own web flow.

Implementation:

- `assets/authStyleFix.css` hides known passkey, iPhone, and cross-device buttons with attribute selectors that tolerate Apple's class names.
- `setupAuthFrameInjection()` listens for `did-frame-finish-load`, filters subframes to `auth.music.apple.com` and `idmsa.apple.com`, then injects the CSS and fallback script with `webFrameMain.executeJavaScript()`.
- `assets/authFrameFix.js` checks feature-specific containers independently of button text, so localised controls remain covered. It preserves every container with an input.
- The script also scans button text and standalone captions, limits the caption fallback to two parents, and repeats these checks through a `MutationObserver`.
- Iframe console messages prefixed with `[sidra] auth-frame hide:` are forwarded to the `auth-frame` log scope.
- `assets/authStyleFix.css` must stay listed in `asarUnpack`; packaged builds read it from disk at runtime.

### Window close behaviour

`music.apple.com` registers a `beforeunload` event handler while audio is playing. In Electron, this silently blocks `BrowserWindow.close()` and `app.quit()` with no dialog or error - unlike Chrome, Electron does not prompt the user. Fix with:

```typescript
win.webContents.on('will-prevent-unload', (event) => event.preventDefault());
```

This is standard Chromium/Electron behaviour, not CastLabs-specific. The same issue was documented for Google Music in [electron/electron#8468](https://github.com/electron/electron/issues/8468).

---

## Theming

The default colour scheme is Apple Music's own (`'apple-music'`). `src/palettes.ts` defines `BUNDLED_THEMES`: Catppuccin, Dracula, Everforest, Gruvbox, Nord, Rosé Pine, Solarized, and Tokyo Night. `src/themeTemplate.ts` renders each 12-slot palette into a full override stylesheet.

### Persistence

Theme preference is stored in `electron-conf` as `theme` (`ThemeName`: `'apple-music'` | `BundledThemeName` | `'custom'`). `resolveTheme()` guards startup/runtime behaviour:

- The active music service is not consulted; the same theme resolves on Apple Music and Apple Music Classical
- Unknown stored values fall back to `'apple-music'`
- `'custom'` falls back to `'apple-music'` when `custom-theme.json` is missing, unreadable or invalid
- Bundled values pass through directly

The fallback preserves the stored `'custom'` preference. A valid file restores the custom theme unless the user selects another style.

### Custom palette

`userData/custom-theme.json` defines one **Custom Theme** choice in Settings. See the [complete example](custom-theme.json) and [setup instructions](../README.md#custom-theme).

- `dark` requires all 12 `SchemeColours` slots: `base`, `mantle`, `crust`, `surface0`, `surface1`, `surface2`, `overlay`, `text`, `subtext1`, `subtext0`, `accent`, `accentHover`.
- `light` is optional. When present, it requires the same complete set. When absent, both modes use `dark`.
- Every colour must match `#RRGGBB`, with either letter case. Malformed JSON, missing slots and invalid values reject the whole file.
- Extra keys are ignored. The parser copies only known slots into the palette.
- The fixed identity is `name: 'custom'`, `label: 'Custom Theme'`. File content cannot set either value.
- Low-contrast palettes are accepted without adjustment. Bundled palette contrast requirements do not apply to user colours.
- The palette changes colours across both services and Settings. It cannot change fonts or layout.

Legacy `custom.css` files are ignored and left untouched. Arbitrary CSS cannot convert automatically, so users must copy their colours into the JSON format.

### Implementation

`theme.ts` exposes `applyTheme(name: ThemeName)`. Both theme changes and page-load injections use the module-scope `themeCssOp` queue, so every `themeCssKey` mutation and every `removeInsertedCSS()` or `insertCSS()` call runs in order. `applyTheme()` removes the live sheet before inserting its replacement. `injectThemeCss()` does not remove a sheet, because a page load has replaced the document and invalidated the old key. CSS comes from `getThemeCss(name)`:

- `'apple-music'` → `null` (remove any injected override)
- bundled themes → lazily rendered via `buildThemeCss(...)` and cached in memory
- `'custom'` → the validated JSON palette rendered through `buildThemeCss(...)` and cached in memory, or `null` for an unusable file

Each queued operation captures `documentGeneration`. A main-frame `did-navigate` event advances the generation, while `did-navigate-in-page` does not. Work for a replaced document is dropped and its tracked key is cleared. Inserts and removals check the generation again after each `await`, so a navigation cannot leave an untracked sheet on the new document.

`custom-theme.json` lifecycle:

- Path: `path.join(app.getPath('userData'), 'custom-theme.json')`.
- `initThemeCSS()` creates the user data directory if absent, then installs `fs.watch(..., { persistent: false })`.
- The watcher accepts the filename or `null` (macOS behaviour), invalidates the cache immediately, then debounces updates by 150ms.
- A watcher that fails to start or closes after an error disables caching, so later reads cannot return stale data indefinitely.
- The callback applies the valid custom palette or the Apple Music fallback when the stored theme is `'custom'`.
- It refreshes theme choices even when another theme is active. File creation, deletion and repair update Settings.
- An open Settings window receives the same generated CSS and updates after file changes.
- Watcher setup and runtime errors log warnings without crashing the app.
- Timer cleanup and watcher close run on `app.on('will-quit')`.

---

## Discord Rich Presence

Uses `@xhayper/discord-rpc`. Discord Application Client ID: `1485248818688688318`. Sidra branding assets (`sidra_logo`) are uploaded to the Discord Developer Portal.

Reference implementation: [ytmdesktop Discord presence](https://github.com/ytmdesktop/ytmdesktop/blob/development/src/main/integrations/discord-presence/index.ts)

### Behaviour

- **Activity type**: `ActivityType.Listening`, which supplies the "Listening to" verb and nothing else
- **Status display type**: `StatusDisplayType.DETAILS` (2), which picks `details` as the field Discord renders after that verb in the member-list line. Discord defaults the field to 0 (Name), which renders the registered application name instead of the track title.
- **Details**: Track name (truncated to 128 chars, padded to 2 chars minimum - Discord rejects shorter strings)
- **State**: `by ArtistName` (truncated to 128 chars, padded to 2 chars minimum)
- **Artwork**: Apple Music CDN URLs work directly as `largeImageKey` if under 256 chars (typical range: 80-130 chars). Fall back to a Discord-hosted `sidra_logo` asset if over the limit.
- **Timestamps**: When playing, calculate `startTimestamp` and `endTimestamp` from current position at send time. Omit when paused.
- **Buttons**: Two buttons - "Sidra" (links to GitHub repo) and "Play on Apple Music" (links to track URL when available).
- **Debounce**: 1s debounce on updates to coalesce rapid events (track change + playback state landing together). `scheduleUpdate()` resets the debounce timer; `sendActivity()` reads the position fresh from the player when it fires.
- **Pause timeout**: Clear activity after 30s paused (ytmdesktop pattern) - courtesy to users who do not want to broadcast a paused state.
- **Retry**: Reconnect with exponential backoff (2s base, 60s cap) on Discord IPC disconnection.
- **Client recreation**: Every reconnect attempt discards the `Client` and builds a fresh one; the backoff itself is unchanged. `Client.connect()` registers a `connected` listener on every call and removes it only when `connected` fires, so both failure paths leave one attached, and a client kept for the life of the process trips the emitter's default limit of 10. Transport rejection also leaves `connectionPromise` set to a rejected promise, so every later `connect()` returns that same rejection without retrying, and one fast transport failure would kill presence for the rest of the session. `destroy()` removes no listeners and does not clear `connectionPromise`, so destroying alone is not enough. The old client's listeners come off before the destroy, because `destroy()` closes the transport and the transport `close` handler emits `disconnected` on the old client, which would otherwise re-enter the reconnect schedule and arm a second backoff chain.
- **Toggle**: `discord.enabled` in `electron-conf` (default: false). Tray menu toggle; when disabled, clears activity immediately.

### `playbackTimeDidChange` pitfall

`playbackTimeDidChange` fires every ~250ms (MusicKit polling). Integrations must NOT call `scheduleUpdate()` (or any debounced function) from this event - doing so resets the debounce timer on every tick, preventing the debounced callback from ever executing. The Discord integration therefore subscribes to no `playbackTimeDidChange` event at all: `sendActivity()` calls `playerRef.playbackSnapshot()` and reads the playing flag and the position from that snapshot.

### Event subscriptions

| Event | Action |
|---|---|
| `nowPlayingItemDidChange` | Cache metadata, or clear it for a null payload. Cancel the pause timer and call `scheduleUpdate()`. The debounced no-track path clears Discord activity. |
| `playbackStateDidChange` | Update `isPlaying`, manage pause timer, `scheduleUpdate()` |

---

## Last.fm Scrobbling

`src/integrations/lastfm` talks to the [Last.fm API 2.0](https://www.last.fm/api) through `net.fetch`. No library. Every request is signed with an MD5 `api_sig` over the sorted parameters plus the shared secret.

### Credentials

Two levels, and they are easy to confuse:

| Credential | Scope | Where it lives |
|---|---|---|
| API key + shared secret | The Sidra application, shared by every user | `SIDRA_LASTFM_API_KEY` / `SIDRA_LASTFM_API_SECRET` env vars, else `assets/lastfm-credentials.json` (gitignored, written at build time, `asarUnpack`ed) |
| Session key | One Last.fm account | `lastfm.sessionKey` in `electron-conf` |

For official Last.fm, `isConfigured()` is false when the app-level pair is missing. A valid custom endpoint needs no application credentials.

### Custom endpoint

`lastfm.apiUrl` selects one full Last.fm-compatible endpoint URL at module load. An absent or `null` value selects official Last.fm. Other values must parse as HTTP or HTTPS URLs without credentials, query parameters or fragments. Invalid values disable requests without fallback. Changes need a restart.

Custom mode supports multi-scrobbler's direct `track.updateNowPlaying` and `track.scrobble` ingestion. It bypasses desktop authentication, which multi-scrobbler does not support. The API key, session key and signing secret are all the dummy value `sidra`. Real Last.fm credentials are not loaded in this mode. Requests ask for `application/json` through the `Accept` header because multi-scrobbler does not read `format` from the form body. Custom requests reject redirects. Custom errors retain the API error class for queue decisions but exclude server text and transport details from logs.

The existing `lastfm.enabled` preference gates playback requests in both modes. Settings and the tray label custom mode separately and omit the account and authentication controls. A saved official session remains intact. Custom error 9 does not revoke that session. The endpoint URL is not exposed to the Settings renderer.

`lastfm.pendingDestination` identifies the queue destination: `lastfm` for official service, or the SHA-256 digest of the resolved custom URL. An absent marker means that the queue came from official Last.fm. Initialisation clears pending plays when the marker differs, including an invalid destination, before any playback request. The immutable target and session-generation guards prevent late requests from moving plays between destinations. Playback verification, radio boundaries, queue limits and playback-triggered drains remain shared.

### Authentication

The desktop token flow, because Last.fm offers no callback for a desktop app:

1. `auth.getToken` returns a token.
2. Sidra opens `https://www.last.fm/api/auth/` with the API key and token, assembled through `URL.searchParams` so both values are percent-encoded.
3. `auth.getSession` is polled every 4s until the user approves, or 120s elapses.
4. On success the session key and username are persisted, and a notification confirms it when notifications are enabled.

`authGeneration` invalidates in-flight promises, so a late response cannot reconnect an account the user has since disconnected. `cancelAuth()` runs on `will-quit`.

### Scrobbling rules

- Now-playing (`track.updateNowPlaying`) is sent when a track starts or resumes.
- `scrobbleThresholdMs()` returns `null` for a track of 30 seconds or less; those never scrobble.
- Anything longer scrobbles at half its duration or 4 minutes, whichever comes first, measured against accumulated play time rather than wall time since the track began.
- `trackStartUnix` is captured at the first real play transition, so a track queued while paused carries an honest timestamp.
- Each track makes one live scrobble request. A final API refusal is dropped. A transport failure or temporary Last.fm error persists the play in `lastfm.pendingScrobbles` instead.
- The queue keeps the newest 50 plays and survives restarts. A successful now-playing or live scrobble request drains up to 50 queued plays as one indexed batch. No timer retries the queue.
- Disconnecting clears the queue, so a later account cannot receive another account's plays.

### Radio songs

The hook accepts `timedMetadataDidChange` only while the current queue item has `playParams.kind === 'radioStation'`. This covers live stations and archived radio episodes. The hook forwards a fresh payload with a trimmed title and artist, plus bounded album and catalogue fields. It never forwards artwork links, `blob`, the links array or the complete storefront ID record.

The main process confirms that the last validated queue item is a radio station before it accepts timed metadata. It rejects control characters, unknown fields, mismatched catalogue IDs and unexpected nested fields. A 1,500 ms trailing coalescer selects the last candidate in a burst before classifying the boundary against the last delivered identity. This prevents an `A → B → A` transition burst from producing a false boundary. Replays have no effect. The hook forwards every complete candidate because only the main process owns identity and catalogue enrichment.

The first timed song is partial because Sidra did not observe its start. An incomplete transition followed by the same identity is also partial. Sidra sends Now Playing for every valid radio song. A partial song can scrobble through the four-minute fallback, but only a song observed from a clean boundary can use the next-boundary shortcut. Radio scrobbles set `chosenByUser=0`, omit `streamId`, and retain that flag if a failed request enters `lastfm.pendingScrobbles`.

Timed metadata has no song duration. Sidra adds only accepted positive position deltas to the current song. It scrobbles after 240,000 ms of active playback, or at the next clean boundary after more than 30,000 ms when it observed the song start. Pause and stalled wall time do not count. The station or episode playhead detects continuity, but its absolute value never supplies the threshold.

A clean boundary remains pending until the next advancing position report confirms continuous playback. A seek or discontinuous position discards the pending outgoing scrobble, resets the current song's fallback accounting and marks the next timed song as partial. This also covers metadata that arrives before the `Seeking` state. Enabling Last.fm during a radio song removes its boundary eligibility and starts accounting at opt-in. Document replacement and `will-quit` clear all radio timing and pending-boundary state.

### Error handling

`apiCall()` reads the response body and checks the API error code before the HTTP status, because Last.fm returns several of its own codes with a non-2xx status. Error 9 (invalid session key) means the user revoked Sidra at Last.fm: the session is cleared, the tray returns to **Connect to Last.fm…**, and a notification says so even when notifications are switched off.

### Playback verification

A committed full-document navigation resets the shared `Player`, which cancels the scrobble timer and clears the current track through the two reset events. `doScrobble()` still re-reads `player.playbackSnapshot()` at submission time as a defence against missing or malformed renderer events. For normal tracks, it refuses unless playback is live and the playhead has reached the threshold. The comparison is absolute, never a delta against a position sampled when the timer was armed, and `positionReported` prevents a new track from using the previous track's cached playhead. Radio songs use the track-relative rules above.

### Event subscriptions

| Event | Action |
|---|---|
| `nowPlayingItemDidChange` | Reset track state, send now-playing and arm the timer if already playing |
| `timedMetadataDidChange` | Adopt a radio song and hold a clean boundary until playback confirms continuity |
| `playbackStateDidChange` | Arm the timer on a play transition; bank the play time and clear the timer on a pause |
| `playbackTimeDidChange` | Confirm radio continuity and position growth without using the absolute playhead as elapsed song time |

---

## Track Change Notifications

Track notifications show the current track with localised **Play/Pause**, **Previous** and **Next** controls.
A body click shows and focuses the main window, subject to action support on Linux.

| Platform | Delivery | Action requirements |
|---|---|---|
| Linux | `src/linuxNotifications.ts`, through `org.freedesktop.Notifications` | The daemon must report the `actions` capability. Otherwise, Sidra sends a plain notification |
| Windows | Electron `Notification` | Native notification actions |
| macOS | Electron `Notification` | A signed app and alert-style notifications |

The macOS package sets `NSUserNotificationAlertStyle` to `alert` through `build.mac.extendInfo` in `package.json`. Current unsigned releases do not meet the signing requirement.
All controls use the typed `sendCommand()` bridge. Last.fm and update notifications keep the Electron delivery path and do not gain track controls.

The playback button uses the shared playback snapshot. Playing shows Pause, while paused and terminal states show Play.
Transient states retain the previous label. The action sends explicit Play or Pause, and does nothing if playback already matches the requested state.
State changes refresh only the current announcement. They do not reopen a notification after the platform reports its dismissal or closure.

Timed radio metadata announces each changed title, artist or album with station artwork. Repeated display fields do not create another announcement.
Queue-item changes reset that radio display state. Slow artwork and stale actions cannot apply to a newer announcement.

### Replacement and history

| Platform | Playback notification lifecycle |
|---|---|
| Linux | Reuse the daemon's notification ID for replacement. Send `transient=true` to request no history retention. Daemon policy controls the result |
| macOS | Give each native notification a unique ID in the `playback` group. Close previous objects and clear the group at startup and quit |
| Windows | Give each native notification a unique ID in the `playback` group. Close previous objects on replacement and quit. Startup-history cleanup is unsupported |

Native notifications use a new ID on each delivery, not a shared replacement ID. Pending objects retain their delegates until `show` or `failed` arrives.
A late `show` for an obsolete announcement closes that object immediately. Closed Windows banners retain their objects for actions and explicit cleanup.
Playback refresh stops after a native close event, even when Windows retains the announcement in Action Center.

**Do not gate on `Notification.isSupported()`** - in CastLabs Electron this returns `false` even when the platform fully supports notifications. Rely on the `failed` event to surface OS-level rejection instead.

On Windows, `app.setAppUserModelId()` must be called before `app.whenReady()` or notifications will not appear (see [Windows: Chromium's GSMTC Bridge](#windows-chromiums-gsmtc-bridge)).

### The notification daemon gate

On Linux, `Notification.show()` blocks the browser UI thread when nothing owns `org.freedesktop.Notifications`. Electron calls `notify_notification_show()` inline, and libnotify builds its `GDBusProxy` without `DO_NOT_AUTO_START`, so GLib runs `StartServiceByName` in a nested main loop and each attempt waits the 25 second D-Bus activation timeout. Electron queries server capabilities three times before the show, so a single notification freezes the window for about 100 seconds.

`createNotification()` in `src/notify.ts` is the only place that constructs an Electron `Notification`. It returns `null` when the gate is closed, and callers skip the notification. The Last.fm `force` flag bypasses the notification preference but not this gate. Linux track notifications use the same gate before direct D-Bus delivery.

`src/notificationDaemon.ts` drives the gate on Linux. It holds its own session bus, subscribes to `NameOwnerChanged` for the notification name, then asks `NameHasOwner`: one round trip that never triggers activation. A daemon started mid-session re-enables notifications with no restart. The gate starts closed on Linux and opens on the first probe reply; off Linux it is open from the start and no bus is opened. `main.ts` calls `initNotificationProbe()` in `app.whenReady()`, before the window exists.

The `failed` listener latches the gate closed on Linux only, as a second line behind the probe. macOS and Windows have no `NameOwnerChanged` recovery path, so a latch there would kill notifications for the rest of the session.

The Electron path still blocks if a daemon owns the name but hangs during `Notify`. Electron waits on `g_dbus_proxy_call_sync` with an infinite timeout.
Linux track notifications use asynchronous D-Bus calls instead. A failed `Notify` does not fall back to Electron, because that can send a duplicate notification.
The adapter validates action signals against the daemon sender, notification ID and action. Daemon replacement and quit clear the action state.
Delivery waits at most five seconds. A missing or failed `Notify` reply blocks further delivery to that daemon until its owner changes.
An uncertain reply does not prove that the daemon failed to display the announcement. Blocking avoids duplicate delivery without a known replacement ID.

The implementation lives in `src/integrations/notifications/index.ts`:

- **Gate check**: `notificationsAvailable()` is checked before the artwork download, so a daemon-less session does no repeated network and disk work per track
- **Artwork**: `downloadArtwork()` fetches and caches the image. Linux sends its file URL in `image-path` and keeps Sidra's logo as the application icon. Native notifications use `icon`
- **Debounce**: 1500 ms for queue-item changes and changed radio display metadata
- **Artwork race timeout**: 500 ms. A slower download leaves the announcement without artwork
- **Body format**: `artistName - albumName` (fields joined with ` - ` via `filter(Boolean).join(' - ')`)
- **Controls**: Play/Pause, Previous and Next use existing translated labels. A body click shows and focuses the main window
- **Silent**: Native notifications use `silent: true`. Linux sends the `suppress-sound` hint

On NixOS, keep `libnotify` in the dev shell's `LD_LIBRARY_PATH` for the Electron notification path. Direct D-Bus track notifications do not use it.

Notifications are toggleable via an `electron-conf` boolean setting (default: on).

---

## Settings Window

Sidra has two settings surfaces: the tray menu and a Settings window. `src/settingsWindow.ts` owns the window. `src/settings.ts` owns the state and the validated `SettingsAction` union that Settings and the tray controls share.

The window is a local `BrowserWindow` that loads `assets/settings.html` over `file:` with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` and its own preload, `src/settingsPreload.ts`. It opens from the gear button beside Back, Forward and Reload, and from Ctrl+, (Cmd+, on macOS), captured by a `before-input-event` listener on the main window. `will-navigate`, `will-frame-navigate` and `will-redirect` are all prevented, and `setWindowOpenHandler` denies every new window.

### Private IPC

Three channels are private to the Settings preload and appear on no other allowlist: `settings:get` and `settings:apply` (invoked from the renderer) and `settings:state` (pushed from main). The preload exposes them as `window.sidraSettings` with `getState()`, `apply(action)` and `onState(listener)`, checked against the `SettingsBridge` interface with `satisfies`.

### Sender checks

`validateSender()` guards both invoke handlers. It rejects a request unless the sender is the live Settings `webContents`, the sending frame is its main frame, and both the frame URL and `getURL()` equal the exact URL the window was created with. `handleSettingsNavigation()` opens the window only for a main-frame request from the main window's `webContents` whose document URL passes `isAllowedNavigationUrl()`.

### State and actions

`getSettingsState()` resolves the stored configuration, the available options and the translated labels into one `SettingsState`. `applySettingsAction()` validates each incoming action against that state, so an option that is not offered is rejected, then applies it, refreshes the tray and pushes the new state to subscribers. The tray and an open Settings window therefore stay in step. The window receives the active theme CSS through `insertCSS` and refreshes it on every state change.

---

## Tray

`src/tray.ts` manages the system tray icon and context menu. The menu is built from localised strings (`assets/locales/tray.json`) and rebuilds itself on state changes.

### Now Playing

When a track is active, the top of the context menu shows metadata and playback controls. This section is absent when nothing is playing or after 30 seconds of pause (mirrors the Discord integration timeout).

**Metadata items** (disabled, display-only):

| Item | Format | Notes |
|------|--------|-------|
| Track name | Label text | Album artwork icon via `getMenuIcon()` (18x18px `nativeImage`); degrades gracefully if artwork file is unavailable |
| Artist name | Label text | Icon via `getMenuIcon()` |
| Album name | Label text | Icon via `getMenuIcon()` |

All metadata labels are truncated at 32 characters via `truncateMenuLabel()`: splits on the first `(` or `[` character, falls back to hard truncation with ellipsis (`…`).

**Playback controls:**

| Item | Label | Action |
|------|-------|--------|
| Previous | `Previous` | `player:previous` |
| Play/Pause | `Play` (paused) / `Pause` (playing) | `player:playPause` |
| Next | `Next` | `player:next` |

All playback control items use icon images via `getMenuIcon(action)` on all platforms.

**Volume submenu:**

Parent label shows current volume, e.g. `Volume: 23%`, with icon via `getMenuIcon()`. Five radio items: Mute, 25%, 50%, 75%, 100%. The checked item reflects the current volume level. Each item sends `player:setVolume` with the corresponding float (0, 0.25, 0.5, 0.75, 1.0).

### Menu rebuild triggers

The context menu rebuilds on track change, playback state change, and volume change. Each rebuild calls `rebuildTrayMenu()`, which reconstructs the full menu template from current state.

### Tray icon

| Platform | Icon | Notes |
|----------|------|-------|
| macOS | `sidraTemplate.png` | Template image; OS handles dark/light automatically |
| Windows | `sidra-tray.png` | Static icon |
| Linux (GNOME) | `sidra-tray-outline.png` | Fixed white icon with a charcoal outline for light and dark panels, independent of the app theme |
| Linux (other desktops) | `sidra-tray-dark.png` or `sidra-tray-light.png` | Switches on `nativeTheme.shouldUseDarkColors` and updates when the theme changes |

GNOME detection matches a complete `GNOME` token in the colon-separated `XDG_CURRENT_DESKTOP` value, regardless of case. For example, `ubuntu:GNOME` matches. Missing or unrecognised values retain the theme-selected Linux icons.

### Tooltip

When a track is active, the tooltip shows `TrackName - ArtistName`. Falls back to the product name when nothing is playing.

### Tray menu icons

On macOS Tahoe (macOS 26) and later, tray menu items display SF Symbol icons. `getMenuIcon(action)` in `src/tray.ts` calls `nativeImage.createFromNamedImage(symbolName, [-1, 0, 1])` - the `[-1, 0, 1]` hsl shift marks the image as a template so macOS automatically adapts its colour to match the menu text in dark and light mode. SF Symbols render at their intrinsic size, which is too large for menu items; the result is resized to 18x18 px with a 2× HiDPI representation added.

On earlier macOS versions, and on Linux and Windows, `getMenuIcon()` loads themed 18px PNGs from `assets/icons/tray/menu/{dark,light}/`.

---

## macOS Dock

`src/integrations/macos-dock/index.ts` manages the macOS dock menu and progress bar. It is a no-op on non-darwin platforms.

### Dock menu

`app.dock.setMenu()` receives a `Menu` built from current player state on every rebuild trigger (track change, playback state change). When a track is active the menu shows:

1. `"TrackName - ArtistName"` (disabled, display-only)
2. Separator
3. Share item via `ShareMenu` (present only when `getShareUrl()` resolves a URL)
4. Separator
5. Play/Pause, Next, Previous controls

When nothing is playing the menu shows the localised "Not Playing" label (`NOT_PLAYING_TEXT` via `getTrayStrings().notPlaying`) as a disabled header, followed by the controls. The menu reverts to that idle form after 30 seconds of pause.

### Dock progress bar

`win.setProgressBar()` is updated on every `playbackTimeDidChange` event via `src/utils/progressBar.ts`. The bar is cleared on stop, idle states (None, Stopped, Ended, Completed), and pause timeout.

---

## Windows Taskbar

`src/integrations/windows-taskbar/index.ts` provides three Windows taskbar integrations. It is a no-op on non-win32 platforms.

### Thumbnail toolbar

`win.setThumbarButtons()` adds previous, play/pause, and next buttons to the thumbnail preview that appears when hovering the taskbar button. Tooltips come from `getTrayStrings()`, so they follow the system language. Icons are 18px PNGs loaded from `assets/icons/tray/menu/{dark,light}/` via `nativeImage.createFromPath()`. `loadIcon()` chooses the variant from `nativeTheme.shouldUseDarkColorsForSystemIntegratedUI`, not `shouldUseDarkColors`: the thumbar and the overlay badge are painted on the taskbar, which follows the Windows system colour mode, while `shouldUseDarkColors` reports the app colour mode, and a light app with a dark taskbar is the default on a fresh install. The icon set reloads on `nativeTheme.updated` to track theme changes. An unreadable PNG makes `loadIcon()` log a warning and return `null`, and a button with no icon is dropped from the set.

Registration is deferred until `win.once('show', ...)`. Windows silently drops `setThumbarButtons()` calls made before the window is visible; deferring avoids this failure mode.

### Overlay icon

`win.setOverlayIcon()` places a small badge on the taskbar button:

| State | Badge |
|-------|-------|
| Playing | play icon |
| Paused | pause icon |
| Stopped / None / Ended / Completed | cleared |
| Loading, Seeking, Waiting, Stalled (transient) | unchanged (previous value kept to prevent flicker) |

The badge description passed to `win.setOverlayIcon()` is the localised play or pause label from `getTrayStrings()`, which is what a screen reader announces.

### Taskbar progress bar

`win.setProgressBar()` is driven by `src/utils/progressBar.ts`, identical to the macOS dock integration. Cleared on stop or when track metadata is absent.

---

## Progress Bar

`src/utils/progressBar.ts` is a platform-agnostic utility used by both the macOS dock and Windows taskbar integrations.

```typescript
updateProgressBar(win: BrowserWindow, positionUs: number, durationMs: number | undefined): void
clearProgressBar(win: BrowserWindow): void
```

`positionUs` is in **microseconds** (the unit emitted by `playbackTimeDidChange`). `durationMs` is in **milliseconds** (the unit in `NowPlayingPayload.durationInMillis`). The function converts both to seconds before dividing.

Guard conditions: if `durationMs` is absent or `<= 0`, the bar is cleared (avoids divide-by-zero). Output is clamped to [0, 1] before passing to `win.setProgressBar()`.

---

## Share Sheet

On macOS, the tray menu and dock menu both include a Share item using Electron's `ShareMenu`. The URL is resolved via `getShareUrl(payload)` in `src/player.ts`, which falls back through:

```
payload.url → playParams.catalogId → playParams.globalId → undefined
```

When `getShareUrl()` returns `undefined`, the Share item is omitted from the menu. When present, clicking it calls `shareMenu.popup()` to display the native macOS Share sheet with the Apple Music URL.

`SHARE_TEXT` is a localised string added to `assets/locales/tray.json` across all 32 supported languages.

---

## Application Menu

`setupApplicationMenu()` in `src/main.ts` sets the application menu on startup:

| Context | Menu |
|---------|------|
| `SIDRA_DEVTOOLS=1` | View menu with "Toggle Developer Tools" |
| macOS (normal) | Single app-name menu: "About Sidra" + separator + "Quit Sidra" (Cmd+Q via `role: 'quit'`) |
| Linux / Windows | `Menu.setApplicationMenu(null)` - no menu bar |

The About item uses `getMenuIcon('about')`, which resolves to the `info.circle` SF Symbol on macOS Tahoe or later (undefined on earlier versions, in which case the icon property is omitted entirely).

The top-level `productName: "Sidra"` in `package.json` is the single source for the product display name. electron-builder inherits this field without a `build.productName` override. Runtime labels use `app.getName()` directly or through `getProductInfo().productName`. Technical identifiers, URLs and storage names remain unchanged.

`showAboutWindow()` is exported from `src/aboutWindow.ts` and imported by `src/main.ts` for use in the app menu. Both the About window and the splash window set `fullscreenable: false` and `fullscreen: false` to prevent them entering full-screen mode.

---

## Auto-update

`src/autoUpdate.ts` provides automatic update delivery for AppImage (Linux) and NSIS (Windows) builds via `electron-updater`. All other packaging formats (deb, rpm, Arch, Flatpak, Snap, Nix, macOS DMG or zip, Windows portable zip), and AppImage or NSIS with auto-update turned off, receive a tray notification instead. `updatePageUrl()` in `src/update.ts` picks its link from the install type: Snap Store, the `wimpys.world` Flatpak, APT, RPM, Arch, Homebrew, Scoop, or Nix page, or the GitHub release page for unpackaged runs and AppImage or NSIS with auto-update turned off.

### Platform detection

`isAutoUpdateSupported()` determines at runtime whether the updater should initialise:

| Condition | Result |
|---|---|
| `process.env.APPIMAGE` is set | AppImage - enable updater |
| `process.platform === 'win32' && app.isPackaged` | NSIS - enable updater |
| `SIDRA_DISABLE_AUTO_UPDATE=1` env var set | Force-disable regardless of packaging |
| All other cases | Notification-only mode |

`app-update.yml` is present in all packaged builds including deb/rpm/Nix. Runtime detection in `isAutoUpdateSupported()` prevents updater initialisation even when the file is present; log noise is not a concern in practice.

### Lazy require constraint

`electron-updater` must be `require()`d inside `initAutoUpdate()` only - never at module top level. On unsupported platforms the module must never load. Verify correct behaviour by checking log output: `autoUpdate` scope messages must not appear on deb, rpm, or Nix builds.

### CastLabs ECS compatibility

`electron-updater` implements its own download/install pipeline and does not use Electron's built-in `autoUpdater`. All APIs it uses are unmodified in CastLabs ECS. The known `app.relaunch()` bug (CastLabs issue #164) does not affect `AppImageUpdater` - it spawns the new binary via `child_process.spawn()` directly.

### Manifest filenames

electron-updater manifest filenames are hardcoded and cannot be changed:

- `latest.yml` - Windows (NSIS) update manifest
- `latest-linux.yml` - Linux (AppImage) update manifest

### Configuration

- Windows builds are unsigned. `configureAutoUpdate()` detects `NsisUpdater` and replaces `verifyUpdateCodeSignature` with a verifier that resolves to `null`. Assigning `false` would not work because the electron-updater setter ignores falsy values. Remove this override when Windows builds are signed.
- AppImage `artifactName` must omit the version component - use `${productName}-${os}-${arch}.${ext}`. Including the version causes filename changes that break desktop shortcuts after update.
- Future package managers (Scoop, Chocolatey) must set `SIDRA_DISABLE_AUTO_UPDATE=1` in their install manifests to suppress the updater.

---

## Feature Inventory

### v0.1 - Linux MLP

| Feature | Implementation | Notes |
|---|---|---|
| Apple Music web app (DRM) | CastLabs Electron + `music.apple.com` | Widevine CDM auto-installs |
| Auth | Apple's own web flow | Persistent partition; no developer tokens |
| MPRIS (Linux) | `dbus-next` D-Bus service | `org.mpris.MediaPlayer2.sidra` |
| MPRIS primitives | play/pause/next/prev/seek/stop/OpenUri | Typed IPC with capability updates, bounded seeking and ordered Stop |
| MPRIS metadata | title/artist/album/artwork/duration/trackId | Queue-item metadata, effective duration and timed radio songs |
| MPRIS volume | Two-way with pending-echo queue | musicKitHook.js + main MPRIS plugin |
| MPRIS repeat/shuffle | Two-way | `repeatModeDidChange` + `shuffleModeDidChange` |
| Discord Rich Presence | `@xhayper/discord-rpc` | With debounce + pause timeout + retry |
| Track change notifications | D-Bus on Linux, Electron `Notification` elsewhere | Tracks and radio songs, artwork, replacement, and Play/Pause/Previous/Next controls where supported |
| Regional storefront detection | `app.getLocaleCountryCode()` → `/gb/new`, `/ch/new` etc. | Fallback chain: persisted → detected → `us` |
| Storefront preference persistence | `electron-conf` + `did-navigate` listener | Survives restarts; language parameter preserved |
| User-agent spoofing | `webRequest.onBeforeSendHeaders` | Standard Chrome UA |
| Wayland support | `--enable-features=UseOzonePlatform` | Auto-detected via platform check |
| App identity | `productName` in `package.json` | Consistent across all platform controls |

### v0.2 - macOS + Windows Builds

| Feature | Implementation | Notes |
|---|---|---|
| macOS Now Playing | Chromium mediaSession → MPNowPlayingInfoCenter | Bundle name "Sidra" from productName |
| Windows GSMTC | Chromium mediaSession → GSMTC | `app.setAppUserModelId('com.wimpysworld.sidra')` |
| Explicit `navigator.mediaSession` updates | musicKitHook.js | Supplement Apple's own updates |
| System tray | Electron `Tray` | Prev/play-pause/next + show/hide |
| macOS `.app` build | electron-builder | DMG |
| Windows build | electron-builder | NSIS installer |
| macOS dock menu | `app.dock.setMenu()` | Now Playing info + playback controls |
| macOS dock progress bar | `win.setProgressBar()` via `progressBar.ts` | Updated on `playbackTimeDidChange` |
| macOS share sheet | `ShareMenu` with Apple Music URL | In tray and dock menus; URL from `getShareUrl()` |
| macOS app menu | `Menu.setApplicationMenu()` | About + Quit; `info.circle` SF Symbol on Tahoe+ |
| macOS tray menu SF Symbol icons | `nativeImage.createFromNamedImage()` | Template images; macOS Tahoe+ only |
| Windows thumbnail toolbar | `win.setThumbarButtons()` | Previous, play/pause, next; deferred to `win.once('show')` |
| Windows overlay icon | `win.setOverlayIcon()` | Play/pause badge; skipped during transient states |
| Windows taskbar progress bar | `win.setProgressBar()` via `progressBar.ts` | Same utility as macOS dock |
| Splash screen | `assets/splash.html` | Localised loading text via `loading.json` |
| Content readiness polling | `CONTENT_READY_SELECTOR` in `src/contentReady.ts`: `[data-testid="app-container"] amp-playback-controls-play[hydrated]` | Waits for the UI to hydrate before removing splash; both services share the selector |
| About window | Frameless `BrowserWindow` + `assets/about.html` | Localised labels via `about.json` |
| Navigation bar | `assets/navigationBar.js` injected post-load | Back/forward/reload buttons in sidebar; localised aria-labels substituted for `__SIDRA_NAV_LABELS__` at read time |
| Auth iframe filtering | `authStyleFix.css` + `webFrameMain.executeJavaScript()` | Hides unsupported passkey and "Sign in with iPhone" desktop flows |
| Zoom factor preference | `zoomFactor` in `electron-conf` | 1.0x to 2.0x via tray submenu |
| Wedge detector | `src/wedgeDetector.ts` | Auto-skip on playback stall. Each attempt logs at `warn` with `source=wedge channel=player:next reason=playback-stalled attempt=<current>/3 result=sent|dropped` |
| Artwork cache | `src/artwork.ts` | UUID-based filenames, 7-day expiry, atomic writes |
| Pause timer utility | `src/pauseTimer.ts` | `createPauseTimer()` shared by tray, dock, Discord |
| Update checking (non-auto-update) | `src/update.ts` | GitHub API check for deb/rpm/Nix/DMG platforms |
| Service worker cache clearing | `clearData()` on the `persist:sidra` partition in `initSession()` | Clears service workers and cache for the service origins on startup |
| Last.fm scrobbling | `src/integrations/lastfm` + Last.fm API 2.0 | Opt-in; browser auth from the tray, per-user session key in `electron-conf` |
| Controller navigation | Gamepad API in `preload.ts` + `controllerIPC.ts` | Standard mapping; D-pad, Select, and guarded Back in both services |

#### Tray Menu Implementation Notes

- Use `type: 'radio'` within submenus for all toggle items (e.g. notifications on/off, theme selection, start page). On all platforms this renders a native radio indicator for the active selection.

### v0.3 - Nice to Have

| Feature | Notes |
|---|---|
| AirPlay casting | `airtunes2` node module (Cider v1 has this) |

### Explicitly Out of Scope

- Custom UI, component overrides, or plugin-based theme engines
- Audio effects or EQ
- Plugin/extension system
- Lossless upgrade (the web player already streams lossless on macOS and Windows, and offers none on Linux; see the [Audio quality](https://github.com/wimpysworld/sidra/wiki/Home#audio-quality) wiki section)

---

## Risk Assessment

| Risk | Severity | Likelihood | Mitigation |
|---|---|---|---|
| Apple blocks Electron user agent | High | Low | Spoof Chrome UA on all requests |
| Apple changes MusicKit.js API | Medium | Low | MusicKit.js is a public developer API with versioning |
| Apple renames the `chrome-volume` class | Low | Medium | Scroll-to-change-volume stops responding; every other volume path is unaffected. The token is the only DOM detail the hook depends on, and no Svelte scope hash is matched, so an Apple rebuild alone does not break it |
| CastLabs Electron lags Electron releases | Low | Medium | Only affects security patching cadence; v43.0.0+wvcus, tracking close to mainline |
| Live radio stations crash | Medium | Confirmed | Known issue in apple-music-wrapper; investigate `did-crash` handler |
| CSP blocks script injection | Low | Very low | `executeJavaScript()` bypasses page CSP in Electron |
| Apple legal action | Medium | Very low | Multiple similar apps exist and have for years; requires Apple Music subscription |
