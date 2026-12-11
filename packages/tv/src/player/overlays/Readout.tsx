import React from 'react';
import { StyleSheet, Text } from 'react-native';
import type { SessionView } from '../session';

/** Debug numbers (debug builds): picture, codec, dropped frames, buffer, first frame; the stream id's end, never a URL. */
export function Readout({ view }: { view: SessionView }) {
  const st = view.stats; const it = view.item;
  const line = [
    st ? `${st.w}x${st.h} ${st.codec}` : '-', st ? `dropped ${st.dropped}` : '', st ? `buf ${(st.bufferMs / 1000).toFixed(1)} s` : '',
    view.firstFrameMs !== null ? `first ${view.firstFrameMs} ms` : '',
    `CC ${(() => { const t = view.tracks.find((x) => x.type === 'text' && x.selected); return t ? (t.lang || 'on') : view.tracks.some((x) => x.type === 'text') ? 'off' : '-'; })()}`, it ? `#${it.streamId.slice(-8)}` : '', view.state,
  ].filter(Boolean).join('  ');
  return <Text style={s.t}>{line}</Text>;
}
const s = StyleSheet.create({ t: { position: 'absolute', top: 16, right: 24, maxWidth: 1100, color: '#8f8', fontSize: 13, backgroundColor: 'rgba(0,0,0,0.5)', padding: 4 } });
