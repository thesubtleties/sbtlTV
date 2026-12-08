// Buffer for the shared relay code, which uses Node's global Buffer. The first import in index.js.
import { Buffer } from 'buffer';

const g = globalThis as { Buffer?: unknown };
if (!g.Buffer) g.Buffer = Buffer;
