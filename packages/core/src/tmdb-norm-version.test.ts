import { expect, test } from 'vitest';
import { normalizeTitle, TITLE_NORM_VERSION } from './tmdb-exports';

// Titles covering every rule in normalizeTitle. If this output changes, normalizeTitle's output changed: bump
// TITLE_NORM_VERSION (titles files built with the old rules then stop counting as fresh, and the TV stops using the
// old prebuilt file), then put the new version and outputs here.
const SAMPLES = [
  'The Matrix', 'The Matrix (1999)', 'Heat [1995]', '4K-ES - Coco', 'HD-EN - Up', '4K - Dune', 'ES - Roma', 'Amélie (FR)',
  'Seven [EN]', 'Mission: Impossible', 'Spider-Man: No Way Home 2021', 'WALL·E', 'Léon 1080p', 'Avatar 2160p BluRay',
  'Se7en WEB-DL', 'Alien   HDRip', 'Blade Runner 2049', '1917', '2001: A Space Odyssey', 'M*A*S*H', 'Æon Flux',
  '', '   ', '!!!', 'Ñandú', '東京物語', 'Les Misérables (2012) [FR]', 'UHD-DE - Das Boot', 'X-Men (2000) 720p',
  // Rules a trailing year would hide: years mid-title, every marker, IT, en/em dashes, lowercase prefixes.
  'Heat (1995) Directors Cut', '[1995] Heat', 'Heat [1995] Remastered', 'IT - Roma', 'it – Roma', 'EN — Up', 'FR-  Amélie',
  'Gladiator DVDRip x264', 'Gladiator HDTV', 'Gladiator SD Copy', 'Gladiator 480p WEBRip', 'Gladiator BRRip', 'Gladiator Blu-Ray',
  '4K-IT – Coco', 'HD - Up (US)', 'Up [KR]', 'Up (de)', 'Room 1408', 'Roma 2018 Extended',
];

test('normalizeTitle output is pinned to TITLE_NORM_VERSION', () => {
  expect({ version: TITLE_NORM_VERSION, outputs: SAMPLES.map(normalizeTitle) }).toEqual({ version: 1, outputs: [
    'the matrix', 'the matrix', 'heat', 'coco', 'up', 'dune',
    'roma', 'am lie', 'seven', 'mission impossible', 'spider man no way home', 'wall e',
    'l on', 'avatar', 'se7en web dl', 'alien rip', 'blade runner', '1917',
    '2001 a space odyssey', 'm a s h', 'on flux', '', '', '',
    'and', '', 'les mis rables', 'das boot', 'x men',
    'heat directors cut', 'heat', 'heat remastered', 'roma', 'roma', 'up', 'am lie',
    'gladiator x264', 'gladiator tv', 'gladiator copy', 'gladiator', 'gladiator', 'gladiator blu ray',
    'coco', 'up', 'up', 'up', 'room', 'roma 2018 extended',
  ] });
});
