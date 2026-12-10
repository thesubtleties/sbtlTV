// The relay client's fetch inside Sync's worker: the native relay request (Relay.kt; React Native's fetch can't read
// bodies in a worker), only to the relay's own origin, the reply capped like any relay reply.
import type { Fetch } from '@sbtltv/mailbox/client/transport';

export interface NativeRelay {
  relayRequest(method: string, url: string, headersJson: string, body: string, maxBytes: number, origin: string): Promise<{ status: number; headersJson: string; text: string }>;
}
/** The largest relay reply (a list of every computer's box, base64, in JSON) with room to spare. */
const MAX_REPLY_BYTES = 16 * 1024 * 1024;

export function makeRelayFetch(n: NativeRelay, origin: string): Fetch {
  return (async (req: Request) => {
    if (req.signal?.aborted) throw new Error('aborted');
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => { headers[k] = v; });
    const body = req.method === 'GET' || req.method === 'DELETE' ? '' : await req.text();
    const r = await n.relayRequest(req.method, req.url, JSON.stringify(headers), body, MAX_REPLY_BYTES, origin);
    if (req.signal?.aborted) throw new Error('aborted');
    // No body on 204/304 (a standard Response refuses one; Transport reads none there either)
    return new Response(r.status === 204 || r.status === 304 ? null : r.text, { status: r.status, headers: JSON.parse(r.headersJson) as Record<string, string> });
  }) as unknown as Fetch;
}
