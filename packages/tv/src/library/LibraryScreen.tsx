import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { DataClient } from '../client/data-client';
import { LibraryData, type LibraryView } from './controller';
import { Grid, prefetchAhead } from './Grid';
import { useRemoteKeys } from './keys';
import { navigate, startNav, type Nav } from './nav';
import { letterAt } from './pages';
import { LibraryPerf } from './perf';
import { Rail } from './Rail';

export interface LibraryReport { keys: number; frames: number; slowFrames: number; worstFrameMs: number; keyToFrameP50: number; keyToFrameP95: number; timings: { what: string; ms: number }[] }
const EMPTY: LibraryView = { total: 0, letters: [], run: null, error: null, timings: [] };
const REFRESH_EVERY_MS = 1000;

// Movies/Series "All": tabs, the A-Z grid and the rail (spec section 2). Bare bones: OK on a title does nothing yet.
export function LibraryScreen({ client, sourceIds, onExit }: { client: DataClient; sourceIds: string[]; onExit: (r: LibraryReport) => void }) {
  const [nav, setNav] = useState<Nav>(startNav);
  const [view, setView] = useState<LibraryView>(EMPTY);
  const perf = useMemo(() => new LibraryPerf(), []);
  const data = useMemo(() => new LibraryData((b) => client.query(b as never), nav.kind, sourceIds, setView), [client, nav.kind, sourceIds]);
  // The latest focus for key handling: set as each key is handled, not on render, so presses that arrive before the
  // next render (a held key, auto-repeat) each move on from the previous one instead of from a stale focus.
  const navRef = useRef(nav);
  const dataRef = useRef(data); dataRef.current = data;
  const timingsRef = useRef<{ what: string; ms: number }[]>([]);   // every controller's timings (Movies and Series)
  useEffect(() => { perf.start(); return () => perf.stop(); }, [perf]);
  useEffect(() => { setView(EMPTY); void data.open(); return () => { timingsRef.current.push(...data.view().timings); data.close(); }; }, [data]);
  // A sync: at most one refresh a second (a sync sends a `changed` per source and per TMDB batch). Its result moves
  // the focus only if this controller is still the screen's and nobody moved since it started.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      timer = null;
      const startedAt = navRef.current.index;
      void data.refresh().then((at) => {
        if (at === null || data !== dataRef.current || navRef.current.index !== startedAt) return;
        navRef.current = { ...navRef.current, index: at }; setNav(navRef.current);
      });
    };
    const offEvents = client.subscribe((ev) => {
      if (ev.kind !== 'changed' || data !== dataRef.current || timer !== null) return;
      if (ev.table === (navRef.current.kind === 'movie' ? 'vod_movies' : 'vod_series')) timer = setTimeout(run, REFRESH_EVERY_MS);
    });
    const offControl = client.onControl((r) => { if (r.type === 'ready') data.retry(); });   // the data worker is back
    return () => { offEvents(); offControl(); if (timer !== null) clearTimeout(timer); };
  }, [client, data]);
  useRemoteKeys((p) => {
    perf.key(p);
    const v = data.view();
    const next = navigate(navRef.current, p.key, { total: v.total, letters: v.letters });
    if (next.exit) { onExit({ ...perf.read(), timings: [...timingsRef.current, ...v.timings] }); return; }
    const prev = navRef.current;
    navRef.current = next;
    if (next.kind === prev.kind && next.index !== prev.index) { data.focus(next.index); prefetchAhead(v.run, next.index, next.index > prev.index ? 1 : -1); }
    setNav(next);
  });
  const current = nav.area === 'rail' ? nav.railLetter : letterAt(nav.index, view.letters);
  return (
    <View style={s.root}>
      <View style={s.tabs}>
        {(['movie', 'series'] as const).map((k) => <Text key={k} style={[s.tab, nav.kind === k && s.tabOn, nav.area === 'tabs' && nav.kind === k && s.tabFocus]}>{k === 'movie' ? 'Movies' : 'Series'}</Text>)}
        <Text style={s.status}>{view.error ? `retrying: ${view.error}` : view.total ? `${nav.index + 1} / ${view.total}` : 'loading...'}</Text>
      </View>
      <Grid run={view.run} focus={nav.area === 'grid' || nav.area === 'rail' ? nav.index : -1} total={view.total} />
      <Rail letters={view.letters} current={current} focused={nav.area === 'rail'} total={view.total} />
    </View>
  );
}
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' }, tabs: { position: 'absolute', left: 48, top: 20, right: 64, flexDirection: 'row', alignItems: 'center' },
  tab: { color: '#889', fontSize: 22, marginRight: 28 }, tabOn: { color: '#fff' }, tabFocus: { color: '#0cc', textDecorationLine: 'underline' },
  status: { color: '#667', fontSize: 14, marginLeft: 'auto' },
});
