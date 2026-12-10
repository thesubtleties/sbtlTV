const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '..');
const shared = { '@sbtltv/core': 'core', '@sbtltv/local-adapter': 'local-adapter', '@sbtltv/data': 'data' };
const config = getDefaultConfig(__dirname);
config.watchFolders = [...Object.values(shared).map((p) => path.join(root, p)), path.join(root, 'electron/src'), path.join(root, 'mailbox')];
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];
const { appScreenFile } = require('./screen');
config.resolver.resolveRequest = (context, name, platform) => {
  // The debug screen only when the bundle is built with SBTL_DEBUG_SCREEN=1 (screen.js).
  if (name === './src/app-screen' && context.originModulePath === path.join(__dirname, 'App.tsx')) return { type: 'sourceFile', filePath: path.join(__dirname, appScreenFile(process.env)) };
  // The relay protocol's node:crypto and node:zlib are TV shims (noble + native random bytes; native gzip); nothing else
  // on the TV uses them. The names they offer are pinned by packages/mailbox/src/client/sync-imports.test.ts.
  if (name === 'node:crypto') return { type: 'sourceFile', filePath: path.join(__dirname, 'src/shims/node-crypto.ts') };
  if (name === 'node:zlib') return { type: 'sourceFile', filePath: path.join(__dirname, 'src/shims/node-zlib.ts') };
  // @sbtltv/mailbox/<path> -> packages/mailbox/src/<path>.ts (the TV imports single files, never the indexes).
  if (name === '@sbtltv/mailbox/eff-wordlist') return { type: 'sourceFile', filePath: path.join(root, 'mailbox/src/protocol/eff-wordlist.ts') };
  if (name.startsWith('@sbtltv/mailbox/')) return { type: 'sourceFile', filePath: path.join(root, 'mailbox/src', `${name.slice('@sbtltv/mailbox/'.length)}.ts`) };
  if (shared[name]) return { type: 'sourceFile', filePath: path.join(root, shared[name], 'src/index.ts') };
  // The shared packages import their own files as './x.js' (TypeScript ESM style): those are .ts on disk.
  if (name.startsWith('.') && name.endsWith('.js')) {
    try { return context.resolveRequest(context, name.slice(0, -3) + '.ts', platform); } catch { /* fall through */ }
  }
  return context.resolveRequest(context, name, platform);
};
// react-native-workers: each worker file is bundled as its own graph.
module.exports = require('@ammarahmed/react-native-workers/metro').withWorkers(config);
