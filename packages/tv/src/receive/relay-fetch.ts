// The relay client's fetch on the TV: React Native's global fetch. The relay client types requests and replies by the
// Request/Response constructors, and the TV's typecheck has two declarations of those (React Native's and Node's,
// via the tests); at runtime they are one and the same, so this is the one place the two types meet.
import type { Fetch } from '@sbtltv/mailbox/client/transport';

export const relayFetch: Fetch = (req) => fetch(req as unknown as Request) as unknown as ReturnType<Fetch>;
