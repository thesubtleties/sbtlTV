// packages/mailbox/src/protocol/drop.ts
/**
 * What a knock carries: a setup (gzip of its JSON text) or a join to someone's Sync. Shared by every app that gives or
 * receives (desktop main; the TV, where node:crypto and node:zlib are shims). Pure apart from random padding.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { gzipSync } from 'node:zlib';

/** The relay's drop limit (MAX_DROP_BYTES, 2 MB sealed) minus what sealing adds (nonce 12 + tag 16). */
export const DROP_LIMIT_BYTES = 2 * 1024 * 1024;
const SEAL_OVERHEAD = 28;

/** Checked before ringing, so nobody reads out a code and matches words for a send that can't go. */
export function fitsInDrop(packed: Uint8Array): boolean {
  return packed.length + SEAL_OVERHEAD <= DROP_LIMIT_BYTES;
}

export function packSetupText(json: string): Buffer {
  return gzipSync(Buffer.from(json));
}

/** A join to someone's sync, carried by the knock instead of a setup: their group key and computer names. */
export interface JoinPayload { key: string; computers: { id: string; name: string }[] }

/**
 * Padded with 1.5-6 KB of random filler (it doesn't compress): sealed, a join is then the size of a
 * small setup, so the relay can't tell "Add a computer" from "Send a setup" by size.
 */
export function packJoin(j: JoinPayload): Buffer {
  const pad = randomBytes(1500 + randomInt(0, 3000)).toString('base64');
  return gzipSync(Buffer.from(JSON.stringify({ sbtlSync: 1, key: j.key, computers: j.computers, pad })));
}

/** A drop's JSON value as a join (checked), or null when it isn't one. Throws for a join that is malformed. */
export function parseJoin(v: unknown): JoinPayload | null {
  if (!v || typeof v !== 'object' || (v as Record<string, unknown>).sbtlSync !== 1) return null;
  const o = v as Record<string, unknown>;
  const key = o.key;
  if (typeof key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key, 'base64').length !== 32) throw new Error('invalid: join key');
  if (!Array.isArray(o.computers) || o.computers.length < 1 || o.computers.length > 10) throw new Error('invalid: join computers');
  const computers = o.computers.map((c: unknown) => {
    const x = c as Record<string, unknown> | null;
    if (!x || typeof x.id !== 'string' || !/^[0-9a-f]{32}$/.test(x.id) || typeof x.name !== 'string' || !x.name || x.name.length > 60) throw new Error('invalid: join computer');
    return { id: x.id, name: x.name };
  });
  return { key, computers };
}
