// The shim tests run the relay protocol with the TV's own global Buffer (the `buffer` package, as src/shims/globals.ts
// installs it on the device), not Node's: a Node-only Buffer feature the protocol uses then fails here as on the stick.
// 'buffer/' is the npm package (as Metro resolves 'buffer' on the device); a bare 'buffer' would be Node's own here
import { Buffer } from 'buffer/';

(globalThis as { Buffer: unknown }).Buffer = Buffer;
