import { describe, it, expect } from 'vitest';
import type { GuideAiring } from './guide-search';
import { channelNameWords, foldForSearch, groupAirings, guideSearchMatch, isAdultCategoryName, isAiringLive, isTitleMatch, matchRanges, matchesChannelName, sortChannels, toFtsQuery, type GuideSearchRow } from './guide-search';

const row = (over: Partial<GuideSearchRow>): GuideSearchRow => ({
  id: 'p1', title: 'Football Night', description: '', start: 1000, end: 2000, rank: -5,
  stream_id: 's1', channel_name: 'CBS', stream_icon: '', ...over,
});

describe('toFtsQuery', () => {
  it('makes every word a quoted prefix', () => {
    expect(toFtsQuery('man utd')).toBe('"man"* AND "utd"*');
  });
  it('turns symbols into plain text, never syntax', () => {
    expect(toFtsQuery('c++')).toBeNull();   // one letter once the symbols go
    expect(toFtsQuery('AT&T')).toBe('"at t"*');
    expect(toFtsQuery('"quoted" (x) NOT -y')).toBe('"quoted"* AND "x"* AND "not"* AND "y"*');
  });
  it('is null for nothing searchable or a single letter', () => {
    expect(toFtsQuery('')).toBeNull();
    expect(toFtsQuery('  ')).toBeNull();
    expect(toFtsQuery('***')).toBeNull();
    expect(toFtsQuery('a')).toBeNull();
  });
  it('keeps non-Latin letters', () => {
    expect(toFtsQuery('fútbol 東京')).toBe('"fútbol"* AND "東京"*');
  });
});

describe('isTitleMatch', () => {
  it('needs every word as a word start, ignoring accents and case', () => {
    expect(isTitleMatch('Fútbol Liga', 'futb lig')).toBe(true);
    expect(isTitleMatch('The Big Show', 'big news')).toBe(false);
    expect(isTitleMatch('Superbowl', 'bowl')).toBe(false);
  });
});

describe('isAdultCategoryName', () => {
  it('matches the real category names', () => {
    for (const n of ['24/7 Adult', 'Adults', 'Adults (18+)', 'Adults 24-7', 'VOD Adults', 'XXX Live', '18+ Only']) {
      expect(isAdultCategoryName(n)).toBe(true);
    }
  });
  it('leaves ordinary and near-miss names alone', () => {
    for (const n of ['Adult Swim', 'Young Adult Movies', 'USA Sports', 'UK: Kids', 'Top 18 Rugby', 'Saxxon TV']) {
      expect(isAdultCategoryName(n)).toBe(n === 'Young Adult Movies');
    }
  });
});

describe('isAiringLive', () => {
  it('is live from its start time', () => {
    expect(isAiringLive({ startMs: 100 }, 99)).toBe(false);
    expect(isAiringLive({ startMs: 100 }, 100)).toBe(true);
  });
});

describe('groupAirings', () => {
  it('makes one airing per title and start, with each channel once', () => {
    const out = groupAirings([
      row({ id: 'a', stream_id: 's1', channel_name: 'CBS' }),
      row({ id: 'b', stream_id: 's2', channel_name: 'CBS HD' }),
      row({ id: 'c', stream_id: 's2', channel_name: 'CBS HD' }),
    ], 'football', 1500);
    expect(out.onNow).toHaveLength(1);
    expect(out.onNow[0].channels.map((c) => c.stream_id)).toEqual(['s1', 's2']);
    expect(out.onNow[0].programIds).toEqual(['a', 'b', 'c']);
  });
  it('splits on now, later and description mentions', () => {
    const out = groupAirings([
      row({ id: 'now', start: 1000, end: 3000 }),
      row({ id: 'soon', title: 'Football Late', start: 5000, end: 6000 }),
      row({ id: 'desc', title: 'Sunday Show', description: 'all the football', start: 900, end: 3000 }),
    ], 'football', 2000);
    expect(out.onNow.map((a) => a.title)).toEqual(['Football Night', 'Sunday Show']);
    expect(out.later.map((a) => a.title)).toEqual(['Football Late']);
  });
  it('sorts on now by relevance, later by time, mentions on now first', () => {
    const out = groupAirings([
      row({ id: '1', title: 'Football A', rank: -1, start: 100, end: 9000 }),
      row({ id: '2', title: 'Football B', rank: -9, start: 100, end: 9000 }),
      row({ id: '3', title: 'Football C', start: 8000, end: 9000 }),
      row({ id: '4', title: 'Football D', start: 7000, end: 9000 }),
      row({ id: '5', title: 'M later', description: 'football', start: 7000, end: 9000 }),
      row({ id: '6', title: 'M now', description: 'football', start: 100, end: 9000 }),
    ], 'football', 500);
    expect(out.onNow.map((a) => a.title)).toEqual(['Football B', 'Football A', 'M now']);
    expect(out.later.map((a) => a.title)).toEqual(['Football D', 'Football C']);
    expect(out.mentions.map((a) => a.title)).toEqual(['M later']);
  });
});

describe('toFtsQuery edge cases', () => {
  it('needs at least one real word', () => {
    expect(toFtsQuery('a b')).toBeNull();
    expect(toFtsQuery('a beautiful')).toBe('"a"* AND "beautiful"*');
  });
  it('folds a capital dotted I', () => {
    expect(toFtsQuery('İstanbul')).toBe(`"${'İstanbul'.normalize('NFC').toLowerCase()}"*`);
  });
});

describe('guideSearchMatch', () => {
  it('matches a normal search anywhere, starts of words', () => {
    expect(guideSearchMatch('man utd')).toEqual({
      live: '"man"* AND "utd"*',
      title: 'title : ("man"* AND "utd"*)',
      mentions: '("man"* AND "utd"*) NOT (title : ("man"* AND "utd"*))',
    });
  });
  it('takes one short word as a title start or an exact description word', () => {
    expect(guideSearchMatch('tn')).toEqual({
      live: '(title : "tn"*) OR (description : "tn")',
      title: 'title : "tn"*',
      mentions: '(description : "tn") NOT (title : "tn"*)',
    });
    expect(guideSearchMatch('nfl')?.live).toBe('(title : "nfl"*) OR (description : "nfl")');
  });
  it('looks at titles only for very common short words', () => {
    for (const w of ['the', 'to', 'in', 'of', 'and', 'THE']) {
      const m = guideSearchMatch(w);
      expect(m).toEqual({ live: `title : "${w.toLowerCase()}"*`, title: `title : "${w.toLowerCase()}"*`, mentions: null });
    }
  });
  it('leaves a short word in a longer search alone', () => {
    expect(guideSearchMatch('the office')?.live).toBe('"the"* AND "office"*');
  });
  it('is null when there is nothing to search', () => {
    expect(guideSearchMatch('c+')).toBeNull();
    expect(guideSearchMatch('')).toBeNull();
  });
});

describe('matchesChannelName', () => {
  it('needs every word somewhere in the name', () => {
    expect(matchesChannelName('UK: BBC One', 'uk bbc')).toBe(true);
    expect(matchesChannelName('UK: BBC One', 'uk itv')).toBe(false);
    expect(matchesChannelName('USA ESPN2 HD', 'espn2')).toBe(true);
  });
  it('ignores accents and case in any alphabet', () => {
    expect(matchesChannelName('Fútbol TV', 'futbol')).toBe(true);
    expect(matchesChannelName('РОССИЯ 1', 'россия')).toBe(true);
  });
  it('keeps symbols, so short names still match', () => {
    expect(matchesChannelName('USA E! HD', 'e!')).toBe(true);
    expect(matchesChannelName('USA ESPN', 'e!')).toBe(false);
  });
});

describe('stored folded names (guide search matches channels in SQL)', () => {
  const names = ['Fútbol TV', 'UK: BBC One', 'USA E! HD', 'РОССИЯ 1', "Grey's Anatomy 24/7", 'Ñoño Canal', 'Sky Sports & News', 'ＷＩＤＥ ＴＶ', 'Ǆungla', 'ﬁlm4'];
  // Stored in every data file (channels.name_folded): a change here needs a migration that refolds every name.
  it('foldForSearch is pinned', () => {
    const pinned: [string, string][] = [
      ['Fútbol TV', 'futbol tv'], ['UK: BBC One', 'uk: bbc one'], ['РОССИЯ 1', 'россия 1'], ['Ñoño Canal', 'nono canal'],
      ['Grey\u2019s Anatomy', 'grey\u2019s anatomy'], ['ＷＩＤＥ ＴＶ', 'ｗｉｄｅ ｔｖ'], ['Ǆungla', 'ǆungla'], ['ﬁlm4', 'ﬁlm4'],
      ['İstanbul', 'istanbul'], ['Straße', 'straße'], ['ΣΟΦΟΣ', 'σοφος'], ['Ελληνικά', 'ελληνικα'], ['日本テレビ', '日本テレヒ'], ['Ölçü Ş', 'olcu s'],
    ];
    for (const [name, folded] of pinned) expect([name, foldForSearch(name)]).toEqual([name, folded]);
  });
  it('a channel matches when every word of the query is inside its folded name', () => {
    const cases: [string, string, boolean][] = [
      ['Fútbol TV', 'futbol', true], ['UK: BBC One', 'bbc one', true], ['UK: BBC One', 'one bbc', true], ['UK: BBC One', 'bbc two', false],
      ['USA E! HD', 'e!', true], ['РОССИЯ 1', 'россия', true], ["Grey's Anatomy 24/7", 'greys', false], ['Ñoño Canal', 'nono', true],
      ['Sky Sports & News', 'sports news', true], ['ＷＩＤＥ ＴＶ', 'wide', false], ['ﬁlm4', 'film', false], ['UK: BBC One', 'k: b', true],
    ];
    for (const [name, q, want] of cases) expect([name, q, matchesChannelName(name, q)]).toEqual([name, q, want]);
  });
  it('sortChannels gives the same order with stored folded names as without', () => {
    const rows = names.map((name, i) => ({ name, has_guide: i % 2 }));
    for (const q of ['tv', 'one', 'news', 'grey', 'film', 'futbol tv']) {
      const plain = sortChannels(rows, q).map((r) => r.name);
      const stored = sortChannels(rows.map((r) => ({ ...r, name_folded: foldForSearch(r.name) })), q).map((r) => r.name);
      expect(stored).toEqual(plain);
    }
  });
  it('channelNameWords splits the folded query on whitespace only', () => {
    expect(channelNameWords('  Fútbol   E! ')).toEqual(['futbol', 'e!']);
    expect(channelNameWords('   ')).toEqual([]);
  });
});

describe('matchRanges', () => {
  const marked = (text: string, q: string) => matchRanges(text, q).map(([a, b]) => text.slice(a, b));
  it('finds the whole word from where it starts', () => {
    expect(marked('Football Night', 'foot')).toEqual(['Football']);
    expect(marked('The Big Show', 'big show')).toEqual(['Big', 'Show']);
  });
  it('handles accents and other alphabets', () => {
    expect(marked('Fútbol Liga', 'futb')).toEqual(['Fútbol']);
    expect(marked('Étoile', 'étoile')).toEqual(['Étoile']);
    expect(marked('матч Футбол', 'футбол')).toEqual(['Футбол']);
  });
  it('does not match inside a word', () => {
    expect(marked('Sports', 'port')).toEqual([]);
  });
  it('keeps offsets right after a character that folds away', () => {
    expect(marked('é é foot', 'foot')).toEqual(['foot']);
  });
});

describe('groupAirings: what counts as one airing', () => {
  it('keeps each showing of a repeat as its own row', () => {
    const out = groupAirings([row({ id: 'a', start: 5000, end: 6000 }), row({ id: 'b', start: 8000, end: 9000 })], 'football', 1000);
    expect([out.later[0].startMs, ...(out.later[0].more ?? []).map((a) => a.startMs)]).toEqual([5000, 8000]);
  });
  it('ranks an airing by its best feed, whichever feed came first', () => {
    const out = groupAirings([
      row({ id: '1', title: 'Football A', rank: -5 }),
      row({ id: '2', title: 'Football B', stream_id: 's1', rank: -1 }),
      row({ id: '3', title: 'Football B', stream_id: 's2', rank: -9 }),
    ], 'football', 1500);
    expect(out.onNow.map((a) => a.title)).toEqual(['Football B', 'Football A']);
  });
  it('orders mentions of the same kind by start time', () => {
    const out = groupAirings([
      row({ id: '1', title: 'M one', description: 'football', start: 9000, end: 9500 }),
      row({ id: '2', title: 'M two', description: 'football', start: 7000, end: 7500 }),
    ], 'football', 500);
    expect(out.mentions.map((a) => a.title)).toEqual(['M two', 'M one']);
  });
});

describe('isAdultCategoryName: providers shout', () => {
  it('ignores case both ways', () => {
    for (const n of ['ADULTS', 'adult', 'xxx', 'VIP | XXX']) expect(isAdultCategoryName(n)).toBe(true);
    for (const n of ['ADULT SWIM', 'adult swim', 'US: Adult Swim HD']) expect(isAdultCategoryName(n)).toBe(false);
  });
});

describe('matchRanges: offsets a renderer can trust', () => {
  const marked = (text: string, q: string) => matchRanges(text, q).map(([a, b]) => text.slice(a, b));
  it('ends a word at the end of the text with a real number', () => {
    expect(matchRanges('Big Show', 'show')).toEqual([[4, 8]]);
  });
  it('keeps offsets right when a combining mark folds away', () => {
    expect(matchRanges('é foot', 'foot')).toEqual([[3, 7]]);
    expect(marked('Café Night', 'cafe')).toEqual(['Café']);
  });
  it('keeps offsets right when a letter folds into several', () => {
    expect(marked('한국 뉴스 속보', '뉴스')).toEqual(['뉴스']);
  });
  it('keeps offsets right after an emoji', () => {
    expect(marked('🏈 Football', 'foot')).toEqual(['Football']);
  });
});

describe('search words', () => {
  it('sends every alphabet as written and lets the index fold it', () => {
    for (const w of ['хоккей', '뉴스', 'ドラマ', 'हिन्दी', 'أخبار', 'ειδήσεις']) expect(toFtsQuery(w)).toBe(`"${w.normalize('NFC')}"*`);
  });
  it('takes a word with symbols inside as one phrase', () => {
    expect(toFtsQuery('9-1-1')).toBe('"9 1 1"*');
    expect(toFtsQuery('m*a*s*h')).toBe('"m a s h"*');
    expect(toFtsQuery('s.w.a.t.')).toBe('"s w a t"*');
    expect(toFtsQuery('spider-man')).toBe('"spider man"*');
  });
  it('takes spaced single letters as one phrase, from three', () => {
    expect(toFtsQuery('9 1 1')).toBe('"9 1 1"*');
    expect(toFtsQuery('a b')).toBeNull();
  });
  it('tries a word ending in s as a possessive too', () => {
    expect(toFtsQuery('greys anatomy')).toBe('("greys"* OR "grey s"*) AND "anatomy"*');
    expect(toFtsQuery('bobs burgers')).toBe('("bobs"* OR "bob s"*) AND ("burgers"* OR "burger s"*)');
  });
  it('drops "and" between words, like &', () => {
    expect(toFtsQuery('law and order')).toBe('"law"* AND "order"*');
    expect(toFtsQuery('and')).toBe('"and"*');
  });
  it('repeats nothing, and stops at 8 words', () => {
    expect(toFtsQuery('news news news')).toBe('"news"*');
    const many = Array.from({ length: 20 }, (_, i) => `word${i}`).join(' ');
    expect(toFtsQuery(many)?.split(' AND ')).toHaveLength(8);
  });
});

describe('guideSearchMatch while a longer search is being typed', () => {
  it('stays in titles until the last word has 3 letters', () => {
    expect(guideSearchMatch('the w')).toEqual({ live: 'title : ("the"* AND "w"*)', title: 'title : ("the"* AND "w"*)', mentions: null });
    expect(guideSearchMatch('the wa')?.mentions).toBeNull();
    expect(guideSearchMatch('the wal')?.mentions).not.toBeNull();
  });
  it('does not treat a phrase word as short', () => {
    expect(guideSearchMatch('9-1-1')?.live).toBe('"9 1 1"*');
  });
});

describe('sortChannels', () => {
  const c = (name: string, has_guide = 0) => ({ stream_id: name, name, stream_icon: '', has_guide });
  it('puts names with a word starting so ahead of names containing it, then those with a guide', () => {
    const out = sortChannels([c('24/7 Earth Final Conflict'), c('Inflight'), c('CA NFL Network'), c('USA NFL Network', 1)], 'nfl');
    expect(out.map((x) => x.name)).toEqual(['USA NFL Network', 'CA NFL Network', '24/7 Earth Final Conflict', 'Inflight']);
  });
});

describe('groupAirings: Later', () => {
  const rows = [1, 2, 3].map((n) => row({ id: `s${n}`, title: 'The Simpsons', start: 5000 * n, end: 5000 * n + 100, stream_id: `c${n}` }));
  it('is one row per show, the next airing first, the rest under it', () => {
    const out = groupAirings(rows, 'simpsons', 1000);
    expect(out.later).toHaveLength(1);
    expect(out.later[0].startMs).toBe(5000);
    expect(out.later[0].more?.map((a) => a.startMs)).toEqual([10000, 15000]);
  });
  it('treats a title in any case as one show, and one airing', () => {
    const out = groupAirings([row({ id: 'a', title: 'FlashPoint', start: 5000, end: 6000, stream_id: 'x' }), row({ id: 'b', title: 'Flashpoint', start: 5000, end: 6000, stream_id: 'y' })], 'flashpoint', 1000);
    expect(out.later).toHaveLength(1);
    expect(out.later[0].channels).toHaveLength(2);
  });
  it('puts the exact title first, then by next airing', () => {
    const out = groupAirings([
      row({ id: 'a', title: 'Thomas & Friends', start: 2000, end: 3000 }),
      row({ id: 'b', title: 'Friends', start: 9000, end: 9500 }),
    ], 'friends', 1000);
    expect(out.later.map((a) => a.title)).toEqual(['Friends', 'Thomas & Friends']);
  });
});

describe('groupAirings: a live show that only its description matches', () => {
  it('moves the best 3 up to On now, marked', () => {
    const live = [1, 2, 3, 4].map((n) => row({ id: `m${n}`, title: `Game ${n}`, description: 'the nfl', start: 100, end: 9000, rank: -n }));
    const out = groupAirings(live, 'nfl', 500);
    expect(out.onNow.map((a) => a.title)).toEqual(['Game 4', 'Game 3', 'Game 2']);
    expect(out.onNow.every((a) => a.byDescription)).toBe(true);
    expect(out.mentions.map((a) => a.title)).toEqual(['Game 1']);
  });
});

describe('isAdultCategoryName, other spellings', () => {
  it('knows the common ones', () => {
    for (const n of ['+18', 'Adultes +18', 'Adultos', 'Adulti']) expect(isAdultCategoryName(n)).toBe(true);
  });
});

// Frozen copies of the guide search code from before #231's speed-ups, the references its fuzz tests compare against:
// they prove the speed-ups changed no result. Delete them when matching changes on purpose.
const fold = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const seeded = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

describe('groupAirings folds each distinct title once (stick: 6,400 rows took 1.4 s)', () => {
  // groupAirings before the per-search fold cache, verbatim.
  type G = GuideAiring & { rank: number; titleHit: boolean };
  function byShowOld(airings: G[], query: string): GuideAiring[] {
    const shows = new Map<string, G[]>();
    for (const a of [...airings].sort((x, y) => x.startMs - y.startMs)) { const key = fold(a.title); (shows.get(key) ?? shows.set(key, []).get(key)!).push(a); }
    const exact = fold(query.trim());
    return [...shows.entries()].sort(([ka, a], [kb, b]) => Number(kb === exact) - Number(ka === exact) || a[0].startMs - b[0].startMs).slice(0, 40)
      .map(([, [next, ...rest]]) => ({ ...next, ...(rest.length ? { more: rest } : {}) }));
  }
  function groupOld(rows: GuideSearchRow[], query: string, nowMs: number) {
    const groups = new Map<string, G>();
    for (const r of rows) {
      const key = `${fold(r.title)}|${r.start}`;
      let g = groups.get(key);
      if (!g) { g = { key, title: r.title, description: r.description, startMs: r.start, endMs: r.end, channels: [], programIds: [], rank: r.rank, titleHit: isTitleMatch(r.title, query) }; groups.set(key, g); }
      g.rank = Math.min(g.rank, r.rank);
      if (!g.channels.some((c) => c.stream_id === r.stream_id)) g.channels.push({ stream_id: r.stream_id, name: r.channel_name, stream_icon: r.stream_icon });
      g.programIds.push(r.id);
    }
    const all = [...groups.values()];
    const live = (g: GuideAiring) => isAiringLive(g, nowMs);
    const byRank = (a: G, b: G) => a.rank - b.rank;
    const hits = all.filter((g) => g.titleHit); const mentions = all.filter((g) => !g.titleHit);
    const liveMentions = mentions.filter(live).sort(byRank);
    return {
      onNow: [...hits.filter(live).sort(byRank), ...liveMentions.slice(0, 3).map((g) => ({ ...g, byDescription: true }))],
      later: byShowOld(hits.filter((g) => !live(g)), query),
      mentions: [...liveMentions.slice(3), ...byShowOld(mentions.filter((g) => !live(g)), query)],
    };
  }
  it('gives exactly what it gave before', () => {
    const rnd = seeded(3);
    const titles = ['News at Ten', 'NEWS AT TEN', 'Nëws at Ten', 'Sky News', "Grey's Anatomy", 'Greys Anatomy', 'Fútbol', 'Football Night', 'The News', 'Late News & Weather', 'Ñews', 'news'];
    for (const query of ['news', 'football', 'grey', 'the news', 'futbol', 'nëws']) {
      const rows: GuideSearchRow[] = Array.from({ length: 800 }, (_, i) => ({
        id: `p${i}`, title: titles[Math.floor(rnd() * titles.length)], description: 'd', start: Math.floor(rnd() * 20) * 1000, end: 99_000,
        stream_id: `c${Math.floor(rnd() * 30)}`, channel_name: 'C', stream_icon: '', rank: Math.floor(rnd() * 50) - 25,
      }));
      expect(groupAirings(rows, query, 9_500)).toEqual(groupOld(rows, query, 9_500));
    }
  });
});

describe('isTitleMatch without splitting titles into words (stick: a Unicode word split per group cost 935 ms)', () => {
  // isTitleMatch before, verbatim.
  const wordsOf = (t: string) => t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  function isTitleMatchOld(title: string, query: string): boolean {
    const folded = fold(title);
    const inTitle = [...wordsOf(folded), ...wordsOf(folded.replace(/['\u2019]/g, ''))];
    const words = wordsOf(fold(query));
    return (words.length > 1 ? words.filter((w) => w !== 'and') : words).every((w) => inTitle.some((t) => t.startsWith(w)));
  }
  it('a lone low surrogate before a word is not taken as half of a pair', () => {
    expect(isTitleMatch('a\uDC00b', 'b')).toBe(true);
    expect(isTitleMatch('\uD801\uDC00b', 'b')).toBe(false);   // a real pair: an astral letter, so b starts no word
  });
  it('answers exactly as before (fuzz: accents, apostrophes, symbols, astral letters, numbers, scripts)', () => {
    const rnd = seeded(5);
    const bits = ['news', 'News', 'NEWS', "grey's", 'grey\u2019s', 'greys', 'anatomy', 'the', 'and', '&', 'fútbol', 'futbol', 'e!', '24/7', '1', 'Ñoño', 'новости', '日本', '𝐀𝐁𝐂', '😀', 'a', 'ab', "'", '-', ':', ' ', 'ⅷ', 'ǆ', 'ﬁ', 'x\u0301y', 'abc123', '٣'];
    const phrase = (n: number) => Array.from({ length: n }, () => bits[Math.floor(rnd() * bits.length)]).join(rnd() < 0.5 ? ' ' : '');
    for (let i = 0; i < 20000; i++) {
      const title = phrase(1 + Math.floor(rnd() * 6)); const query = phrase(1 + Math.floor(rnd() * 3));
      expect([title, query, isTitleMatch(title, query)]).toEqual([title, query, isTitleMatchOld(title, query)]);
    }
  });
});
