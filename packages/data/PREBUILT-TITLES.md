# Prebuilt TMDB titles (TV)

TMDB matching needs a table of every TMDB title (`tmdb-titles.sqlite`, about 1.25 M movies and 200 k series, 103 MB).
Desktop builds it itself from the cache repo's enriched export in a few seconds. On a Fire TV stick that takes minutes,
so the TV downloads a copy built every night by
[sbtlTV-tmdb-cache](https://github.com/thesubtleties/sbtlTV-tmdb-cache) with this package's own loader. Desktop never
uses the prebuilt file.

The cache repo side (workflow, pins, safety gates, withdrawing a release) is in that repo's `docs/prebuilt-titles.md`.

## The pieces

| Where | What |
|---|---|
| `@sbtltv/core` `TITLE_NORM_VERSION` | Version of everything that decides what is in the file. See "Bumping the version". |
| `src/tmdb-store.ts` | The titles file: `loadTitles` / `loadTitlesFile`, `meta.norm_version`, `ensureTitles` and its fallbacks. |
| `src/tmdb-prebuilt.ts` | `buildPrebuiltTitles` (used by the CLI), `parseManifest`, `ensurePrebuiltTitles` (the TV install). |
| `scripts/build-titles.ts` | The CLI the cache repo runs: `pnpm --filter @sbtltv/data build:titles`, then `node dist/build-titles.mjs`. |
| `StageContext.prebuiltTitles` | Set only by the TV host. Unset, matching works exactly as on desktop. |

Release assets, per normalisation version `<N>`: `tmdb-titles-v<N>.sqlite.gz` and `tmdb-titles-v<N>.json` (manifest:
`format`, `normVersion`, `builtAt`, `tag`, `asset`, `sha256` of the unpacked file, `bytes`, `gzBytes`, `rows`). An app
only ever asks for its own `<N>`, so one release can carry several versions side by side.

## What the TV does (matchTmdb, only when there are rows to match)

1. Local tables built less than a day ago with this app's version: nothing to do.
2. Fetch `/releases/latest/download/tmdb-titles-v<N>.json`. Not there (404, offline): fallbacks.
3. The manifest's build is the one the TV already has: nothing to do (no loop, whatever the clocks say).
4. A build more than 7 days old by the TV clock: fallbacks (it would only be thrown away).
5. Otherwise install it, even if it is older than what the TV has. "Different", not "newer": a withdrawn release is
   replaced by the one `latest` points at again, and a file stamped by a wrong clock is replaced by the next build.
   The install downloads from the manifest's own tag (`/releases/download/<tag>/<asset>`), never `latest` a second
   time; caps the download and the unpacked size by the manifest; and unpacks to `tmdb-titles.sqlite.part`.
   Before replacing anything it checks:
   - size and sha256;
   - exactly the expected schema, with `trusted_schema` off;
   - `quick_check`;
   - `meta`: this version, `loaded_at == builtAt`;
   - row counts.

   It then removes stale `-wal`/`-shm`/`-journal` files and renames the new file in.

Any failure leaves the tables as they were, and `ensureTitles` falls back, best first:
- an enriched table of this version up to 7 days old (`preferCached`);
- a local build from the enriched export;
- a table of another version up to 7 days old;
- TMDB's own export, which has no years.

The TV needs about 260 MB of free disk during an install (old file + `.gz` + `.part`).

## Bumping the version

Bump `TITLE_NORM_VERSION` for ANY change to what ends up in the file or how a file is checked:
- `normalizeTitle`;
- what `loadTitlesFile` / `parseLine` keeps, and how;
- the file's tables, columns or indexes (`PREBUILT_SCHEMA` in tmdb-prebuilt.ts);
- the manifest format.

If you change any of these without a bump, older apps either use the wrong table or refuse the new file and fall back
to the slow local build.

1. **In the PR:** bump the constant and update `packages/core/src/tmdb-norm-version.test.ts`. That test fails on any
   `normalizeTitle` output change until both the version and the pinned outputs are updated. Desktop reloads each
   kind once (a few seconds) after updating. Rows already matched stay matched; retrying unmatched rows after a
   matcher change is a separate rule (match retries).
2. **When the PR is merged to dev and a dev or beta TV build should get the new file:** pin both commits in the cache
   repo, the stable one first: `APP_REF="<stable commit, v<N>> <dev commit, v<N+1>>"`. Each night's release then
   carries both versions, and stable TVs keep theirs. Two pins of the same version are refused.
3. **At the stable release with the new version:** `APP_REF="<last v<N> commit> <release commit, v<N+1>>"`. Keep the
   old pin until TVs have updated (weeks, not days), then drop it. TVs still on v<N> after that fall back to building
   locally (slow, but correct).

The release checklist (thoughts/shared/release-ceremony.md, "Prebuilt TMDB titles") has the per-release steps.
