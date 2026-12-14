<!-- tailor:social-header:start -->
<p align="center">
  <a href="https://sidra.wimpys.world"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/hero-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/hero-light.svg" alt="Sidra"></picture></a>
</p>
<!-- tailor:social-header:end -->

<!-- tailor:social-links:start -->
<p align="center">
  <a href="https://bsky.app/profile/wimpys.world"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/link-bluesky-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/link-bluesky-light.svg" alt="Bluesky"></picture></a>
  <a href="https://wimpysworld.social/@martin"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/link-mastodon-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/link-mastodon-light.svg" alt="Mastodon"></picture></a>
  <a href="https://linkedin.com/in/martinwimpress"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/link-linkedin-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/link-linkedin-light.svg" alt="LinkedIn"></picture></a>
</p>
<!-- tailor:social-links:end -->

<!-- tailor:social-community:start -->
<p align="center">
  <a href="https://discord.com/invite/vUsydfP"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/community-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/community-light.svg" alt="Discord community"></picture></a>
</p>
<!-- tailor:social-community:end -->

Sidra is Apple Music as a proper desktop citizen on Linux, macOS, and Windows - wired into each platform's native media subsystem, not bolted on top.

Most Apple Music desktop clients break the audio, mangle the playback controls, or bury you under a custom UI that Apple never signed off on - the problem is worst on Linux.
Sidra takes the opposite approach: wrap `music.apple.com` directly, stay out of the way, and let the audio through untouched. Apple owns the interface and keeps it current; Sidra inherits every improvement automatically.

<p align="center">
  <a href="assets/sidra-screenshot.png"><img src="assets/sidra-screenshot.png" alt="Sidra playing Cambodian Space Project in the Catppuccin theme, with Settings open" width="100%"></a>
</p>

## Features

- 🎧 **Untouched audio** - Sidra adds no `AudioContext`, DSP, or resampling of its own (Chromium and the OS can still resample); lossless on macOS and Windows via [CastLabs EVS production VMP signing](https://castlabs.com/security/widevine-certification/), but [not on Linux](https://github.com/wimpysworld/sidra/wiki/Home#audio-quality)
- 🎨 **Eight bundled themes** - Catppuccin, Dracula, Everforest, Gruvbox, Nord, Rosé Pine, Solarized, and Tokyo Night - plus a live-reloading [custom colour theme](https://github.com/wimpysworld/sidra/wiki/Custom-Themes)
- 📊 **[Last.fm scrobbling](https://github.com/wimpysworld/sidra/wiki/Scrobbling)** - opt-in, with browser approval or a custom scrobble endpoint
- 🎮 **Discord Rich Presence** - show what you are listening to, including Vesktop Flatpak on Linux
- 🔔 **Desktop notifications** - tracks and radio songs with Play/Pause, Previous and Next controls where the platform supports notification actions
- 🌍 **32 languages** - localised storefront and interface
- 🧭 **Back, Forward, and Reload** - injected into both Apple Music and Apple Music Classical
- 🎮 **[Controller navigation](https://github.com/wimpysworld/sidra/wiki/Home#controller-navigation)** - use a standard controller to move through and select items in both services
- ⚡ **Fast playlist start** - large library playlists start in one to three seconds once a playlist has been opened, and in four to five seconds the first time, instead of 17 or more; the track list is saved on your machine and deleted when you sign out
- 🖱️ **Scroll to change volume** - point at the player bar volume control and scroll; 5% a notch
- 🎼 **Apple Music Classical** - switch at runtime through **Player** in Settings or the tray:
  - Start pages are Home, Browse, Playlists, Search, or your last page; Apple Music's are Home, New, Radio, All Playlists, or your last page
- 🐧 **Linux**:
  - Widevine DRM via CastLabs Electron
  - Wayland and X11 support
  - Bi-directional MPRIS (`org.mpris.MediaPlayer2.sidra`) over D-Bus, with seeking, queue-preserving Stop, media URL playback and radio song metadata
- 🍏 **macOS**:
  - Full Widevine DRM with EVS production VMP signing
  - Now Playing widget, Dock menu with playback controls, and Dock progress bar
  - App menu (Cmd+Q, About) and native share sheet for the current track
- 🪟 **Windows**:
  - Full Widevine DRM with EVS production VMP signing
  - GSMTC media flyout, taskbar thumbnail toolbar (play/pause, next, previous)
  - Taskbar overlay icon and progress bar showing playback state and position
- 🎚️ **Application Indicator**:
  - Now Playing: track, artist, album, artwork
  - Playback controls, volume, and mute
  - Start page and last session restore, style switcher, zoom control
  - Close to tray, opt-in: closing the window keeps Sidra running, with Hide and Show entries
  - Share current track (macOS), auto-update status
- 🔄 **Auto-update** via GitHub Releases:
  - AppImage and NSIS: silent OTA download with restart prompt; disable with `SIDRA_DISABLE_AUTO_UPDATE=1`
  - deb, rpm, Arch, Flatpak, Snap, Nix, macOS, Windows portable zip: update notification linking to the APT, RPM, Arch, Flatpak, Snap Store, Nix, Homebrew or Scoop page
  - Unpackaged runs, and AppImage or NSIS with auto-update turned off: update notification linking to the GitHub release page

Open **Settings** with the gear button beside Back, Forward and Reload.
With the player focused, press <kbd>Ctrl</kbd>+<kbd>,</kbd> on Linux or Windows, or <kbd>Cmd</kbd>+<kbd>,</kbd> on macOS.
The resizable window contains player, start page, style, zoom, close-to-tray, notification, Discord and Last.fm preferences.
Changes save immediately. The existing tray preferences remain available. [View Settings screenshot](assets/source/sidra-settings.png).

Track notifications show artwork and let you select **Play/Pause**, **Previous** or **Next** without opening Sidra. Click the notification body to show the player.
The playback button follows the current state. State changes do not reopen a dismissed notification.
New tracks and radio songs replace the previous playback announcement. On Linux, Sidra requests transient notifications, so history retention depends on the notification service.
On Linux, the controls and body click require a notification service that supports actions. On macOS, the controls require a signed app and alert-style notifications.
The current unsigned macOS releases do not meet that requirement.

### As seen in

<table align="center">
  <tr>
    <td align="center">
      <a href="https://linuxmatters.sh/79/"><img src="https://github.com/wimpysworld/nix-config/raw/main/assets/linuxmatters.png" alt="Linux Matters" height="64"></a><br>
      <a href="https://linuxmatters.sh/79/">Episode 79: Pouring out the Sidra</a>
    </td>
    <td align="center">
      <a href="https://www.linux-magazin.de/news/sidra-1-0-bringt-apple-music-auf-den-linux-desktop/"><img src="assets/source/linux-magazin-online.png" alt="Linux Magazin Online" height="64"></a><br>
      <a href="https://www.linux-magazin.de/news/sidra-1-0-bringt-apple-music-auf-den-linux-desktop/">Sidra 1.0 on the Linux desktop</a> (German)
    </td>
  </tr>
</table>

I am a presenter on Linux Matters and discussed Sidra's origins in Episode 79. Linux Magazin Online covers Sidra 1.0 and includes an interview with me.

<!-- tailor:social-stats:start -->
<p align="center">
  <a href="https://github.com/wimpysworld/sidra/pulse"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/stats-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/stats-light.svg" alt="Sidra statistics"></picture></a>
</p>
<!-- tailor:social-stats:end -->

## Install

First-party signed package repositories are published for Linux, macOS, and Windows through [wimpys.world](https://wimpys.world/). Choose your platform below for setup instructions and automatic updates.

<!-- tailor:social-packages:start -->
<p align="center">
  <a href="https://apt.wimpys.world/#sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-apt-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-apt-light.svg" alt="Debian and Ubuntu"></picture></a>
  <a href="https://rpm.wimpys.world/#sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-rpm-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-rpm-light.svg" alt="Fedora and openSUSE"></picture></a>
  <a href="https://pkg.wimpys.world/#sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-pkg-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-pkg-light.svg" alt="Arch Linux"></picture></a>
  <a href="https://flatpak.wimpys.world/#sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-flatpak-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-flatpak-light.svg" alt="Flatpak"></picture></a>
  <br>
  <a href="https://brew.wimpys.world/#sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-brew-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-brew-light.svg" alt="macOS (Homebrew)"></picture></a>
  <a href="https://scoop.wimpys.world/#sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-scoop-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-scoop-light.svg" alt="Windows (Scoop)"></picture></a>
  <a href="https://nix.wimpys.world/#sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-nix-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/pkg-nix-light.svg" alt="Nix and NixOS"></picture></a>
</p>
<!-- tailor:social-packages:end -->

<details>
<summary><strong>Snap</strong> - install from the Snap Store with background refreshes</summary>

Install Sidra from the [Snap Store](https://snapcraft.io/sidra). `snapd` refreshes it in the background.

</details>

<details>
<summary><strong>AppImage</strong> - self-updating Linux binary for <code>x86_64</code> and <code>arm64</code></summary>

Download the latest AppImage for [x86_64](https://github.com/wimpysworld/sidra/releases/latest/download/Sidra-linux-x86_64.AppImage) or [arm64](https://github.com/wimpysworld/sidra/releases/latest/download/Sidra-linux-arm64.AppImage). Sidra downloads each release and prompts for a restart.

</details>

<details>
<summary><strong>Windows installer</strong> - self-updating NSIS installer</summary>

Download the Windows installer from the [latest release](https://github.com/wimpysworld/sidra/releases/latest). Sidra downloads each release and prompts for a restart.

</details>

<!-- tailor:social-sponsors:start -->
<p align="center">
  <a href="https://github.com/sponsors/flexiondotorg"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/sponsors-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/sponsors-light.svg" alt="Sidra sponsors"></picture></a>
</p>
<!-- tailor:social-sponsors:end -->

> [!IMPORTANT]
> Sidra's macOS and Windows releases are currently unsigned, requiring Gatekeeper and SmartScreen workarounds at install time. [Sponsoring the project](https://github.com/sponsors/flexiondotorg) 🩷 goes directly towards code-signing certificates to remove that friction for every user.

## Theming

Choose **Style** in Settings. Sidra ships with **Catppuccin**, **Dracula**, **Everforest**, **Gruvbox**, **Nord**, **Rosé Pine**, **Solarized**, and **Tokyo Night**, plus the default **Apple Music** styling.

These theme examples show different artist pages. Select an image to view the full-resolution screenshot.

| Everforest | Catppuccin |
|---|---|
| [![Sidra artist page with the Everforest theme](assets/source/sidra-screenshot-01.png)](assets/source/sidra-screenshot-01@2x.png) | [![Sidra artist page with the Catppuccin theme](assets/source/sidra-screenshot-02.png)](assets/source/sidra-screenshot-02@2x.png) |
| **Gruvbox** | **Dracula** |
| [![Sidra artist page with the Gruvbox theme](assets/source/sidra-screenshot-03.png)](assets/source/sidra-screenshot-03@2x.png) | [![Sidra artist page with the Dracula theme](assets/source/sidra-screenshot-04.png)](assets/source/sidra-screenshot-04@2x.png) |

Your chosen theme applies to Apple Music, Apple Music Classical and Settings.

### Custom theme

Place a [`custom-theme.json`](docs/custom-theme.json) file in Sidra's user data directory or enable Noctalia's [Sidra community template](https://github.com/noctalia-dev/community-templates/tree/main/sidra) to add a live-reloading **Custom Theme** choice under **Style** in Settings. See [Custom Themes in the wiki](https://github.com/wimpysworld/sidra/wiki/Custom-Themes) for file paths, colour keys, and setup instructions.

## Mini Player

Sidra ships no mini player and does not need one. Christian Lauinger ([@ChrisLauinger77](https://github.com/ChrisLauinger77)) asked for one in [#125](https://github.com/wimpysworld/sidra/issues/125), then built [**MPRIS MiniPlayer**](https://github.com/ChrisLauinger77/mpris-miniplayer): a small GTK4/libadwaita window that controls any MPRIS player on Linux.

It pairs beautifully with **Close to tray**. Hide the Sidra window, keep the mini player on top, and place it anywhere on your desktop. Thank you, Christian 🙏

## Why Sidra?

I used [Cider](https://cider.sh/) for years, but as time passed and the weight of new features grew the core experience degraded.

Cider hardcoded a 96kHz `AudioContext`, so every track Apple delivers at 44.1 or 48kHz gets resampled up, then back down to whatever the hardware expects. Twice, needlessly. All audio routes through a DSP chain regardless of your settings - the "Cider Adrenaline Processor" markets itself as making lossy audio sound lossless, but it is biquad EQ shaping and cannot recover discarded information. Common advice in the community is to simply turn it off.

Reliability followed the same arc. Authentication reported failure after succeeding. Tracks stopped for no reason. Volume reset mid-session. On Linux, MPRIS volume never worked right because Cider's audio engine sat between the system volume curve and the actual output. These were not new bugs; they were architectural, and the architecture was load-bearing.

I wanted something that just worked. So, I made Sidra.

**Linux came first.** Every existing Apple Music client either lacks MPRIS, implements it badly, or wrecks the audio in the process. Media keys should work. Desktop notifications should fire. Volume should track. None of that is exotic, and none of it should require a custom audio engine.

**macOS followed, for two reasons.** Devices enrolled in MDM can block personal Apple ID authentication - the native app simply refuses to sign in. Sidra authenticates at the application layer, a glorified browser session, so MDM policy never sees it. Then there is the more relatable problem: a friend's daughter was steadily polluting his Apple Music recommendations with K-pop. Sidra installed alongside the native app gives her a fully isolated session - her listening history, her "For You" shelf, her algorithmic rabbit holes. His recommendations are his own again.

**Windows followed** at the request of another friend who wanted a decent Apple Music client that was not Cider.

The bonus became clear once everything was working. Wrapping `music.apple.com` directly means none of those failure modes can exist. Apple's audio pipeline, Apple's auth, Apple's UI - Sidra never creates an `AudioContext`. Audio flows untouched through Chromium's media stack to the OS. Authentication cannot drift out of sync with Apple's servers. The interface updates whenever Apple ships a change, automatically.

_Sidra_ is the Spanish word for the traditional dry cider of Asturias in northern Spain - poured from height, unfiltered, drunk before it goes flat. The name came from a trip to the region for UbuCon Europe 2018. No additives, no artifice, nothing between the apple and the glass.

## Documentation

Full guides and developer documentation live in the [Sidra wiki](https://github.com/wimpysworld/sidra/wiki):

- [Home and Controls](https://github.com/wimpysworld/sidra/wiki/Home) - configuration directory paths, keyboard shortcuts, and controller navigation
- [Custom Themes](https://github.com/wimpysworld/sidra/wiki/Custom-Themes) - `custom-theme.json` setup, colour roles, and Noctalia integration
- [Scrobbling](https://github.com/wimpysworld/sidra/wiki/Scrobbling) - Last.fm authentication, playback thresholds, radio scrobbling, and custom `multi-scrobbler` endpoints
- [Development](https://github.com/wimpysworld/sidra/wiki/Development) - architecture overview, Nix development environment, Widevine VMP signing, and Last.fm API credentials

See [`docs/SPECIFICATION.md`](docs/SPECIFICATION.md) for full technical detail: architecture, IPC event flow, MPRIS property checklist, platform media control implementation, and the complete feature inventory.

Dependency security is tracked in the open. [Dependabot alerts](https://github.com/wimpysworld/sidra/security/dependabot) carries the live state of every advisory affecting Sidra, and fixes are merged as they land. A live page beats a report checked into the repository, which is stale the day after it is written. GitHub restricts that page to repository maintainers.

Private vulnerability reporting is enabled. To report a security issue, follow [`SECURITY.md`](SECURITY.md) - your report stays between you and the maintainers until a fix ships.

<!-- tailor:social-stars:start -->
<p align="center">
  <a href="https://github.com/wimpysworld/sidra"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/stars-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/stars-light.svg" alt="Sidra star history"></picture></a>
</p>
<!-- tailor:social-stars:end -->

<!-- tailor:social-contributors:start -->
<p align="center">
  <a href="https://github.com/wimpysworld/sidra/graphs/contributors"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/contributors-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/contributors-light.svg" alt="Sidra contributors"></picture></a>
</p>
<!-- tailor:social-contributors:end -->

<!-- tailor:social-footer:start -->
<p align="center">
  <a href="https://tailor.wimpys.world"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/footer-dark.svg"><img src="https://raw.githubusercontent.com/wimpysworld/sidra/social-assets/footer-light.svg" alt="Fitted by Tailor"></picture></a>
</p>
<!-- tailor:social-footer:end -->
