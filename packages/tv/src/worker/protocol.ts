// C1 only: the proof's messages. C2 replaces them with @sbtltv/core's DataRequest / DataReply / ControlMessage.
import type { SelfTestResult } from '../selftest/runner';
export type { SelfTestResult };
export type ProofRequest = { cmd: 'selftest' } | { cmd: 'cancel-test' };
export type ProofReply =
  | { runtime: 'data' | 'sync'; results: SelfTestResult[] }
  | { runtime: 'sync'; cancel: { ok: boolean; detail: string } }
  | { error: string };
export type ProbeReply = { probe: string };
