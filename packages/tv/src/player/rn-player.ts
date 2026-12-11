// The app's player pieces on the device: one engine (players inside it are many, by id) and the connection gate.
import { native } from '../native/sbtl-native';
import { createConnectionGate } from './connections';
import type { PlayerEngine } from './engine';
import { media3Engine } from './media3-engine';

let engine: PlayerEngine | null = null;
export const getPlayerEngine = (): PlayerEngine => (engine ??= media3Engine(native));
/** Account limits aren't stored yet (Xtream max_connections): no limit until they are. */
export const playerGate = createConnectionGate(() => null);
