/**
 * Job lanes: the data process owns the sync queues and hands one job at a time
 * to each worker. Two lanes so an on-demand request (episodes for a series the
 * user just opened, a detail write, an imported playlist) never waits behind a
 * multi-minute guide parse on the bulk lane. Each lane's worker holds its own
 * write connection; SQLite serialises the actual writes with its busy timeout.
 */
import { isSameJob, type EnqueueOptions, type SyncJob } from './router.js';
import { jobKey, noStrikes, STRIKES_TO_PARK, type StrikeStore } from './job-strikes.js';

export type LaneName = 'sync' | 'quick';

export interface LaneHooks {
  send(lane: LaneName, job: SyncJob): void;
  failed(job: SyncJob): void;
  /** The job crashed its worker STRIKES_TO_PARK times in a row and will not be retried automatically. */
  parked(job: SyncJob): void;
  now?(): number;
}

// A hover prefetch still waiting after this is dropped: the user has moved on,
// and a backed-up lane should not reach the provider for cards left long ago.
export const PREFETCH_EXPIRY_MS = 15_000;

function isPrefetch(job: SyncJob): boolean {
  return job.kind === 'episodes' && job.prefetch === true;
}

const QUICK = new Set<SyncJob['kind']>(['episodes', 'vodDetails', 'importPlaylist', 'ackTmdbMoves']);

// deleteSource and clearAll stay on the bulk lane so they run after any sync of
// the same source that is already queued there.
export function laneFor(job: SyncJob): LaneName {
  return QUICK.has(job.kind) ? 'quick' : 'sync';
}

interface Lane { ready: boolean; dead: boolean; queue: SyncJob[]; inFlight: SyncJob | null }

export class JobLanes {
  private lanes: Record<LaneName, Lane> = {
    sync: { ready: false, dead: false, queue: [], inFlight: null },
    quick: { ready: false, dead: false, queue: [], inFlight: null },
  };

  private queuedAt = new WeakMap<SyncJob, number>();

  private strikes: StrikeStore = noStrikes;
  private stopped = false;

  constructor(private hooks: LaneHooks) {}

  private now(): number {
    return this.hooks.now ? this.hooks.now() : Date.now();
  }

  // The coordinator's strike store (job-strikes.ts): from now on a job that crashes its worker twice in a row is parked.
  useStrikes(store: StrikeStore): void {
    this.strikes = store;
  }

  // Returns false when an identical job is already queued or running on the lane, or the job is parked (and the
  // request is not manual).
  enqueue(job: SyncJob, opts: EnqueueOptions = {}): boolean {
    if (this.stopped) return false;
    const key = jobKey(job);
    if (key && this.strikes.isParked(key)) {
      if (!opts.manual) return false;
      this.strikes.unpark(key);
    }
    let name = laneFor(job);
    if (this.lanes[name].dead) name = 'sync';
    const lane = this.lanes[name];
    if (lane.inFlight && isSameJob(lane.inFlight, job)) return false;
    if (job.kind === 'episodes') return this.enqueueEpisodes(name, lane, job);
    if (lane.queue.some((q) => isSameJob(q, job))) return false;
    lane.queue.push(job);
    this.pump(name);
    return true;
  }

  // Episode lists the user opened go to the front, ahead of hover prefetches (and
  // take over a queued prefetch of the same series). Only the latest prefetch
  // waits: hovering across a row should not leave a trail of provider requests.
  private enqueueEpisodes(name: LaneName, lane: Lane, job: Extract<SyncJob, { kind: 'episodes' }>): boolean {
    const queued = lane.queue.findIndex((q) => isSameJob(q, job));
    if (job.prefetch) {
      if (queued >= 0) return false;
      lane.queue = lane.queue.filter((q) => !isPrefetch(q));
      lane.queue.push(job);
      this.queuedAt.set(job, this.now());
    } else {
      if (queued >= 0 && !(lane.queue[queued] as typeof job).prefetch) return false;
      if (queued >= 0) lane.queue.splice(queued, 1);
      lane.queue.unshift(job);
    }
    this.pump(name);
    return true;
  }

  setReady(name: LaneName): void {
    this.lanes[name].ready = true;
    this.pump(name);
  }

  finished(name: LaneName): void {
    const job = this.lanes[name].inFlight;
    const key = job && jobKey(job);
    if (key) this.strikes.finished(key);
    this.lanes[name].inFlight = null;
    this.pump(name);
  }

  // The worker died: whatever it was running is reported as failed and goes
  // back to the front of the queue for the replacement worker, unless it has now
  // crashed its worker twice in a row: then it is parked and reported once.
  crashed(name: LaneName): void {
    const lane = this.lanes[name];
    lane.ready = false;
    if (lane.inFlight) {
      const job = lane.inFlight;
      lane.inFlight = null;
      const key = jobKey(job);
      if (key && this.strikes.crashed(key) >= STRIKES_TO_PARK) { this.hooks.parked(job); return; }
      this.hooks.failed(job);
      // A hover warm-up retries behind what the user opened, unless a newer one waits.
      if (!isPrefetch(job)) lane.queue.unshift(job);
      else if (!lane.queue.some(isPrefetch)) { lane.queue.push(job); this.queuedAt.set(job, this.now()); }
    }
  }

  // The lane's worker is going away for a normal reason (idle, low memory on the TV): it takes no more jobs, and what
  // is queued waits for the next worker (setReady). Not a crash: nothing is reported, struck or moved. Call it before
  // finished() of the job the worker just ran, or with nothing in flight.
  rest(name: LaneName): void {
    this.lanes[name].ready = false;
  }

  // The lane cannot be brought back (its worker failed to start); its jobs run
  // on the sync lane instead.
  dead(name: LaneName): void {
    const lane = this.lanes[name];
    lane.dead = true;
    lane.ready = false;
    const moved = [...(lane.inFlight ? [lane.inFlight] : []), ...lane.queue];
    lane.inFlight = null;
    lane.queue = [];
    for (const job of moved) this.enqueue(job);
  }

  // A normal shutdown: running jobs stop without a strike, and nothing new starts (a late job-finished during the
  // shutdown would otherwise start the next job and leave it marked running).
  stop(): void {
    this.stopped = true;
    for (const lane of Object.values(this.lanes)) {
      const key = lane.inFlight && jobKey(lane.inFlight);
      if (key) this.strikes.abandon(key);
    }
  }

  pending(name: LaneName): SyncJob[] {
    const lane = this.lanes[name];
    return [...(lane.inFlight ? [lane.inFlight] : []), ...lane.queue];
  }

  private pump(name: LaneName): void {
    const lane = this.lanes[name];
    if (this.stopped || !lane.ready || lane.dead || lane.inFlight) return;
    const now = this.now();
    lane.queue = lane.queue.filter((q) => !isPrefetch(q) || now - (this.queuedAt.get(q) ?? now) < PREFETCH_EXPIRY_MS);
    if (lane.queue.length === 0) return;
    lane.inFlight = lane.queue.shift()!;
    const key = jobKey(lane.inFlight);
    if (key) this.strikes.started(key);
    this.hooks.send(name, lane.inFlight);
  }
}
