// The data worker. C1 shape (proofs only); Task 5 of C2 adds the coordinator.
import './prelude';   // must stay first
import { runProof } from './proofs';
import type { FromData, ToData } from './protocol';

declare const self: { onmessage: ((e: { data: ToData }) => void) | null; postMessage(v: FromData): void };

self.onmessage = (e) => {
  const m = e.data;
  if (m.t === 'ctl' && m.msg.type === 'debug-proof') void runProof(m.msg.cmd, (reply) => self.postMessage({ t: 'ctl', reply: { type: 'debug-proof', reply } }));
};
