import React from 'react';
import type { ViewStyle } from 'react-native';
import NativePlayerView from '../../specs/SbtlPlayerViewNativeComponent';

/** One player's picture. Video draws on a SurfaceView; RN views placed after this one draw over it. */
export function PlayerView({ playerId, style }: { playerId: number; style?: ViewStyle }) {
  return <NativePlayerView playerId={playerId} style={style} />;
}
