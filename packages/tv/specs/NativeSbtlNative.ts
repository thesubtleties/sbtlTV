// The sbtl-native TurboModule (Kotlin: android/app/src/main/java/com/sbtltv/sbtlnative/SbtlNativeModule.kt).
// Codegen reads this file: object types stay inline, nulls are encoded ('' / done flags) and adapted in src/native.
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  dirs(): { document: string; cache: string };
  exists(path: string): boolean;
  list(dir: string): Array<string>;
  size(path: string): number;
  remove(path: string): void;
  mkdirs(path: string): void;
  writeText(path: string, text: string): void;
  readHead(path: string, bytes: number): string;
  uuid(): string;
  memoryInfo(): { pssKb: number; rssKb: number; freeDiskBytes: number };
  removeAsync(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  openText(path: string, chunkBytes: number): Promise<number>;
  readText(id: number): Promise<{ text: string; done: boolean }>;
  closeText(id: number): Promise<void>;
  fetchToFile(url: string, dest: string, maxBytes: number, decoded: boolean): Promise<{ status: number; statusText: string; location: string; bytes: number }>;
  fetchText(url: string, maxBytes: number): Promise<{ status: number; statusText: string; location: string; text: string }>;
  gunzipFile(src: string, dest: string, maxBytes: number): Promise<void>;
  sha256File(path: string): Promise<string>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('SbtlNative');
