import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Playable } from '../session';
import { T } from '../theme';

const ROWS = 9;
/** The guide's stand-in: a full-screen translucent panel with a list that scrolls by remote (spec section 3). */
export function DimPanel({ items, focus }: { items: Playable[]; focus: number }) {
  const start = Math.max(0, Math.min(focus - Math.floor(ROWS / 2), items.length - ROWS));
  return (
    <View style={s.panel}>
      {items.slice(start, start + ROWS).map((p, i) => (
        <Text key={`${p.sourceId}/${p.streamId}`} style={[s.row, start + i === focus && s.rowOn]} numberOfLines={1}>{p.name}</Text>
      ))}
    </View>
  );
}
const s = StyleSheet.create({
  panel: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, overflow: 'hidden', margin: 40, padding: 28, borderRadius: T.radius, backgroundColor: T.panel },
  row: { color: T.text, fontSize: 22, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 10 },
  rowOn: { backgroundColor: 'rgba(0, 204, 204, 0.25)', color: T.focus },
});
