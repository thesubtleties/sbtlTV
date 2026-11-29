import assert from 'node:assert/strict';
import { test } from 'vitest';
import { XtreamClient } from '@sbtltv/local-adapter';

const client = new XtreamClient({ baseUrl: 'http://panel.example/', username: 'u s', password: 'p&q' }, 's1');

test('the client exposes its list URLs and maps one item at a time as before', () => {
  assert.equal(client.vodStreamsUrl(), 'http://panel.example/player_api.php?username=u%20s&password=p%26q&action=get_vod_streams');
  assert.equal(client.seriesUrl(), 'http://panel.example/player_api.php?username=u%20s&password=p%26q&action=get_series');
  assert.deepEqual(client.toMovie({ stream_id: 9, name: 'Heat', category_id: '4', container_extension: 'mkv', stream_icon: '', year: '1995' } as never), {
    stream_id: 's1_9', name: 'Heat', title: undefined, year: '1995', stream_icon: '', category_ids: ['s1_vod_4'],
    direct_url: 'http://panel.example/movie/u%20s/p%26q/9.mkv', source_id: 's1', plot: undefined, cast: undefined, director: undefined,
    genre: undefined, release_date: undefined, rating: undefined,
  });
  assert.deepEqual(client.toSeries({ series_id: 3, name: 'Lost', category_id: null, cover: null } as never), {
    series_id: 's1_3', name: 'Lost', title: undefined, year: undefined, cover: '', category_ids: [], source_id: 's1',
    plot: undefined, cast: undefined, genre: undefined, release_date: undefined, rating: undefined,
  });
});
