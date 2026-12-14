// The player's picture (Kotlin: SbtlPlayerView.kt). Codegen reads this file.
import type { CodegenTypes, ViewProps } from 'react-native';
import { codegenNativeComponent } from 'react-native';

export interface NativeProps extends ViewProps {
  /** The player this view shows (0 = none). Changing it moves the picture without restarting either player. */
  playerId?: CodegenTypes.Int32;
}
export default codegenNativeComponent<NativeProps>('SbtlPlayerView');
