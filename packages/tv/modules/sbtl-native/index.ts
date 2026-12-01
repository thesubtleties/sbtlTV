import { requireNativeModule } from 'expo';
export interface FetchResult { status: number; statusText: string; location: string | null; bytes: number }
export interface SbtlNativeModule {
  hello(): string;
  /** One hop. decoded=false: identity + no-cache download; decoded=true: fetch's request (gzip asked for and decoded). */
  fetchToFile(url: string, dest: string, maxBytes: number, decoded: boolean): Promise<FetchResult>;
  gunzipFile(src: string, dest: string, maxBytes: number): Promise<void>;
  sha256File(path: string): Promise<string>;
  renameFile(from: string, to: string): Promise<void>;
  memoryInfo(): { pssKb: number; rssKb: number; freeDiskBytes: number };
}
export default requireNativeModule<SbtlNativeModule>('SbtlNative');
