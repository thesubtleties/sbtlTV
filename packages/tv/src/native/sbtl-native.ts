import NativeSbtlNative from '../../specs/NativeSbtlNative';
import { wrapNative } from './wrap';
export type { FetchResult, TextFetch, SbtlNative } from './wrap';
export const native = wrapNative(NativeSbtlNative);
