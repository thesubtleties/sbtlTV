import type { Platform } from '@sbtltv/data';
import { native } from '../native/sbtl-native';
import { openRnDb } from './db';
import { rnFiles } from './files';
import { makeNet } from './net';
import { makeGunzip } from './gunzip';

export function rnPlatform(): Platform {
  const files = rnFiles(native);
  return { openDb: openRnDb, files, net: makeNet(native, files), gunzip: makeGunzip(native, files), uuid: () => native.uuid() };
}
