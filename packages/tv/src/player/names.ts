// The names progress carries to other computers, built exactly as desktop builds them (VodPage.tsx, SeriesDetail.tsx;
// owner 2026-12-11: no drift between the apps). A shared core builder can replace both later.
export const movieName = (m: { name: string; title?: string }): string => m.title || m.name;
export const episodeName = (series: { name: string; title?: string }, e: { season_num: number; episode_num: number; title: string }): string =>
  `${series.title || series.name} S${e.season_num} E${e.episode_num}${e.title ? ` · ${e.title}` : ''}`;
