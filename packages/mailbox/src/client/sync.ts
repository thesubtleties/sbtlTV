// packages/mailbox/src/client/sync.ts
/** Sync's side of the relay: one sealed box per computer in a group the relay can't read. */
import { MAX_BOX_BYTES, MAX_COMPUTERS } from '../protocol/sync.js';
import { decodeB64 } from '../protocol/pairing.js';
import type { EpochRes, ListRes, PutBoxRes, RekeyRes } from '../protocol/messages.js';
import { MailboxError, type Transport } from './transport.js';

/** Biggest list reply: every computer's box as base64 inside JSON. */
const MAX_LIST_CHARS = Math.ceil(MAX_COMPUTERS * MAX_BOX_BYTES * 4 / 3) + 64 * 1024;
const notFound = (e: unknown) => e instanceof MailboxError && e.code === 'not-found';
const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** Standard base64 text, or a bad-request error (as decodeB64 refuses it). */
function b64Text(v: unknown): string {
  if (typeof v !== 'string' || !B64.test(v)) throw new MailboxError('bad-request');
  return v;
}

export class SyncClient {
  constructor(private t: Transport, private groupId: string) {}
  private path(rest: string) { return `/v1/groups/${this.groupId}${rest}`; }

  /** A sealed box as standard base64 (what the codec gives; the relay checks it and its size). */
  async push(deviceId: string, sealedB64: string): Promise<number> {
    const res = await this.t.post<PutBoxRes>(this.path(`/boxes/${deviceId}`), { sealed: sealedB64 }, true, 'PUT');
    if (!res || !Number.isSafeInteger(res.seq)) throw new MailboxError('bad-request');
    return res.seq;
  }

  async list(since: number) {
    let res: ListRes;
    try { res = await this.t.get<ListRes>(this.path(`/boxes?since=${since}`), MAX_LIST_CHARS); } catch (e) { if (notFound(e)) return null; throw e; }
    if ('moved' in res && res.moved) return { moved: true as const, waiting: Number(res.waiting) || 0 };
    const l = res as Extract<ListRes, { seq: number }>;
    return {
      moved: false as const, seq: l.seq, epoch: String(l.epoch),
      computers: l.computers.map((c) => ({ id: String(c.id), seq: Number(c.seq) })),
      // Boxes stay base64 text for the codec to open (the TV opens them natively); only the form is checked here
      boxes: l.boxes.map((b) => ({ id: String(b.id), seq: Number(b.seq), sealed: b64Text(b.sealed) })),
    };
  }

  async leave(deviceId: string): Promise<void> {
    try { await this.t.del(this.path(`/boxes/${deviceId}`)); } catch (e) { if (!notFound(e)) throw e; }
  }

  /** Each remaining computer's sealed new key, with the hash of the proof it gives once it opened it. */
  async rekey(keys: Map<string, { sealed: Buffer; ackHash: Buffer }>): Promise<void> {
    await this.t.post(this.path('/rekey'), { keys: Object.fromEntries([...keys].map(([d, k]) => [d, { sealed: k.sealed.toString('base64'), ack: k.ackHash.toString('base64') }])) }, true);
  }

  /** This computer opened its new key: the proof counts it as picked up (fetching alone doesn't). */
  async ackRekey(deviceId: string, proof: Buffer): Promise<void> {
    await this.t.post(this.path(`/rekey/${deviceId}/ack`), { proof: proof.toString('base64') }, false);
  }

  /** The relay database's id (see the sync engine: "deleted" vs "the relay lost its data"). */
  async epoch(): Promise<string> {
    const r = await this.t.get<EpochRes>('/v1/sync/epoch');
    if (typeof r.epoch !== 'string' || !/^[0-9a-f]{32}$/.test(r.epoch)) throw new MailboxError('bad-request');
    return r.epoch;
  }

  async fetchRekey(deviceId: string): Promise<Buffer | null> {
    try { return decodeB64((await this.t.get<RekeyRes>(this.path(`/rekey/${deviceId}`))).sealed); } catch (e) { if (notFound(e)) return null; throw e; }
  }
}
