// Which screen a bundle gets (metro.config.js swaps App.tsx's './src/app-screen' import). The debug screen trusts a
// localhost handoff for test logins and runs stick tests, so it ships only in bundles built with SBTL_DEBUG_SCREEN=1
// (for the stick: `SBTL_DEBUG_SCREEN=1 ./gradlew :app:assembleRelease`, or start Metro with it for debug builds).
exports.appScreenFile = (env) => (env.SBTL_DEBUG_SCREEN === '1' ? 'src/app-screen.debug.ts' : 'src/app-screen.ts');
