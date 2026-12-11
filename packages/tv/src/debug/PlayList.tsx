// DEBUG ONLY: a plain list to start the player from (Live channels, one series' episodes) until real screens exist.
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { useRemoteKeys } from '../library/keys';
import type { Playable } from '../player/session';

const ROWS = 16;
export function PlayList({ title, items, onPick, onExit }: { title: string; items: Playable[]; onPick: (p: Playable) => void; onExit: () => void }) {
  const [at, setAt] = useState(0);
  useRemoteKeys((p) => {
    if (p.key === 'back') onExit();
    else if (p.key === 'up') setAt((i) => Math.max(0, i - 1));
    else if (p.key === 'down') setAt((i) => Math.min(items.length - 1, i + 1));
    else if (p.key === 'ok' && items[at]) onPick(items[at]);
  });
  const start = Math.max(0, Math.min(at - Math.floor(ROWS / 2), items.length - ROWS));
  return (
    <View style={{ flex: 1, backgroundColor: '#000', padding: 40 }}>
      <Text style={{ color: '#0cc', fontSize: 26, marginBottom: 12 }}>{`${title}  `}<Text style={{ color: '#667', fontSize: 16 }}>{`${at + 1} / ${items.length}`}</Text></Text>
      {items.length === 0 ? <Text style={{ color: '#fff', fontSize: 18 }}>Nothing here yet.</Text> : null}
      {items.slice(start, start + ROWS).map((p, i) => (
        <Text key={`${p.sourceId}/${p.streamId}`} numberOfLines={1}
          style={{ color: start + i === at ? '#0cc' : '#fff', fontSize: 20, paddingVertical: 4 }}>{p.name}</Text>
      ))}
    </View>
  );
}
