import { describe, expect, it } from 'vitest';
import { episodeName, movieName } from './names';

describe("synced names match desktop's (owner: no drift; VodPage.tsx, SeriesDetail.tsx)", () => {
  it('movie: the clean title, else the provider name', () => {
    expect(movieName({ name: 'The Matrix (1999)', title: 'The Matrix' })).toBe('The Matrix');
    expect(movieName({ name: 'The Matrix (1999)' })).toBe('The Matrix (1999)');
  });
  it('episode: show, S E, and the episode title after a dot when there is one', () => {
    expect(episodeName({ name: 'Show (2025)', title: 'Show' }, { season_num: 2, episode_num: 3, title: 'Pilot' })).toBe('Show S2 E3 · Pilot');
    expect(episodeName({ name: 'Show (2025)' }, { season_num: 1, episode_num: 1, title: '' })).toBe('Show (2025) S1 E1');
  });
});
