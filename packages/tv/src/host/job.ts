// The host's per-job wrapper, without expo, so it can be unit tested: the temp folder is recreated before every job
// (Android may clear the cache while the app runs) and TMDB-id moves are confirmed after every job, failed or not;
// a failing confirm is logged and never hides the job's own error.
export function wrapJob<J>(d: { ensureTemp(): void; run(job: J): Promise<void>; ack(): number; log(msg: string): void }): (job: J) => Promise<void> {
  return async (job) => {
    try { d.ensureTemp(); await d.run(job); }
    finally {
      try { const n = d.ack(); if (n > 0) d.log(`confirmed ${n} TMDB id moves (nothing on the TV to carry)`); }
      catch (e) { d.log(`confirming TMDB id moves failed: ${e instanceof Error ? e.message : String(e)}`); }
    }
  };
}
