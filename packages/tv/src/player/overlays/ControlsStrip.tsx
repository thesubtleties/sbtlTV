import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionView } from '../session';
import { clock, T } from '../theme';

const lang = (view: SessionView, type: 'audio' | 'text') => {
  const t = view.tracks.find((x) => x.type === type && x.selected);
  return t ? (t.lang || t.label || 'on').toUpperCase() : type === 'text' ? 'OFF' : '-';
};

/** VOD controls: seek back, play/pause, seek forward, audio, captions; a seek bar with position and duration. */
export function ControlsStrip({ view, focus }: { view: SessionView; focus: number }) {
  const labels = ['-10 s', view.state === 'playing' ? 'Pause' : 'Play', '+10 s', `Audio ${lang(view, 'audio')}`, `CC ${lang(view, 'text')}`];
  const frac = view.durS ? Math.min(1, view.posS / view.durS) : 0;
  return (
    <View style={s.strip}>
      <Text style={s.title} numberOfLines={1}>{view.item?.name ?? ''}</Text>
      <View style={s.bar}><View style={[s.fill, { width: `${frac * 100}%` }]} /></View>
      <View style={s.row}>
        {labels.map((l, i) => <Text key={i} style={[s.pill, i === focus && s.pillOn]}>{l}</Text>)}
        <Text style={s.time}>{`${clock(view.posS)} / ${clock(view.durS)}`}</Text>
      </View>
    </View>
  );
}
const s = StyleSheet.create({
  strip: { position: 'absolute', left: 48, right: 48, bottom: 40, padding: 20, borderRadius: T.radius, backgroundColor: T.glass },
  title: { color: T.text, fontSize: 22, marginBottom: 12 },
  bar: { height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.2)', marginBottom: 14 },
  fill: { height: 6, borderRadius: 3, backgroundColor: T.focus },
  row: { flexDirection: 'row', alignItems: 'center' },
  pill: { color: T.text, fontSize: 18, paddingVertical: 8, paddingHorizontal: 16, marginRight: 12, borderRadius: 10, borderWidth: 2, borderColor: 'transparent' },
  pillOn: { borderColor: T.focus },
  time: { color: T.dim, fontSize: 18, marginLeft: 'auto' },
});
