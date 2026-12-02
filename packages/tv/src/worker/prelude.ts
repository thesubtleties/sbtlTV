// FIRST import of every worker entry (the workers babel plugin hoists its own helper import above it, which reads
// neither URL nor fetch). Shared modules read URL and fetch only at call time.
import { NativeModules } from 'react-native';
import { native } from '../native/sbtl-native';
import { installWorkerGlobals } from './globals';

declare const __DEV__: boolean;
// Debug builds: the Metro origin the app's own bundle came from (where nested worker bundles are fetched).
function metroOrigin(): string | null {
  if (!__DEV__) return null;
  const sc = (NativeModules as { SourceCode?: { getConstants?: () => { scriptURL?: string }; scriptURL?: string } }).SourceCode;
  const url = sc?.getConstants?.().scriptURL ?? sc?.scriptURL;
  const m = url?.match(/^(https?:\/\/[^/]+)/);
  return m ? m[1] : null;
}
installWorkerGlobals(native, metroOrigin());
