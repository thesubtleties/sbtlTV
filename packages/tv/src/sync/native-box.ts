// Sync's boxes on the TV: sealed and opened natively (SyncBox.kt), so a large box never crosses into JS as bytes or as
// base64 that JS decodes (on the stick a 2 MB box took ~12 s of the JS thread that way). Small inputs (key, additional
// data) go across as base64; the box's JSON as text.
import { Buffer } from 'buffer';
import { MAX_PLAIN_BYTES, boxAadText, type BoxCodec } from '@sbtltv/mailbox/protocol/sync';

export interface NativeBox {
  openBoxSync(sealedB64: string, keyB64: string, aadB64: string, maxBytes: number): string;
  sealBoxSync(plain: string, keyB64: string, aadB64: string): string;
}

export function nativeBoxCodec(n: NativeBox): BoxCodec {
  const aad = (groupId: string, deviceId: string) => Buffer.from(boxAadText(groupId, deviceId), 'utf8').toString('base64');
  return {
    seal: (k, g, d, plain) => n.sealBoxSync(plain, k.toString('base64'), aad(g, d)),
    open: (k, g, d, sealed) => n.openBoxSync(sealed, k.toString('base64'), aad(g, d), MAX_PLAIN_BYTES),
  };
}
