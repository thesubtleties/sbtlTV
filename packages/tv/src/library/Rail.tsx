import React, { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { VOD_LETTERS, type VodLetter, type VodLetterCount } from '@sbtltv/core';

// The right-side letter rail (looks like desktop's AlphabetRail): # A-Z, current letter highlighted, letters without
// titles dimmed, the total count under it.
export const Rail = memo(function Rail({ letters, current, focused, total }: { letters: VodLetterCount[]; current: VodLetter; focused: boolean; total: number }) {
  const has = new Set(letters.map((l) => l.letter));
  return (
    <View style={s.rail}>
      {VOD_LETTERS.map((l) => (
        <Text key={l} style={[s.l, !has.has(l) && s.dim, l === current && (focused ? s.focus : s.cur)]}>{l}</Text>
      ))}
      <Text style={s.count}>{total >= 1000 ? `${Math.round(total / 100) / 10}k` : total}</Text>
    </View>
  );
});
const s = StyleSheet.create({
  rail: { position: 'absolute', right: 12, top: 72, bottom: 24, width: 28, alignItems: 'center', justifyContent: 'space-between' },
  l: { color: '#9aa', fontSize: 13, lineHeight: 15 }, dim: { color: '#334' }, cur: { color: '#0cc', fontWeight: 'bold', fontSize: 16 },
  focus: { color: '#000', backgroundColor: '#0cc', borderRadius: 4, paddingHorizontal: 4, fontWeight: 'bold', fontSize: 16 },
  count: { color: '#667', fontSize: 11, marginTop: 6 },
});
