const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '..');
const shared = { '@sbtltv/core': 'core', '@sbtltv/local-adapter': 'local-adapter', '@sbtltv/data': 'data' };
const config = getDefaultConfig(__dirname);
config.watchFolders = [...Object.values(shared).map((p) => path.join(root, p)), path.join(root, 'electron/src')];
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];
const { appScreenFile } = require('./screen');
config.resolver.resolveRequest = (context, name, platform) => {
  // The debug screen only when the bundle is built with SBTL_DEBUG_SCREEN=1 (screen.js).
  if (name === './src/app-screen' && context.originModulePath === path.join(__dirname, 'App.tsx')) return { type: 'sourceFile', filePath: path.join(__dirname, appScreenFile(process.env)) };
  if (shared[name]) return { type: 'sourceFile', filePath: path.join(root, shared[name], 'src/index.ts') };
  // The shared packages import their own files as './x.js' (TypeScript ESM style): those are .ts on disk.
  if (name.startsWith('.') && name.endsWith('.js')) {
    try { return context.resolveRequest(context, name.slice(0, -3) + '.ts', platform); } catch { /* fall through */ }
  }
  return context.resolveRequest(context, name, platform);
};
// react-native-workers: each worker file is bundled as its own graph.
module.exports = require('@ammarahmed/react-native-workers/metro').withWorkers(config);
