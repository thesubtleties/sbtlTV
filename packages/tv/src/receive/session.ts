// Receiving a desktop "Send a setup" or a Sync join ("Add a computer"; spec 2026-12-06 sections 6 and 8): code, three
// words, preview, accept. Nothing is stored or joined before accept, and the giver hears "received" only for a valid
// setup (the shared validator) or join. One Receiver per session.
import { validateSetupBody, type SetupBody } from '@sbtltv/core';
import { parseJoin, type JoinPayload } from '@sbtltv/mailbox/protocol/drop';
import { DEFAULT_PARTS, KeyringUnavailable, type Parts } from '@sbtltv/mailbox/client/sync-store';
import type { SyncView } from '@sbtltv/mailbox/client/sync-engine';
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
  /** Sync on this TV: without it a join is refused. activateJoin leaves a current group first (the engine does). */
  sync?: { view(): Pick<SyncView, 'status'>; activateJoin(j: JoinPayload): Promise<void> };
  pollMs?: number;
}
export interface ReceiveSession { confirmWords(): void; accept(): Promise<void>; cancel(): Promise<void> }

type Received = { kind: 'setup'; body: SetupBody } | { kind: 'join'; join: JoinPayload };
function decode(text: string, canJoin: boolean): Received | null {
  try {
    const v: unknown = JSON.parse(text);
    const join = parseJoin(v);
    if (join) return canJoin ? { kind: 'join', join } : null;
    return { kind: 'setup', body: validateSetupBody(v) };
  } catch { return null; }
}

const PART_ORDER: (keyof Parts)[] = ['watchlist', 'progress', 'favorites', 'settings'];
/** What joining brings: the group's computers and the parts this TV starts with (desktop's defaults). */
function joinLines(j: JoinPayload, status: SyncView['status']): string[] {
  const lines = [`Join Sync with: ${j.computers.map((c) => c.name).join(', ')} (${PART_ORDER.filter((p) => DEFAULT_PARTS[p]).join(', ')})`];
  if (status === 'active' || status === 'pending') lines.push('Leaves the current Sync group');
  return lines;
}

export function startReceive(deps: ReceiveDeps, onView: (v: SessionView) => void): ReceiveSession {
  const sync = deps.sync;   // a join is read only when there is one (decode), so the join paths have it
  let body: Received | null = null;
  let applying = false;
  const transport = new Transport({ base: deps.base, version: TV_VERSION, app: 'tv', fetch: deps.fetch, ...(deps.solvePow && { solvePow: deps.solvePow }) });
  const r = new Receiver<string>(transport, EFF_WORDS, (s: ReceiveState<string>) => {
    if (s.step === 'starting') onView({ step: 'starting' });
    else if (s.step === 'code') onView({ step: 'code', code: formatCode(s.code), expiresAt: s.expiresAt });
    else if (s.step === 'words') onView({ step: 'words', words: s.words });
    else if (s.step === 'failed') { body = null; onView({ step: 'failed', reason: s.reason }); }
    else if (s.step === 'received' && body) {
      onView({ step: 'preview', lines: body.kind === 'join' && sync ? joinLines(body.join, sync.view().status) : body.kind === 'setup' ? previewLines(planReceived(body.body, deps.store.snapshot())) : [] });
    }
  }, { pollMs: deps.pollMs, openDrop: deps.openDrop, accept: (text) => (body = decode(text, !!deps.sync)) !== null });
  void r.start();
  return {
    confirmWords: () => r.confirmWords(),
    // Never throws: a failed save is a view, and the setup stays for another try
    async accept() {
      const b = body;
      if (!b || applying) return;   // a second press while the first is saving does nothing
      applying = true;
      try {
        if (b.kind === 'join') { if (!sync) throw new Error('no Sync'); await sync.activateJoin(b.join); }
        else await applyReceived(deps.store, b.body);
      } catch (e) {
        const reason = b.kind === 'join' ? (e instanceof KeyringUnavailable ? "Sync needs the TV's secure storage" : "Couldn't reach the sbtlTV relay") : e instanceof Error ? e.message : String(e);
        if (body === b) onView({ step: 'apply-failed', reason });
        return;
      }
      finally { applying = false; }
      if (body === b) body = null;
      onView({ step: 'applied' });
    },
    async cancel() { body = null; await r.cancel(); },
  };
}
