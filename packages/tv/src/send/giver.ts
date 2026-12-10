// The TV as giver (spec 2026-12-06 section 8; several sticks in one home): "Send a setup" and "Add a computer", both
// through the shared Sender, as desktop's mailbox-ipc. The payload is dropped from memory once handed over.
import { Sender, type SendState } from '@sbtltv/mailbox/client/send';
import { Transport, type Fetch, type PowSolver } from '@sbtltv/mailbox/client/transport';
import { fitsInDrop, packJoin, packSetupText, type JoinPayload } from '@sbtltv/mailbox/protocol/drop';
import { EFF_WORDS } from '@sbtltv/mailbox/eff-wordlist';
import { TV_VERSION } from '../app-version';
import { buildTvSetup, type SetupSourceStore, type TvSendPart } from './body';

export interface GiveDeps {
  base: string; fetch: Fetch; store: SetupSourceStore; log: (m: string) => void;
  /** The proof-of-work search (native on the TV); the shared JS one when not given. */
  solvePow?: PowSolver;
  /** Tests: the relay's level from the start, and a fast poll. */
  bits?: number; pollMs?: number;
}
export interface GiveSession { confirmWords(): void; cancel(): Promise<void> }

function give(d: GiveDeps, code: string, payload: Buffer, onView: (v: SendState) => void, hooks: { received?(): void; ended?(): void } = {}): GiveSession {
  let pending: Buffer | null = payload;
  const t = new Transport({ base: d.base, version: TV_VERSION, app: 'tv', fetch: d.fetch, ...(d.solvePow && { solvePow: d.solvePow }), ...(d.bits !== undefined && { bits: d.bits }) });
  const s: Sender = new Sender(t, EFF_WORDS, (st) => {
    if (st.step === 'received') { d.log('Relay: picked up'); hooks.received?.(); }
    else if (st.step === 'failed') { pending = null; d.log(`Relay: give ended (${st.reason})`); hooks.ended?.(); }
    onView(st);
  }, { pollMs: d.pollMs, log: d.log });
  void s.ring(code);   // runs the whole knock: never awaited here
  return {
    confirmWords() {
      if (!pending || s.state.step !== 'words') return;
      const p = pending; pending = null;
      void s.confirm(p);
    },
    async cancel() { pending = null; await s.cancel(); hooks.ended?.(); },
  };
}

/** Sends this TV's picked parts. Over the drop limit it never rings (a TV's setup stays well under it). */
export function giveSetup(d: GiveDeps, code: string, parts: TvSendPart[], onView: (v: SendState) => void): GiveSession {
  const packed = packSetupText(JSON.stringify(buildTvSetup(d.store, parts, new Date().toISOString())));
  if (!fitsInDrop(packed)) { onView({ step: 'failed', reason: 'too-big' }); return { confirmWords() {}, async cancel() {} }; }
  return give(d, code, packed, onView);
}

/** "Add a computer": the group's key and computers. Picked up: the engine waits for the new box; ended before: the
 *  pending group is forgotten (the engine keeps it if someone already joined). */
export async function giveJoin(d: GiveDeps & { sync: { joinPayload(): Promise<JoinPayload>; engine: { giverSent(): void; abandonPending(): void } } }, code: string, onView: (v: SendState) => void): Promise<GiveSession> {
  const packed = packJoin(await d.sync.joinPayload());
  let picked = false;
  return give(d, code, packed, onView, {
    received: () => { picked = true; d.sync.engine.giverSent(); },
    ended: () => { if (!picked) d.sync.engine.abandonPending(); },
  });
}
