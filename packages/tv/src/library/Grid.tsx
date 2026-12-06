import React, { memo, useLayoutEffect, useRef } from 'react';
import { Animated, Easing, Image, StyleSheet, Text, View } from 'react-native';
import type { VodPageRow } from '@sbtltv/core';
import { COLS } from './nav';
import { rowAt, type Run } from './pages';

export const CARD_W = 150; export const CARD_H = 225; const GAP = 16; export const ROW_H = CARD_H + 44;
const SCROLL_MS = 140;
export const VISIBLE_ROWS = 2; const SLOTS = VISIBLE_ROWS + 2;   // visible + one above + one below, reused

const Card = memo(function Card({ row, focused }: { row: VodPageRow | null; focused: boolean }) {
  return (
    <View style={[s.card, focused && s.focus]}>
      {row?.poster ? <Image source={{ uri: row.poster }} style={s.img} resizeMethod="resize" fadeDuration={0} /> : <View style={s.ph} />}
      <Text style={s.name} numberOfLines={1}>{row ? row.name : ''}</Text>
    </View>
  );
});

const GridRow = memo(function GridRow({ r, run, focus }: { r: number; run: Run | null; focus: number }) {
  const cells = [];
  for (let c = 0; c < COLS; c++) { const i = r * COLS + c; cells.push(<Card key={c} row={rowAt(run, i)} focused={i === focus} />); }
  return <View style={[s.row, { top: r * ROW_H }]}>{cells}</View>;
});

/** Rows near the focus in a fixed pool of slots (key = row % SLOTS), scrolled with a native-driver translate. */
export function Grid({ run, focus, total }: { run: Run | null; focus: number; total: number }) {
  const firstRow = Math.floor(Math.max(0, focus) / COLS);   // the focused row at the top
  const y = useRef(new Animated.Value(0)).current;
  const shown = useRef(0); const lastMove = useRef(0);
  // A held key (a new row every ~50 ms, a scroll takes 140 ms) snaps row to row, so the view never lags over rows
  // already unmounted; a single press animates, from at most one row away (a letter jump crosses no blank rows).
  useLayoutEffect(() => {
    const now = Date.now(); const held = now - lastMove.current < SCROLL_MS; lastMove.current = now;
    const gap = firstRow - shown.current; shown.current = firstRow;
    if (held) { y.stopAnimation(); y.setValue(-firstRow * ROW_H); return; }
    if (Math.abs(gap) > 1) y.setValue(-(firstRow - Math.sign(gap)) * ROW_H);
    Animated.timing(y, { toValue: -firstRow * ROW_H, duration: SCROLL_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [firstRow, y]);
  const lastRow = Math.max(0, Math.ceil(total / COLS) - 1);
  const rows: number[] = [];
  for (let r = Math.max(0, firstRow - 1); r <= Math.min(lastRow, firstRow + VISIBLE_ROWS); r++) rows.push(r);
  return (
    <View style={s.clip}>
      <Animated.View style={{ transform: [{ translateY: y }] }}>
        {rows.map((r) => <GridRow key={r % SLOTS} r={r} run={run} focus={focus} />)}
      </Animated.View>
    </View>
  );
}
// The next screen of posters in the direction of travel: fetched to the disk cache, decoded when its slot shows.
export function prefetchAhead(run: Run | null, focus: number, dir: 1 | -1) {
  const from = (Math.floor(focus / COLS) + dir * (VISIBLE_ROWS + 1)) * COLS;
  for (let i = from; i < from + VISIBLE_ROWS * COLS; i++) { const p = rowAt(run, i)?.poster; if (p) void Image.prefetch(p).catch(() => undefined); }
}
const s = StyleSheet.create({
  clip: { position: 'absolute', left: 48, right: 64, top: 72, bottom: 0, overflow: 'hidden' },
  row: { position: 'absolute', left: 0, right: 0, height: ROW_H, flexDirection: 'row' },
  card: { width: CARD_W, marginRight: GAP, borderRadius: 6, padding: 3 }, focus: { backgroundColor: '#0cc' },
  img: { width: CARD_W - 6, height: CARD_H - 6, borderRadius: 4 }, ph: { width: CARD_W - 6, height: CARD_H - 6, borderRadius: 4, backgroundColor: '#1a1f24' },
  name: { color: '#ddd', fontSize: 13, marginTop: 6, width: CARD_W - 6 },
});
