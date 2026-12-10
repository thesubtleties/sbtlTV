# sbtlTV 0.18.1

Channels in your provider's order.

## Added

- **Channel order: Provider** - Settings > Guide > Channel order can follow your provider's own order: an M3U playlist top to bottom, header rows and all. With several sources, Settings > Priority decides which comes first.

## Fixed

- **Channel order "Number" with M3U playlists** - playlists without channel numbers (no tvg-chno) came out A to Z. Channels without a number now keep the playlist's order.
- **Send a setup to an older sbtlTV** - when the other app can't open what you sent, it now says they may need to update, instead of "It didn't arrive in one piece".
- **Setups from a newer sbtlTV** - a setting this version doesn't know is skipped; the rest of the setup still comes in.

## Known issues

- **0.18.0 can't receive a setup with Channel order set to Provider.** Update both computers to 0.18.1.
- **Sync and Send a setup need 0.17.0 or newer on both computers.**
- **Sync and Send a setup aren't in the Windows portable version.** Use the installer (it also updates itself).
- **Widescreen SD channels still play small on macOS.**
