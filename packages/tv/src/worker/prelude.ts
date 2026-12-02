// FIRST import of every worker entry: shared code reads URL and fetch at call time, but some modules build URLs at
// import time, so the globals must exist before any of them loads.
import { native } from '../native/sbtl-native';
import { installWorkerGlobals } from './globals';
installWorkerGlobals(native);
