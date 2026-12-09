// Receiving a desktop "Send a setup" (spec 2026-12-06 section 6): code, three words, preview, accept. Nothing is stored
// before accept, and the giver hears "received" only for a valid setup (the shared validator). One Receiver per session.
import { validateSetupBody, type SetupBody } from '@sbtltv/core';
import { Receiver, type ReceiveState } from '@sbtltv/mailbox/client/receive';
import { Transport, type Fetch, type PowSolver } from '@sbtltv/mailbox/client/transport';
import { EFF_WORDS } from '@sbtltv/mailbox/eff-wordlist';
import { formatCode } from '@sbtltv/mailbox/protocol/code';
import { TV_VERSION } from '../app-version';
import { applyReceived, planReceived, previewLines } from '../settings/received';
import type { SettingsStore } from '../settings/types';

export const LIVE_RELAY = 'https://relay.sbtltv.com';
/** As desktop's MAX_RECEIVED_BYTES: what a received setup may unpack to. */
export const MAX_SETUP_BYTES = 64 * 1024 * 1024;

/** Why a knock ended (expired, cancelled, update, offline, busy, broken): screens map each to their own words. */
export type FailReason = Extract<ReceiveState, { step: 'failed' }>['reason'];
export type SessionView =
  | { step: 'starting' } | { step: 'code'; code: string; expiresAt: number } | { step: 'words'; words: [string, string, string] }
  | { step: 'preview'; lines: string[] } | { step: 'applied' } | { step: 'failed'; reason: FailReason }
  /** Saving it didn't work: the setup is kept, so accept can be tried again. */
  | { step: 'apply-failed'; reason: string };
export interface ReceiveDeps {
  base: string; store: SettingsStore; fetch: Fetch;
  /** The proof-of-work search (native on the TV); the shared JS one when not given. */
  solvePow?: PowSolver;
  /** Opens the sealed drop and unpacks the setup's text (natively on the TV; see Drop.kt). Refuses what doesn't open. */
  openDrop: (sealedB64: string, key: Uint8Array, aad: Uint8Array) => Promise<string>;
  pollMs?: number;
}
export interface ReceiveSession { confirmWords(): void; accept(): Promise<void>; cancel(): Promise<void> }

function decode(text: string): SetupBody | null {
  try {
    const v: unknown = JSON.parse(text);
    // A Sync join comes the same way; the TV has no Sync yet (PR C), so it can't be read here
    if (v && typeof v === 'object' && (v as Record<string, unknown>).sbtlSync === 1) return null;
    return validateSetupBody(v);
  } catch { return null; }
}

export function startReceive(deps: ReceiveDeps, onView: (v: SessionView) => void): ReceiveSession {
  let body: SetupBody | null = null;
  let applying = false;
  const transport = new Transport({ base: deps.base, version: TV_VERSION, app: 'tv', fetch: deps.fetch, ...(deps.solvePow && { solvePow: deps.solvePow }) });
  const r = new Receiver<string>(transport, EFF_WORDS, (s: ReceiveState<string>) => {
    if (s.step === 'starting') onView({ step: 'starting' });
    else if (s.step === 'code') onView({ step: 'code', code: formatCode(s.code), expiresAt: s.expiresAt });
    else if (s.step === 'words') onView({ step: 'words', words: s.words });
    else if (s.step === 'failed') { body = null; onView({ step: 'failed', reason: s.reason }); }
    else if (s.step === 'received' && body) onView({ step: 'preview', lines: previewLines(planReceived(body, deps.store.snapshot())) });
  }, { pollMs: deps.pollMs, openDrop: deps.openDrop, accept: (text) => (body = decode(text)) !== null });
  void r.start();
  return {
    confirmWords: () => r.confirmWords(),
    // Never throws: a failed save is a view, and the setup stays for another try
    async accept() {
      const b = body;
      if (!b || applying) return;   // a second press while the first is saving does nothing
      applying = true;
      try { await applyReceived(deps.store, b); }
      catch (e) { if (body === b) onView({ step: 'apply-failed', reason: e instanceof Error ? e.message : String(e) }); return; }
      finally { applying = false; }
      if (body === b) body = null;
      onView({ step: 'applied' });
    },
    async cancel() { body = null; await r.cancel(); },
  };
}
