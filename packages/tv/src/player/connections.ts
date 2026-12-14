// Every open asks here (spec 2026-12-10 section 1): streams open per source against the account's limit, so multiview
// can say "your account allows 2 streams" instead of failing on the provider's answer. A player holds at most one
// connection; a refused move keeps the one it had.
export interface ConnectionGate { take(sourceId: string, holder: number): boolean; free(holder: number): void; inUse(sourceId: string): number }

export function createConnectionGate(limitFor: (sourceId: string) => number | null): ConnectionGate {
  const held = new Map<number, string>();
  const inUse = (s: string) => [...held.values()].filter((x) => x === s).length;
  return {
    take(sourceId, holder) {
      const before = held.get(holder);
      held.delete(holder);
      const limit = limitFor(sourceId);
      if (limit !== null && inUse(sourceId) >= limit) { if (before !== undefined) held.set(holder, before); return false; }
      held.set(holder, sourceId); return true;
    },
    free(holder) { held.delete(holder); },
    inUse,
  };
}
