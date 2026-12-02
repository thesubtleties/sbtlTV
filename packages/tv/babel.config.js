module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // react-native-workers: rewrites new Worker('./x') to a project-relative id that matches the release bundle name.
  plugins: [require.resolve('@ammarahmed/react-native-workers/plugin')],
};
