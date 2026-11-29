# Prebuilt TMDB titles (TV)

TMDB matching needs a table of every TMDB title (`tmdb-titles.sqlite`, about 1.25 M movies and 200 k series, 103 MB).
Desktop builds it itself from the cache repo's enriched export (a ~30 MB download, a few seconds). On a Fire TV stick
that takes minutes, so the TV downloads a copy built every night by
[sbtlTV-tmdb-cache](https://github.com/thesubtleties/sbtlTV-tmdb-cache) with this package's own loader. Desktop never
uses the prebuilt file. The cache repo side (pins, gates, a bad release): that repo's `docs/prebuilt-titles.md`.

## The pieces

| Where | What |
|---|---|
| `@sbtltv/core` `TITLE_NORM_VERSION` | Version of everything that decides what is in the file. See "Bumping the version". |
| `src/tmdb-store.ts` | The titles file: `loadTitles` / `loadTitlesFile`, `meta.norm_version`, `ensureTitles` and its fallbacks. |
| `src/tmdb-prebuilt.ts` | `buildPrebuiltTitles` (used by the CLI), `parseManifest`, `ensurePrebuiltTitles` (the TV install). |
| `packages/data/scripts/build-titles.ts` | The CLI the cache repo runs (`pnpm --filter @sbtltv/data build:titles` -> `packages/data/dist/build-titles.mjs`). |
| `StageContext.prebuiltTitles` | Set only by the TV host. Unset, matching works exactly as on desktop. |

Release assets per normalisation version `<N>`: `tmdb-titles-v<N>.sqlite.gz` and `tmdb-titles-v<N>.json` (manifest:
`format`, `normVersion`, `builtAt`, `tag`, `asset`, `sha256` of the unpacked file, `bytes`, `gzBytes`, `rows`). An app
only ever asks for its own `<N>`, so one release can carry several versions side by side.

## What the TV does (matchTmdb, only when there are rows to match)

1. Both kinds' tables are this version and less than a day old: nothing to do. No network, so a TV that installed a
   release keeps it for that day even if the release is withdrawn.
2. Fetch `/releases/latest/download/tmdb-titles-v<N>.json`. Not there (404: no file of this version; offline): fallbacks.
3. The manifest's build is the one the TV already has: nothing to do (no loop, whatever the clocks say).
4. The build is 7 days old or more by the TV clock: fallbacks (it would only be thrown away).
5. Otherwise install it, even if it is older than what the TV has. "Different", not "newer": a withdrawn release is
   replaced by the one `latest` points at again, and a file stamped by a wrong clock is replaced by the next build.
   The install downloads from the manifest's own tag, never `latest` a second time; caps the download and the
   unpacked size by the manifest; and unpacks to `tmdb-titles.sqlite.part` next to the titles file.
   Before replacing anything it checks:
   - size and sha256;
   - exactly the expected schema, with `trusted_schema` off;
   - `quick_check`;
   - `meta`: this version, `loaded_at == builtAt`;
   - row counts.

   It then removes stale `-wal`/`-shm`/`-journal` files and renames the new file in.

Any failure leaves the tables as they were. Then `ensureTitles`, per kind, best first (TV, `preferCached`):
1. an enriched table of this version less than 7 days old;
2. a local build from the enriched export;
3. any table still inside its keep window: enriched of any version up to 7 days, year-less up to a day, or stamped
   in the future;
4. TMDB's own export (no years);
5. whatever table there is.

The TV needs about 260 MB of free disk during an install (old file + `.gz` + `.part`).

## Bumping the version

Bump `TITLE_NORM_VERSION` for ANY change to what ends up in the file or how a file is checked:
- `normalizeTitle`;
- what `loadTitlesFile` / `parseLine` keeps, and how;
- the file's tables, columns or indexes (`PREBUILT_SCHEMA` in tmdb-prebuilt.ts);
- the manifest format.

Only `normalizeTitle` has a test that forces the bump (`packages/core/src/tmdb-norm-version.test.ts`). For the others,
the PR author has to remember. Without a bump, older apps use the wrong table, or refuse the new file and build locally.

The version of any commit: `git show <commit>:packages/core/src/tmdb-exports.ts | grep -o 'TITLE_NORM_VERSION = [0-9]*'`.

1. **The PR:** bump the constant and update the pinned outputs in that test. After updating, desktop rebuilds each kind
   once, at its next sync with new rows to match (the ~30 MB export download). Rows already matched stay matched; the
   unmatched ones are not retried yet (match retries are a later plan).
2. **A dev or beta TV build with the new version:** add its commit as a second pin, keeping the pin of the version
   shipped TV builds use: `APP_REF="<pin already there, v<N>> <commit, v<N+1>>"`. Each night's release then carries
   both versions. If that change is reverted on dev, remove the second pin the same day.
3. **TV builds with the new version have shipped:** when no TV build in use needs v<N> any more, drop its pin and run by
   hand with `-f drop_versions=<N>` (the workflow refuses to drop a version otherwise). Without telemetry, "no longer in
   use" is the owner's call. A TV still on v<N> after that builds its tables itself (slow, but correct).

The pins follow the versions TV builds use, not desktop releases. The release checklist (thoughts/shared/release-ceremony.md,
Step 10) has the per-release check.
