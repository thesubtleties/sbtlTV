/** HTTP to the mailbox: version header, proof-of-work on writes, errors as MailboxError codes. */
// File by file, never the protocol index: it pulls in sync (and node:zlib), which the TV app can't load.
import { CHALLENGE_HEADER, CHALLENGE_TTL_MS, LEVEL_HEADER, POW_BITS_HEADER, POW_HEADER, powBitsFor, powInput, solvePowAsync } from '../protocol/pow.js';
import { APP_HEADER, VERSION_HEADER, type AppKind } from '../protocol/version.js';
import { MAX_DROP_BYTES, type ErrorCode } from '../protocol/messages.js';

// Typed from the constructors, so the request built here and the reply read here are the same kind in every app
// (React Native's types and Node's both declare these globals in the TV's typecheck).
export type Fetch = (req: InstanceType<typeof Request>) => Promise<InstanceType<typeof Response>>;
export interface TransportOpts {
  base: string; version: string; fetch: Fetch; now?: () => number;
  /** A sync group's access token, sent as Authorization: Bearer on every request */
  auth?: string;
  /** A request with no answer by then is "offline" (and is aborted): one stalled request must not block sync */
  timeoutMs?: number;
  /** The level to assume before the server has said (it says on every reply and in /v1/hello) */
  bits?: number;
  /** Called before each proof with its difficulty, so the app can say how long it may take */
  onWork?: (bits: number) => void;
  /** Which app this is; unset = desktop (no header, as every desktop build so far) */
  app?: AppKind;
  /** The proof-of-work search (the TV does it natively); default solvePowAsync */
  solvePow?: PowSolver;
}

/** Finds a nonce for `input` at `bits`; stops (rejects) when `signal` aborts. */
export type PowSolver = (input: string, bits: number, signal: AbortSignal) => Promise<string>;
const jsSolver: PowSolver = (input, bits, signal) => solvePowAsync(input, bits, undefined, undefined, () => signal.aborted);

export class MailboxError extends Error {
  constructor(readonly code: ErrorCode | 'offline' | 'cancelled') { super(code); }
}

/** A challenge is used while comfortably young (the relay accepts one for CHALLENGE_TTL_MS). */
const CHALLENGE_REFRESH_MS = CHALLENGE_TTL_MS / 3;
/** No reply from the relay is bigger than a drop as base64 in JSON. */
const MAX_REPLY_CHARS = Math.ceil(MAX_DROP_BYTES * 4 / 3) + 4096;

/** No reply is bigger than every computer's box in one list (10 x 1 MiB as base64, plus room) */
const MAX_ANY_REPLY_CHARS = Math.ceil(10 * 1024 * 1024 * 4 / 3) + 128 * 1024;

/** No answer from the relay in this long = offline (a drop of 2 MB on a slow line still fits) */
const REQUEST_TIMEOUT_MS = 60_000;

/** The most work the app will do for one request (2^28 ≈ 270 M hashes, ~4 min on an average computer). */
const MAX_BITS = 28;

export class Transport {
  /** The latest challenge the relay gave (every reply carries one) and when it arrived (our clock) */
  private challenge: { value: string; at: number } | null = null;
  /** The relay's current level, from its last reply; null until it has said */
  private level: number | null = null;
  private stopped = false;
  private readonly stopping = new AbortController();
  constructor(private o: TransportOpts) {}

  private clock(): number { return (this.o.now ?? Date.now)(); }

  /** Stops any proof-of-work in progress (it throws) and makes later requests fail as cancelled. */
  stop(): void { this.stopped = true; this.stopping.abort(); }

  /** The level and a challenge before the first proof (or when the challenge is getting old). */
  private async hello(): Promise<void> {
    try { await this.send('GET', '/v1/hello', undefined, false); } catch { /* the write itself will report it */ }
  }

  private async send(method: string, path: string, body: unknown, pow: boolean, bits?: number, retried = false): Promise<Response> {
    const text = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = { [VERSION_HEADER]: this.o.version };
    if (this.o.app) headers[APP_HEADER] = this.o.app;
    if (this.o.auth) headers.authorization = `Bearer ${this.o.auth}`;
    if (text) headers['content-type'] = 'application/json';
    if (pow && (this.level === null || !this.challenge || this.clock() - this.challenge.at > CHALLENGE_REFRESH_MS) && bits === undefined) await this.hello();
    // Bigger bodies cost more (same rule as the relay), so the first proof is already enough
    const need = bits ?? powBitsFor(this.level ?? this.o.bits ?? 20, Buffer.byteLength(text));
    // More than ~4 minutes on an average computer: say "busy, try later" now rather than make someone wait
    if (pow && need > MAX_BITS) throw new MailboxError('busy');
    // No challenge yet (hello unreachable): send without a proof; the refusal carries one, then retry
    if (pow && this.challenge) {
      this.o.onWork?.(need);
      const challenge = this.challenge.value;
      let nonce: string;
      try {
        nonce = await (this.o.solvePow ?? jsSolver)(powInput(path, text, challenge, this.o.version), need, this.stopping.signal);
      } catch (e) {
        // Stopped: cancelled. Anything else is the solver failing, which the app reports as broken
        if (this.stopped) throw new MailboxError('cancelled');
        throw e;
      }
      // A solver that finished anyway after a stop: nothing more goes out
      if (this.stopped) throw new MailboxError('cancelled');
      headers[POW_HEADER] = `${challenge}.${nonce}`;
    }
    let res: Response;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      res = await Promise.race([
        // The body is read inside the same window: a reply that stalls after its headers is offline too
        this.o.fetch(new Request(this.o.base + path, { method, headers, body: text || undefined, signal: abort.signal })).then(async (r) => {
          const announced = Number(r.headers.get('content-length'));
          if (Number.isFinite(announced) && announced > MAX_ANY_REPLY_CHARS) throw new Error('too big');
          const body = r.status === 204 || r.status === 304 ? null : await r.text();
          return new Response(body, { status: r.status, headers: r.headers });
        }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error('timeout')); }, this.o.timeoutMs ?? REQUEST_TIMEOUT_MS); }),
      ]);
    } catch {
      throw new MailboxError('offline');
    } finally {
      clearTimeout(timer);
    }
    const challenge = res.headers.get(CHALLENGE_HEADER);
    if (challenge) this.challenge = { value: challenge, at: this.clock() };
    const level = Number(res.headers.get(LEVEL_HEADER));
    if (Number.isInteger(level) && level > 0 && level <= MAX_BITS) this.level = level;
    // A refused proof: redo once with the fresh challenge from this reply, at the relay's difficulty if it wants more
    if (res.status === 428 && pow && !retried) {
      const want = Number(res.headers.get(POW_BITS_HEADER));
      if (Number.isInteger(want) && want > MAX_BITS) throw new MailboxError('busy');
      return this.send(method, path, body, true, Number.isInteger(want) && want > need ? want : need, true);
    }
    // The relay down behind its proxy (502/503/504) is "couldn't reach it", not "something went wrong"
    if (res.status >= 500) throw new MailboxError('offline');
    if (!res.ok) {
      let code: ErrorCode = 'bad-request';
      try { code = ((await res.json()) as { error?: ErrorCode }).error ?? code; } catch { /* not json */ }
      throw new MailboxError(code);
    }
    return res;
  }

  /** A reply's JSON, refusing anything larger than a drop could be (a broken or hostile relay). */
  private async json<T>(res: Response, maxChars = MAX_REPLY_CHARS): Promise<T> {
    const text = await res.text();
    if (text.length > maxChars) throw new MailboxError('bad-request');
    return JSON.parse(text) as T;
  }

  async get<T>(path: string, maxChars?: number): Promise<T> { return this.json<T>(await this.send('GET', path, undefined, false), maxChars); }
  async post<T>(path: string, body: unknown, pow: boolean, method: 'POST' | 'PUT' = 'POST'): Promise<T | null> {
    const res = await this.send(method, path, body, pow);
    return res.status === 204 ? null : this.json<T>(res);
  }
  async put(path: string, body: unknown): Promise<void> { await this.send('PUT', path, body, true); }
  async del(path: string): Promise<void> { await this.send('DELETE', path, undefined, false); }
}

/** Polls ride out a brief network hiccup: only this many failed polls in a row end a knock. */
export const POLL_MISSES_ALLOWED = 3;

/** A poll that returns null on a passing network error and throws once they've piled up. */
export function tolerantPoll(t: Transport): <T>(path: string) => Promise<T | null> {
  let misses = 0;
  return async <T>(path: string) => {
    try {
      const out = await t.get<T>(path);
      misses = 0;
      return out;
    } catch (e) {
      if (e instanceof MailboxError && e.code === 'offline' && ++misses < POLL_MISSES_ALLOWED) return null;
      throw e;
    }
  };
}
