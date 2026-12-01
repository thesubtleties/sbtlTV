import { Directory, Paths } from 'expo-file-system';
import { checkProviderUrl, type Source, type SyncProgress, type DataSettings, type DataReply } from '@sbtltv/core';
import { setUrlGuard } from '@sbtltv/local-adapter';
import { openDatabase, PREBUILT_RELEASES_URL, routeRendererMessage, runJob, setRedactor, sweepStagingFiles, type Db, type StageContext, type SyncJob } from '@sbtltv/data';
import { cleanErrorText } from '../../../electron/src/log-redact';
import { rnPlatform } from '../platform';
import { clearTempDir } from './temp';
import { ackAllTmdbMoves } from './moves';

export interface DataHost { sources: Source[]; dataDir: string; runJob(job: SyncJob): Promise<void>; query(req: { id: number; type: string } & Record<string, unknown>): DataReply | undefined; close(): void }

// The sources come from the caller (the real app's own setup later; the debug screen's handoff for the stick test).
export async function createHost(opts: { sources: Source[]; onLog(cat: string, msg: string): void; onProgress(p: SyncProgress): void }): Promise<DataHost> {
  const platform = rnPlatform();
  const dataDir = Paths.document.uri.replace(/^file:\/\//, '').replace(/\/$/, '');
  // Our own folder inside the cache (the system may also clear it): emptied at start, see clearTempDir.
  const tmp = new Directory(Paths.cache, 'sbtl-tmp');
  if (!tmp.exists) tmp.create({ intermediates: true });
  const tempDir = tmp.uri.replace(/^file:\/\//, '').replace(/\/$/, '');
  const tmdbPath = `${dataDir}/tmdb-titles.sqlite`;
  const dbPath = `${dataDir}/sbtltv-data.sqlite`;
  setRedactor(cleanErrorText);
  const settings: DataSettings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: true };
  setUrlGuard((url) => checkProviderUrl(url, settings.allowLanSources));
  sweepStagingFiles(platform, dataDir);
  const swept = clearTempDir(platform.files, tempDir);
  if (swept > 0) opts.onLog('data', `removed ${swept} leftover temp files`);
  // A crash mid-unpack leaves tmdb-titles.sqlite.part (~100 MB). ensurePrebuiltTitles only removes it when it tries an
  // install (not while the local file is current, nor when nothing needs matching), so the host removes it at start.
  platform.files.remove(`${tmdbPath}.part`);
  const writer: Db = openDatabase(platform, dbPath, { readOnly: false, busyTimeoutMs: 120_000, recover: true, log: (m) => opts.onLog('data', m) });
  const reader: Db = openDatabase(platform, dbPath, { readOnly: true, busyTimeoutMs: 5000 });
  const sources = opts.sources;
  const ctx: StageContext = {
    db: writer, platform, tempDir, tmdbPath, stagingDir: dataDir, allowLanSources: settings.allowLanSources,
    // TV only: the nightly prebuilt titles file from the cache repo's releases (desktop builds its own).
    prebuiltTitles: { releasesUrl: PREBUILT_RELEASES_URL },
    log: (c, m) => opts.onLog(c, cleanErrorText(m)),
    progress: (p) => opts.onProgress(p.message ? { ...p, message: cleanErrorText(p.message) } : p),
    changed: () => {},
  };
  return {
    sources, dataDir,
    runJob: async (job) => {
      try { await runJob(ctx, sources, job); }
      finally {
        // A failing confirm must not hide the job's own error; it is retried after the next job.
        try { const n = ackAllTmdbMoves(writer); if (n > 0) opts.onLog('vod', `confirmed ${n} TMDB id moves (nothing on the TV to carry)`); }
        catch (e) { opts.onLog('vod', `confirming TMDB id moves failed: ${cleanErrorText(e instanceof Error ? e.message : String(e))}`); }
      }
    },
    // The router answers through `send` (synchronously for reads); control requests it would queue are ignored here.
    query: (req) => { let reply: DataReply | undefined; routeRendererMessage(reader, req, (r) => { reply = r; }, () => {}); return reply; },
    close: () => { reader.close(); writer.close(); },
  };
}
