import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionError } from '../session';
import { T } from '../theme';

const say = (e: SessionError): string => {
  switch (e.kind) {
    case 'network': return "Can't reach the stream.";
    case 'http': return `The provider refused (HTTP ${e.status}).`;
    case 'limit': return 'Your account is at its stream limit.';
    case 'refused': return 'Your account allows no more streams right now.';
    case 'decoder': case 'format': return "This stream's format can't play on this TV.";
    case 'start': return "The stream didn't start.";
    default: return 'Playback stopped.';
  }
};
export function ErrorNote({ error }: { error: SessionError }) {
  return (
    <View style={s.card}>
      <Text style={s.t}>{say(error)}</Text>
      <Text style={s.hint}>OK to retry</Text>
    </View>
  );
}
/** The stream was stopped (Home): OK plays it again. */
export function StoppedNote() {
  return <View style={s.card}><Text style={s.t}>OK to play</Text></View>;
}
const s = StyleSheet.create({
  card: { position: 'absolute', alignSelf: 'center', top: '40%', padding: 24, borderRadius: T.radius, backgroundColor: T.glass },
  t: { color: T.text, fontSize: 22 }, hint: { color: T.dim, fontSize: 18, marginTop: 8 },
});
