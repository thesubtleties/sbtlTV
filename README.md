# sbtlTV

[![Version](https://img.shields.io/github/v/release/thesubtleties/sbtlTV?style=for-the-badge&label=version&labelColor=0d0d0d&color=006a80)](https://github.com/thesubtleties/sbtlTV/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/thesubtleties/sbtlTV/total?style=for-the-badge&labelColor=0d0d0d&color=8b1a1a)](https://github.com/thesubtleties/sbtlTV/releases)
[![License](https://img.shields.io/github/license/thesubtleties/sbtlTV?style=for-the-badge&labelColor=0d0d0d&color=d9d9d9)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-windows%20%7C%20macos%20%7C%20linux-2a2a2a?style=for-the-badge&labelColor=0d0d0d)](https://github.com/thesubtleties/sbtlTV/releases/latest)

A desktop IPTV player built with Electron and mpv.

<p align="center">
  <img src="https://storage.sbtl.dev/spookyspot/sbtltv-0.18.webp" alt="sbtlTV UI" width="720" />
</p>

sbtlTV aims to be a dead-simple, low-latency player that looks good and stays out of your way: quick channel changes, a real program guide, a proper Movies and Series library, and the small comforts that make IPTV feel like TV - resume where you left off, captions, themes, and streams that reconnect on their own. It is updated regularly; if you run into a problem or have an idea, [open an issue](../../issues).

## Recommended

sbtlTV is opinionated, and it's at its best with a couple of outside services. All optional; your keys are stored encrypted on your computer.

- **A TMDB key (free, and the one to get).** If you use Movies & Series (an Xtream login), add your own key from [themoviedb.org](https://www.themoviedb.org/settings/api) in Settings › TMDB. It brings live genre rows, cast and director, backdrops and descriptions where your provider has none, and More like this on every title. Without it the library works, but plainer.
- **RPDB (paid, the cherry on top).** [RatingPosterDB](https://ratingposterdb.com/) puts ratings on your posters and has reasonable plans, including lifetime ones. A real quality-of-life upgrade, here or in any media player. Settings › Poster DB.
- **SubDL (free tier).** Subtitles for movies and episodes that have none in your language, from [subdl.com](https://subdl.com/), with a generous free tier. Settings › Movies & Series › Subtitles. OpenSubtitles support is coming in a future update.

## Features

- **Live TV with EPG** - Browse channels by category with a full program guide
- **Guide Search** - Press / to find a show, game or team across all your channels: on now, later, and matches in descriptions
- **Rewind Live TV** - Pause and scrub back on live channels, kept in memory (Off, or a size you choose)
- **Movies & Series** - Netflix-style home page with hero section, carousels, and detail views, the art running edge to edge under the bars; a Simple or Floating header (Settings > Appearance); More like this rows from your own library (with a TMDB key); resting on a card loads its page ahead, episode lists refresh when they're more than a day old, and a loading screen (with Cancel) covers the wait for a slow provider
- **Selected Lists** - Hand-picked themed rows on the Movies and Series homes, matched to your own library (a signed list from sbtltv.com, checked once a day; can be turned off)
- **Send a Setup** - Set up someone's sbtlTV from yours with a short code and three matching words; end-to-end encrypted, even we can't read it. Providers and keys can be ones you enter just for them
- **Sync** - Keep your watchlist, watch progress, favorite channels and (if you choose) look and subtitle settings in step on your own computers, with no account; end-to-end encrypted, even we can't read it. Titles and channels one computer doesn't have show grayed (or hidden). Sources and each computer's own choices stay put
- **Multi-source with Priority** - Connect multiple Xtream sources; drag-and-drop to set priority for dedup and playback order
- **Cross-source Merging** - VOD deduplicates across sources; series gap-fill episodes from other providers
- **Watchlist & Favorites** - Save movies/series to a watchlist carousel; favorite channels for quick access
- **Watch Progress** - Resume playback where you left off; progress bars on cards and episodes; works across sources via TMDB matching
- **Continue Watching** - Resume in-progress movies and episodes from a dedicated row on the Movies and Series homes, with autoplay-next-episode and an end-of-episode "Up Next" prompt
- **TMDB Integration** - Trending, popular, top-rated, and genre-based browsing; automatic offline metadata matching
- **Poster Overlays** - Optional rating badges on posters via RPDB
- **M3U Support** - Import local M3U playlists alongside Xtream sources
- **EPG from Multiple Sources** - Fetch guide data from your provider or external XMLTV URLs, with multi-strategy channel matching for third-party guides
- **Channel & Category Ordering** - Sort channels by provider number or alphabetically, and keep categories in your provider's original order (or A-Z)
- **Offline Storage** - Channels, EPG, and catalog cached locally for fast browsing
- **Subtitles & Live Captions** - Movie and episode subtitle tracks, and closed captions on live TV (checked for station-data junk before they show), in your language; size, style, and a per-title delay that is remembered
- **SubDL Subtitles** - With your SubDL key, subtitles for movies and episodes that have none in your language, picked automatically or from a list
- **Themes** - sbtl plus Catppuccin, Gruvbox, Nord, Tokyo Night and more palettes, an optional system accent, and your choice of typeface
- **Stream Recovery** - Provider cuts reconnect on their own, and a stalled stream is reloaded where it was before you ever see an error
- **Sync & Transfer** - Move your setup to another computer by code (Send a Setup) or in one passphrase-protected file
- **Bug Reports** - Settings > Debug saves a zip with the log and system details, with addresses and logins left out
- **Beta Updates** - Opt in under Settings > About to get new features early

## Installation

Download the latest release from the [Releases](../../releases) page:

| Platform | Notes |
|----------|-------|
| Windows | mpv included |
| Linux | Video renders natively in-window; libmpv required (mpv binary used as fallback) |
| macOS (Apple Silicon) | Video renders natively in-window; mpv via Homebrew recommended as fallback |

### Windows Users

Windows SmartScreen may block the app on first run. Click **More info** → **Run anyway** to proceed.

### macOS Users (Apple Silicon only)

Video renders natively inside the app window. No external mpv installation is required for normal use.

If the native renderer fails, the app falls back to system mpv. Install via Homebrew if needed:

```bash
brew install mpv
```

macOS builds are code-signed and notarized — the app should open without Gatekeeper warnings.

### Linux Users

Video renders natively inside the app window using the system libmpv. Install mpv with your package manager (it provides libmpv); the `mpv` binary is also used by the floating-window compatibility mode if the native pipeline is unavailable:

```bash
# Ubuntu/Debian
sudo apt install mpv

# Fedora
sudo dnf install mpv

# Arch
sudo pacman -S mpv
```

## Building from Source

### Prerequisites

- Node.js 22.12+ (CI builds with 24)
- pnpm 10+
- mpv installed

### Development

```bash
pnpm install
pnpm build
pnpm dev
```

Rebuild with `pnpm build`, not a bare `tsc`: the build also bundles the files the app loads from shared packages.

### Building Distributables

```bash
# Download mpv for bundling (Windows)
bash scripts/download-mpv.sh

# Build for current platform
pnpm dist

# Platform-specific
pnpm dist:win
pnpm dist:mac
pnpm dist:linux
```

## Configuration

### Adding a Source

1. Open Settings (gear icon)
2. Go to Sources tab
3. Add your Xtream Codes credentials (server URL, username, password)
4. Click Sync to fetch channels and content

### TMDB Integration

Movie and series metadata comes from [The Movie Database](https://www.themoviedb.org/). Basic matching works automatically.

For live genre rows, cast and director, and More like this on detail pages, add a TMDB Access Token:
1. Create an account at [themoviedb.org](https://www.themoviedb.org/signup)
2. Get an API Read Access Token from [API settings](https://www.themoviedb.org/settings/api)
3. Add it in Settings → TMDB

<img src="packages/ui/src/assets/tmdb-logo.svg" alt="TMDB" width="64" align="left" />

*This product uses the TMDB API but is not endorsed or certified by TMDB.*
<br clear="left" />

### Poster Overlays (RPDB)

Add rating badges to posters with an [RPDB](https://ratingposterdb.com/) API key in Settings → Poster DB.

### Debug Logging

Enable logging in Settings → Debug for troubleshooting. Logs are saved to your app data folder with automatic rotation.

### Data Location

- **Windows**: `%APPDATA%\@sbtltv\electron`
- **macOS**: `~/Library/Application Support/@sbtltv/electron`
- **Linux**: `~/.config/@sbtltv/electron`

## Sync

Settings > Sync & transfer > *Add a computer*. The other computer shows a code (*Show my code*), you type it, both screens show the same three words, and the other computer taps *Join*. There's no account.

- **What syncs:** your watchlist and watch progress (resume points and finished marks), your favorite channels, and, if you turn it on, look, subtitle and player settings. Titles are matched by TMDB, so it works when the computers have different providers. A favorite lands on the same channel of the same provider, else a channel with the same guide id; one the other computer doesn't have waits (hidden, or grayed at the end of Favorites) until a source has it.
- **What doesn't:** sources and logins, and each computer's own choices (player mode, keyring, debug log and so on). Each part (watchlist, progress, favorites, settings) can be turned off under Sync.
- **How:** each computer keeps everything locally and puts one sealed box on the sbtlTV relay. The key never leaves your computers, so the relay can't read the boxes. Changes go up a few seconds after you make them; each computer checks when it starts, when you click into it, when you open Movies or Series, and every 10 minutes.
- **Titles one computer doesn't have** show grayed in Continue Watching and a watchlist row (with a TMDB poster when that computer has a TMDB key), or you can hide them.
- **Removing a computer** changes the lock for the others, so it can't read anything new. A computer that was away follows when it comes back.

## Privacy

sbtlTV has no account and sends no analytics, tracking or crash reports. Its own servers, sbtltv.com and the sbtlTV relay, are only contacted by features that require it, and no connections are made if those features are off. Settings > Privacy shows exactly who sees what with your current settings.

**On your computer:** settings, watch history, favorites, watchlist, guide and library, and subtitles downloaded from SubDL (removed with your SubDL key). Saved passwords and API keys are encrypted by your system (the macOS Keychain, Windows, or a Linux keyring such as KWallet or GNOME Keyring); on Linux without a keyring they are stored without strong encryption, and Settings > Privacy says so. The debug log is off by default; when on, it stays on your computer and links in it are cleaned of login details.

**Who sees what:** sbtlTV connects directly to these. Like a web browser, each request also says it comes from sbtlTV and which system you use.

| Who | When | What they see |
|-----|------|---------------|
| Your IPTV provider | Always | Your IP address, your account, the series you open, point at or have in Continue Watching, and what you watch and when |
| Guide (EPG) sources | Always | Your IP address and when the guide refreshes (your provider's guide, plus any guide URLs you add) |
| Image hosts | Always | Your IP address and which images: channel logos and posters load from the addresses in your provider's data and from TMDB's image server |
| GitHub | Always | Two public data files, no account (the movie/series match file for library syncs, and TMDB's browse lists when you have no TMDB key), and update checks when sbtlTV starts (can be turned off): your IP address and sbtlTV version |
| sbtltv.com | With Selected lists on (default) | Your IP address, about once a day, when sbtlTV fetches the signed Selected lists file. Nothing about you or what you watch; requests aren't logged. Off in Settings > Movies & Series |
| sbtlTV relay | Only while you send or receive a setup, or use Sync | The setup, or each computer's watchlist, progress, favorite channels and chosen settings, end-to-end encrypted so even we can't read them; your IP address and your sbtlTV version. Requests aren't logged and there are no backups. A setup is deleted when picked up, or after 10 minutes; synced data stays until you leave sync, or no computer has used it for 90 days |
| TMDB | With your TMDB key | Your key, your IP address, the lists you browse, the titles you open or point at, and synced titles this computer doesn't have (for their posters). Without a key, only if GitHub's copy of the match file is unavailable: TMDB's public ID list, with your IP address |
| RatingPosterDB | With your RPDB key | Your key, your IP address and which titles' posters you see; with RPDB backdrops on, also the titles you open or point at |
| SubDL | With your SubDL key | Your key, your IP address, and which movies and episodes you get subtitles for, in which language (searched when subtitles are on and the file has none in your language, or when you open Find subtitles) |
| ESPN | With team logos on (off by default on new installs) | Your IP address and which teams are playing on the channel you watch |
| Mullvad | When you click Check in Settings > Privacy | Your IP address, to show you the address the others see (nothing is saved) |

Your internet provider can see which of these sbtlTV connects to, and what you stream when a provider uses plain http. A VPN hides that from your internet provider, though not from the services above.

## Disclaimer

This application is a media player only and does not provide any content. Users must provide their own IPTV service credentials from a legitimate provider. The developers are not responsible for how this software is used or for any content accessed through it.

## Credits

Video playback powered by [mpv](https://mpv.io/).

Movie and series data and images from [TMDB](https://www.themoviedb.org/); recommendations with your own key.

Setup passphrases use the [EFF long wordlist](https://www.eff.org/dice) (Electronic Frontier Foundation, [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/)).

## License

[GNU Affero General Public License v3.0](LICENSE)
