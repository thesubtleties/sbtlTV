import { afterEach, describe, expect, it } from 'vitest';
import { installSyncWorkerGlobals, MiniAbortController, MiniRequest, MiniResponse } from './tvsync-globals';

const names = ['Request', 'Response', 'Headers', 'AbortController', 'Buffer'] as const;
const saved = Object.fromEntries(names.map((n) => [n, (globalThis as Record<string, unknown>)[n]]));
afterEach(() => { for (const n of names) Object.defineProperty(globalThis, n, { value: saved[n], writable: true, configurable: true }); });

describe("Sync worker globals (a worker runtime has no fetch classes)", () => {
  it('installs Request/Response/Headers/AbortController only where missing', () => {
    for (const n of names) Object.defineProperty(globalThis, n, { value: undefined, writable: true, configurable: true });
    installSyncWorkerGlobals();
    const r = new Request('http://relay/x', { method: 'PUT', headers: { a: '1' }, body: '{}' });
    expect([r.method, r.headers.get('a')]).toEqual(['PUT', '1']);
    expect(new Response('t', { status: 201 }).status).toBe(201);
    expect(typeof new AbortController().signal.addEventListener).toBe('function');
    expect(typeof (globalThis as { Buffer?: { from?: unknown } }).Buffer?.from).toBe('function');   // the relay code's global Buffer
    const mine = (globalThis as Record<string, unknown>).Request;
    installSyncWorkerGlobals();
    expect((globalThis as Record<string, unknown>).Request).toBe(mine);   // kept when present
  });

  it('the abort controller fires each listener once, and late listeners see aborted', () => {
    const c = new MiniAbortController(); let n = 0;
    const f = () => { n++; };
    c.signal.addEventListener('abort', f, { once: true });
    c.abort(); c.abort();
    expect([n, c.signal.aborted]).toEqual([1, true]);
    c.signal.removeEventListener('abort', f);
  });
  it('a global already there is kept; header names any case; the method upper-case; ok only for 2xx', () => {
    class Sentinel {}
    for (const n of names) Object.defineProperty(globalThis, n, { value: undefined, writable: true, configurable: true });
    Object.defineProperty(globalThis, 'Request', { value: Sentinel, writable: true, configurable: true });
    installSyncWorkerGlobals();
    expect((globalThis as Record<string, unknown>).Request).toBe(Sentinel);
    const r = new MiniRequest('http://x', { method: 'put', headers: { 'Content-Type': 'a' } });
    expect([r.method, r.headers.get('content-type')]).toEqual(['PUT', 'a']);
    expect([new MiniResponse('', { status: 299 }).ok, new MiniResponse('', { status: 300 }).ok]).toEqual([true, false]);
  });
});
