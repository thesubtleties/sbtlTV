// Test player (spec 2026-12-10 section 3): the video, translucent overlays over it, the remote. Not the final player UI.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { DataRequestBody, ReplyForBody } from '@sbtltv/core';
import { useRemoteKeys } from '../library/keys';
import { native } from '../native/sbtl-native';
import { PlayerView } from './PlayerView';
import { createSession, type Playable, type ProgressSink, type Session, type SessionView } from './session';
import { getPlayerEngine, playerGate } from './rn-player';
import { createChannelStepper, onKey, type Overlay } from './keymap';
import { onHostStop } from './host-stop';
import { ControlsStrip } from './overlays/ControlsStrip';
import { ChannelStrip, type NowNext } from './overlays/ChannelStrip';
import { DimPanel } from './overlays/DimPanel';
import { ErrorNote, StoppedNote } from './overlays/ErrorNote';
import { Readout } from './overlays/Readout';

const HIDE_MS = 5000;
type Query = <B extends DataRequestBody>(body: B) => Promise<ReplyForBody<B>>;

export function PlayerScreen({ item, list, sink, allowLan, query, onExit }: { item: Playable; list: Playable[]; sink: ProgressSink; allowLan: () => boolean; query?: Query; onExit: () => void }) {
  const [view, setView] = useState<SessionView | null>(null);
  const [overlay, setOverlay] = useState<Overlay>('none');
  const [focus, setFocus] = useState(1);
  const [panelAt, setPanelAt] = useState(0);
  const [guide, setGuide] = useState<NowNext | null>(null);
  // The latest of each for key handling: set as each key is handled, so quick or held presses never act on the
  // previous render's values (as LibraryScreen's navRef; review F9)
  const viewRef = useRef<SessionView | null>(null); viewRef.current = view;
  const overlayRef = useRef<Overlay>('none'); const focusRef = useRef(1); const panelRef = useRef(0);
  const show = (o: Overlay, f = focusRef.current) => { overlayRef.current = o; focusRef.current = f; setOverlay(o); setFocus(f); };
  const toPanel = (i: number) => { panelRef.current = i; setPanelAt(i); };
  // One effect owns the session (a native player) from creation to close (review F5)
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const created = createSession({
      engine: getPlayerEngine(), gate: playerGate, sink, allowLan, now: Date.now,
      setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      onView: setView, log: (l) => console.log(`PLAYER ${l}`),
    });
    setSession(created);
    return () => { created.close(); setSession(null); };
  }, [sink, allowLan]);
  useEffect(() => { session?.play(item, list); }, [session, item, list]);
  // The screen stays on only while video is starting or playing: paused, stopped or failed, the TV may sleep (burn-in)
  const awake = view?.state === 'opening' || view?.state === 'buffering' || view?.state === 'playing';
  useEffect(() => { native.keepScreenOn(awake); return () => { native.keepScreenOn(false); }; }, [awake]);
  // Home, another app, the stick sleeping: save, then stop and free the decoder; nothing restarts by itself. Not
  // under an overlay (Alexa, quick settings): audio focus pauses for Alexa's speech (review F3, owner)
  useEffect(() => (session ? onHostStop(() => session.stop()) : undefined), [session]);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (hide.current) clearTimeout(hide.current); }, []);
  // A held Up/Down moves along the channels and opens where it rests (review F4)
  const stepper = useMemo(() => createChannelStepper((n) => session?.channel(n), { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) }), [session]);
  useEffect(() => () => stepper.cancel(), [stepper]);
  // Live: now and next from the guide for the channel strip
  const playing = view?.item;
  useEffect(() => {
    if (!query || !playing || playing.kind !== 'live') { setGuide(null); return; }
    let gone = false; const now = Date.now();
    query({ type: 'programsInRange', streamIds: [playing.streamId], windowStartMs: now, windowEndMs: now + 6 * 3600_000 })
      .then((rows) => {
        if (gone) return;
        const ahead = rows.filter((r) => new Date(r.end).getTime() > now).sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
        setGuide({ now: ahead[0]?.title ?? null, next: ahead[1]?.title ?? null });
      }, () => { if (!gone) setGuide(null); });
    return () => { gone = true; };
  }, [query, playing]);
  const kind = item.kind === 'live' ? 'live' : 'vod';
  const keepOpen = (o: Overlay) => {
    if (hide.current) clearTimeout(hide.current);
    if (o === 'controls' || o === 'channels') hide.current = setTimeout(() => show('none'), HIDE_MS);
  };
  useRemoteKeys((p) => {
    if (!session) return;
    const v = viewRef.current; const o = overlayRef.current;
    // The panel first: its keys are its own (review F9)
    if (o === 'panel' && (p.key === 'up' || p.key === 'down')) { toPanel(Math.max(0, Math.min(list.length - 1, panelRef.current + (p.key === 'up' ? -1 : 1)))); return; }
    if (o === 'panel' && p.key === 'ok' && p.repeat === 0 && list[panelRef.current]) { show('none'); session.play(list[panelRef.current], list); return; }
    if (o !== 'panel' && v?.error && p.key === 'ok' && p.repeat === 0) { session.retry(); return; }
    // Stopped (back from Home): OK plays again, as the remote's play key (many remotes have none)
    if (o !== 'panel' && v?.stopped && p.key === 'ok' && p.repeat === 0) { session.resume(); return; }
    const r = onKey({ kind, overlay: o, focus: focusRef.current, key: p.key, repeat: p.repeat });
    // The panel opens on what is playing
    if (r.overlay === 'panel' && o !== 'panel') toPanel(Math.max(0, list.findIndex((x) => x.streamId === v?.item?.streamId && x.sourceId === v?.item?.sourceId)));
    show(r.overlay, r.focus); keepOpen(r.overlay);
    switch (r.action) {
      case 'exit': onExit(); return;
      case 'togglePause': session.togglePause(); return;
      case 'pause': session.pause(); return;
      case 'play': session.resume(); return;
      case 'seekBack': session.seekBy(-10); return;
      case 'seekFwd': session.seekBy(10); return;
      case 'chUp': stepper.step(-1, p.repeat); return;
      case 'chDown': stepper.step(1, p.repeat); return;
      case 'audio': cycleTrack(session, v, 'audio'); return;
      case 'captions': cycleTrack(session, v, 'text'); return;
      default: return;
    }
  });
  return (
    <View style={s.root}>
      {session ? <PlayerView playerId={session.playerId} style={StyleSheet.absoluteFill} /> : null}
      {overlay === 'controls' && view ? <ControlsStrip view={view} focus={focus} /> : null}
      {overlay === 'channels' && view ? <ChannelStrip view={view} guide={guide} /> : null}
      {overlay === 'panel' ? <DimPanel items={list.length ? list : [item]} focus={panelAt} /> : null}
      {view?.error ? <ErrorNote error={view.error} /> : null}
      {view?.stopped && !view.error ? <StoppedNote /> : null}
      {view ? <Readout view={view} /> : null}
    </View>
  );
}

// Audio: the next track; captions: the next track, then off
function cycleTrack(session: Session, view: SessionView | null, type: 'audio' | 'text') {
  const ts = (view?.tracks ?? []).filter((t) => t.type === type);
  if (!ts.length) return;
  const cur = ts.findIndex((t) => t.selected);
  // captions: after the last one, off
  if (type === 'text' && cur === ts.length - 1) { session.selectTrack(type, -1); return; }
  session.selectTrack(type, ts[(cur + 1) % ts.length].index);
}
const s = StyleSheet.create({ root: { flex: 1, backgroundColor: '#000' } });
