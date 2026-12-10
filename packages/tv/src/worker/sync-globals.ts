// What Sync's worker needs and a react-native-workers runtime lacks: the global Buffer the relay code uses (the npm
// package, as src/shims/globals.ts gives the app's own runtime), the fetch classes the relay client builds and reads
// (Request, Response, Headers) and AbortController. Small stand-ins covering exactly that (method, url, headers,
// body text, status, text()/json(), an abort signal), installed only where missing; the network itself is native
// (relay-fetch.ts).
import { Buffer } from 'buffer';

type Init = { method?: string; headers?: HeadersInit | MiniHeaders; body?: string | null; signal?: MiniAbortSignal | AbortSignal; status?: number };
type HeadersInit = Record<string, string> | [string, string][];

export class MiniHeaders {
  private m = new Map<string, string>();
  constructor(init?: HeadersInit | MiniHeaders | { forEach(f: (v: string, k: string) => void): void }) {
    if (!init) return;
    if (Array.isArray(init)) for (const [k, v] of init) this.set(k, v);
    else if (typeof (init as { forEach?: unknown }).forEach === 'function') (init as { forEach(f: (v: string, k: string) => void): void }).forEach((v, k) => this.set(k, v));
    else for (const [k, v] of Object.entries(init as Record<string, string>)) this.set(k, v);
  }
  get(k: string): string | null { return this.m.get(k.toLowerCase()) ?? null; }
  set(k: string, v: string): void { this.m.set(k.toLowerCase(), String(v)); }
  has(k: string): boolean { return this.m.has(k.toLowerCase()); }
  forEach(f: (v: string, k: string) => void): void { this.m.forEach((v, k) => f(v, k)); }
}

class Body {
  constructor(protected bodyText: string | null) {}
  async text(): Promise<string> { return this.bodyText ?? ''; }
  async json(): Promise<unknown> { return JSON.parse(this.bodyText ?? ''); }
}
export class MiniRequest extends Body {
  readonly url: string; readonly method: string; readonly headers: MiniHeaders; readonly signal: MiniAbortSignal | AbortSignal | null;
  constructor(url: string, init: Init = {}) {
    super(init.body ?? null);
    this.url = url; this.method = (init.method ?? 'GET').toUpperCase();
    this.headers = new MiniHeaders(init.headers); this.signal = init.signal ?? null;
  }
}
export class MiniResponse extends Body {
  readonly status: number; readonly ok: boolean; readonly headers: MiniHeaders;
  constructor(body: string | null = null, init: Init = {}) {
    super(body);
    this.status = init.status ?? 200; this.ok = this.status >= 200 && this.status < 300; this.headers = new MiniHeaders(init.headers);
  }
}

export class MiniAbortSignal {
  aborted = false;
  private fns = new Set<() => void>();
  addEventListener(_t: 'abort', f: () => void, _o?: { once?: boolean }): void { this.fns.add(f); }
  removeEventListener(_t: 'abort', f: () => void): void { this.fns.delete(f); }
  /** @internal */ fire(): void { if (this.aborted) return; this.aborted = true; const fs = [...this.fns]; this.fns.clear(); for (const f of fs) f(); }
}
export class MiniAbortController {
  readonly signal = new MiniAbortSignal();
  abort(): void { this.signal.fire(); }
}

export function installSyncWorkerGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  const set = (k: string, v: unknown) => { if (g[k] === undefined) Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true }); };
  set('Buffer', Buffer);
  set('Headers', MiniHeaders); set('Request', MiniRequest); set('Response', MiniResponse); set('AbortController', MiniAbortController);
}
