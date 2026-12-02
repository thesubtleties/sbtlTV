import type { Platform } from '@sbtltv/data';
import { native } from '../native/sbtl-native';
import { openOpDb } from './db';
import { rnFiles } from './files';
import { makeNet } from './net';
import { makeGunzip } from './gunzip';

export function rnPlatform(): Platform {
  const files = rnFiles(native);
  return { openDb: openOpDb, files, net: makeNet(native, files), gunzip: makeGunzip(native, files), uuid: () => native.uuid() };
}
