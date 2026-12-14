import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionView } from '../session';
import { T } from '../theme';

export interface NowNext { now: string | null; next: string | null }

/** Live: the channel and what is on now and next (from the guide, when it has the channel). */
export function ChannelStrip({ view, guide }: { view: SessionView; guide: NowNext | null }) {
  return (
    <View style={s.strip}>
      <Text style={s.name} numberOfLines={1}>{view.item?.name ?? ''}</Text>
      {guide?.now ? <Text style={s.line} numberOfLines={1}>{`Now  ${guide.now}`}</Text> : null}
      {guide?.next ? <Text style={s.dim} numberOfLines={1}>{`Next  ${guide.next}`}</Text> : null}
    </View>
  );
}
const s = StyleSheet.create({
  strip: { position: 'absolute', left: 48, right: 48, bottom: 40, padding: 20, borderRadius: T.radius, backgroundColor: T.glass },
  name: { color: T.focus, fontSize: 24, marginBottom: 6 },
  line: { color: T.text, fontSize: 20 },
  dim: { color: T.dim, fontSize: 18, marginTop: 4 },
});
