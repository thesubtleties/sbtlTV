import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { fitsInDrop, packJoin, packSetupText, parseJoin } from './drop.js';

const key = Buffer.alloc(32, 7).toString('base64');
const j = { key, computers: [{ id: 'a'.repeat(32), name: 'Mac' }] };

describe('drop payloads', () => {
  it('a join packs padded, and parses back', () => {
    const packed = packJoin(j);
    const v = JSON.parse(gunzipSync(packed).toString('utf8'));
    expect(v.sbtlSync).toBe(1);
    expect(v.pad.length).toBeGreaterThanOrEqual(2000);
    expect(parseJoin(v)).toEqual(j);
    expect(fitsInDrop(packed)).toBe(true);
  });

  it('not a join: null; a broken join: refused', () => {
    expect(parseJoin({ app: 'sbtlTV' })).toBeNull();
    expect(parseJoin(null)).toBeNull();
    expect(() => parseJoin({ sbtlSync: 1, key: 'short', computers: j.computers })).toThrow('invalid: join key');
    expect(() => parseJoin({ sbtlSync: 1, key, computers: [] })).toThrow('invalid: join computers');
    expect(() => parseJoin({ sbtlSync: 1, key, computers: Array.from({ length: 11 }, () => j.computers[0]) })).toThrow('invalid: join computers');
    expect(() => parseJoin({ sbtlSync: 1, key, computers: [{ id: 'x', name: 'Mac' }] })).toThrow('invalid: join computer');
    expect(() => parseJoin({ sbtlSync: 1, key, computers: [{ id: 'a'.repeat(32), name: 'x'.repeat(61) }] })).toThrow('invalid: join computer');
  });

  it('a join is read strictly: lowercase hex ids, a name, only known fields, version 1, standard base64', () => {
    const one = (c: object) => ({ sbtlSync: 1, key, computers: [c] });
    expect(() => parseJoin(one({ id: 'A'.repeat(32), name: 'Mac' }))).toThrow('invalid: join computer');
    expect(() => parseJoin(one({ id: 'g'.repeat(32), name: 'Mac' }))).toThrow('invalid: join computer');
    expect(() => parseJoin(one({ id: 'a'.repeat(32), name: '' }))).toThrow('invalid: join computer');
    expect(parseJoin({ ...one({ id: 'a'.repeat(32), name: 'Mac', extra: 1 }), pad: 'x', more: true })).toEqual(j);
    expect(parseJoin({ sbtlSync: 2, key, computers: j.computers })).toBeNull();
    expect(() => parseJoin({ sbtlSync: 1, key: key.replace(/.$/, '').replace(/^./, '-') + '=', computers: j.computers })).toThrow('invalid: join key');
  });

  it('a setup packs as gzip of its text', () => {
    expect(gunzipSync(packSetupText('{"app":"sbtlTV"}')).toString('utf8')).toBe('{"app":"sbtlTV"}');
  });

  it('the drop limit counts what sealing adds', () => {
    expect(fitsInDrop(new Uint8Array(2 * 1024 * 1024 - 28))).toBe(true);
    expect(fitsInDrop(new Uint8Array(2 * 1024 * 1024 - 27))).toBe(false);
  });
});
