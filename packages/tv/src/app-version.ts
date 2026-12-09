// The TV's own release number (separate from desktop): sent to the relay with x-sbtltv-app: tv. One place: package.json.
import pkg from '../package.json';

export const TV_VERSION: string = pkg.version;
