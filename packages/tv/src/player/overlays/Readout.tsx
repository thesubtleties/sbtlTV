import React from 'react';
import { StyleSheet, Text } from 'react-native';
import type { SessionView } from '../session';

/** Debug numbers (debug builds): picture, codec, dropped frames, buffer, first frame; source and stream id, never a URL. */
export function Readout({ view }: { view: SessionView }) {
  const st = view.stats; const it = view.item;
  const line = [
    st ? `${st.w}x${st.h} ${st.codec}` : '-', st ? `dropped ${st.dropped}` : '', st ? `buf ${(st.bufferMs / 1000).toFixed(1)} s` : '',
    view.firstFrameMs !== null ? `first ${view.firstFrameMs} ms` : '', it ? `${it.sourceId}/${it.streamId}` : '', view.state,
  ].filter(Boolean).join('  ');
  return <Text style={s.t}>{line}</Text>;
}
const s = StyleSheet.create({ t: { position: 'absolute', top: 16, right: 24, color: '#8f8', fontSize: 13, backgroundColor: 'rgba(0,0,0,0.5)', padding: 4 } });
