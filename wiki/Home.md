This wiki covers configuration, controls, [Custom Themes](Custom-Themes), [Scrobbling](Scrobbling), and [Development](Development) for Sidra.

## Configuration and user data

Sidra stores configuration (`config.json`) and custom themes (`custom-theme.json`) in its user data directory:

| Platform | Directory |
|---|---|
| Linux | `~/.config/Sidra/` |
| macOS | `~/Library/Application Support/Sidra/` |
| Windows | `%APPDATA%\Sidra\` |

On Linux, a set `XDG_CONFIG_HOME` replaces `~/.config`.

Flatpak keeps settings, authentication, and downloaded Widevine components in app-private storage under `~/.var/app/world.wimpys.sidra/`.

## Controls and navigation

Open **Settings** with the gear button beside Back, Forward, and Reload. With the player focused, press <kbd>Ctrl</kbd>+<kbd>,</kbd> on Linux or Windows, or <kbd>Cmd</kbd>+<kbd>,</kbd> on macOS.

Point at the player bar volume control and scroll to change the volume by 5% per notch.

### Controller navigation

Sidra supports controllers that expose the browser's standard Gamepad mapping. The controls work in Apple Music and Apple Music Classical:

| Controller input | Action |
|---|---|
| D-pad | Move up, down, left, or right |
| A button | Select the focused item |
| B button | Go back when navigation history permits |

Hold a D-pad direction to repeat it. The A and B buttons act once per press. Controller input does not control media playback or settings.

## Audio quality

On macOS and Windows, Sidra's CastLabs EVS production VMP signature lets Apple's web player stream lossless audio. On Linux, Apple's web player does not offer lossless, so Sidra plays the lossy stream that Apple sends. Sidra cannot change this, because it plays through Apple's official web player and adds no decoding of its own.

Sidra does not show the codec, bit depth or sample rate of the current stream, because MusicKit.js does not expose them. Clients that offer lossless on Linux decrypt Apple's streams with Apple's Android FairPlay libraries outside Apple's apps, and that is outside Sidra's scope.
