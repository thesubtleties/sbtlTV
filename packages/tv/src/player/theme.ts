// The test player's look, from desktop's: the focus colour the TV screens use, desktop's dark glass overlay
// (--overlay-base under the guide's opacity), rounded corners. Real enough that overlay costs are real (spec section 3).
export const T = {
  focus: '#0cc', text: '#fff', dim: '#9aa',
  glass: 'rgba(12, 16, 22, 0.78)',      // strips
  panel: 'rgba(8, 10, 14, 0.85)',       // full-screen dimmed panel (the guide's stand-in)
  radius: 14,
};
export const clock = (s: number | null): string => {
  if (s === null || !Number.isFinite(s)) return '--:--';
  const t = Math.max(0, Math.floor(s)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const x = t % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(x)}` : `${two(m)}:${two(x)}`;
};
