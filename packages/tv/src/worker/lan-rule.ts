// The LAN setting for this runtime: the worker fetch's own check and local-adapter's guard read the same value.
import { checkProviderUrl, type DataSettings } from '@sbtltv/core';
import { setUrlGuard } from '@sbtltv/local-adapter';
import { setWorkerAllowLan } from './globals';

export function applyLanRule(s: DataSettings): void {
  setWorkerAllowLan(s.allowLanSources);
  setUrlGuard((url) => checkProviderUrl(url, s.allowLanSources));
}
