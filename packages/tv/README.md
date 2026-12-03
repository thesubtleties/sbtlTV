# sbtlTV TV app

## Install (packages/tv, outside the pnpm workspace)

```sh
npm ci --ignore-scripts && npm run patch
```

`npm run patch` applies the patches in `patches/` and fails if one doesn't apply cleanly:
- op-sqlite: finalize on close, extension loading off, no shutdown check after a worker thread was joined (that check
  aborted the app when Hermes finalized a closed database on a thread with a reused id).
- react-native-workers: compiles on Expo SDK 58, never installs Expo into workers, bundles nested workers.
After reinstalling, delete `node_modules/@op-engineering/op-sqlite/android/{.cxx,build}` if a build complains about a
stale CMake fingerprint.

Tests: `npx vitest run`, `npx tsc --noEmit`, `cd android && ./gradlew :app:testDebugUnitTest`.

## Data worker

- The UI never opens the database. `src/client/start.ts` starts the data worker and returns the client:
  `query(body)` (desktop's data requests), `subscribe(event)`, `control(msg)` (`init` with sources and settings,
  `sources`, `settings`, `deleteSource`, `shutdown`). Logins travel in `sources` and are never written by a worker.
- The data worker (`src/worker/coordinator.ts`) opens the write connection first (recovery, migrations), then the read
  connection; runs quick jobs itself and starts the sync worker (`src/worker/sync-runner.ts`) for bulk jobs, closing it
  after 3 idle minutes. Both cores run under vitest on real SQLite (`@sbtltv/data/node`).
- Failure handling: jobs that take their worker (or the app) down twice in a row are parked (desktop's two strikes,
  `job-state.sqlite` next to the data file); dead workers come back after 1-30 s; a job worker silent for 10 minutes
  is stopped; in the background the running job finishes and new ones wait; Android's low-memory signal closes job
  workers after their running job. The client restarts a dead data worker by itself.
- The debug screen ships only in bundles built with `SBTL_DEBUG_SCREEN=1`
  (`SBTL_DEBUG_SCREEN=1 ./gradlew :app:assembleRelease`, or start Metro with it; it installs as `com.sbtltv.tv.stick`);
  otherwise the app shows a placeholder, and a plain release with debug-only strings fails to build.

## Workers

- Entries live in `src/worker/`: `data-worker.ts` starts `sync-worker.ts` itself (nested). Each imports `./prelude`
  first (WHATWG `URL`, and a `fetch` that only `guardedFetch` can use: GET, one hop, `redirect: 'manual'`).
- Nothing in a worker graph imports `expo*`.
- Release builds bundle each worker into the APK (`worker-bundles.gradle`); debug builds get them from Metro.
- `@ammarahmed/react-native-workers` is pinned exactly. After any upgrade of it, React Native or op-sqlite, run the
  debug screen's Worker self-test and Worker cancel test on the stick.

---

This is a new [**React Native**](https://reactnative.dev) project, bootstrapped using [`@react-native-community/cli`](https://github.com/react-native-community/cli).

# Getting Started

> **Note**: Make sure you have completed the [Set Up Your Environment](https://reactnative.dev/docs/set-up-your-environment) guide before proceeding.

## Step 1: Start Metro

First, you will need to run **Metro**, the JavaScript build tool for React Native.

To start the Metro dev server, run the following command from the root of your React Native project:

```sh
# Using npm
npm start

# OR using Yarn
yarn start
```

## Step 2: Build and run your app

With Metro running, open a new terminal window/pane from the root of your React Native project, and use one of the following commands to build and run your Android or iOS app:

### Android

```sh
# Using npm
npm run android

# OR using Yarn
yarn android
```

### iOS

For iOS, remember to install CocoaPods dependencies (this only needs to be run on first clone or after updating native deps).

The first time you create a new project, run the Ruby bundler to install CocoaPods itself:

```sh
bundle install
```

Then, and every time you update your native dependencies, run:

```sh
bundle exec pod install
```

For more information, please visit [CocoaPods Getting Started guide](https://guides.cocoapods.org/using/getting-started.html).

```sh
# Using npm
npm run ios

# OR using Yarn
yarn ios
```

If everything is set up correctly, you should see your new app running in the Android Emulator, iOS Simulator, or your connected device.

This is one way to run your app — you can also build it directly from Android Studio or Xcode.

## Step 3: Modify your app

Now that you have successfully run the app, let's make changes!

Open `App.tsx` in your text editor of choice and make some changes. When you save, your app will automatically update and reflect these changes — this is powered by [Fast Refresh](https://reactnative.dev/docs/fast-refresh).

When you want to forcefully reload, for example to reset the state of your app, you can perform a full reload:

- **Android**: Press the <kbd>R</kbd> key twice or select **"Reload"** from the **Dev Menu**, accessed via <kbd>Ctrl</kbd> + <kbd>M</kbd> (Windows/Linux) or <kbd>Cmd ⌘</kbd> + <kbd>M</kbd> (macOS).
- **iOS**: Press <kbd>R</kbd> in iOS Simulator.

## Congratulations! :tada:

You've successfully run and modified your React Native App. :partying_face:

### Now what?

- If you want to add this new React Native code to an existing application, check out the [Integration guide](https://reactnative.dev/docs/integration-with-existing-apps).
- If you're curious to learn more about React Native, check out the [docs](https://reactnative.dev/docs/getting-started).

# Troubleshooting

If you're having issues getting the above steps to work, see the [Troubleshooting](https://reactnative.dev/docs/troubleshooting) page.

# Learn More

To learn more about React Native, take a look at the following resources:

- [React Native Website](https://reactnative.dev) - learn more about React Native.
- [Getting Started](https://reactnative.dev/docs/environment-setup) - an **overview** of React Native and how setup your environment.
- [Learn the Basics](https://reactnative.dev/docs/getting-started) - a **guided tour** of the React Native **basics**.
- [Blog](https://reactnative.dev/blog) - read the latest official React Native **Blog** posts.
- [`@facebook/react-native`](https://github.com/facebook/react-native) - the Open Source; GitHub **repository** for React Native.
