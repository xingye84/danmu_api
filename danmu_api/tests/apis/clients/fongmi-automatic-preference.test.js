import assert from 'node:assert/strict';
import test from 'node:test';
import { getFongmiDanmaku } from '../../../apis/clients/fongmi-api.js';
import { handleFongmiManualCorrection } from '../../../apis/clients/fongmi-manual-correction.js';
import { getFongmiAutomaticPreference } from '../../../apis/clients/fongmi-prefer.js';
import { Globals, globals } from '../../../configs/globals.js';
import { getSourceByKey } from '../../../sources/registry.js';
import { addAnime, getPreferAnimeId, setSearchCache } from '../../../utils/cache-util.js';
import { generateValidStartDate } from '../../../utils/time-util.js';

const title = '测试电视剧';
const playerTitle = `${title}(2026)`;

function setup(t, remember = true) {
  Globals.init({ LOG_LEVEL: 'error', ENABLE_ANIME_EPISODE_FILTER: 'false', REMEMBER_LAST_SELECT: String(remember) });
  globals.sourceOrderArr = ['douban', '360'];
  globals.aiValid = false;
  globals.localCacheValid = globals.redisValid = globals.localRedisValid = false;
  globals.animes = [];
  globals.episodeIds = [];
  globals.episodeNum = 12000;
  globals.searchCache.clear();
  globals.favoriteCache.clear();
  globals.lastSelectMap.clear();
  t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected network request'));

  const episodeLists = { douban: [2, 3], '360': [1, 2] };
  const platforms = new Map();
  for (const [index, source] of globals.sourceOrderArr.entries()) {
    const anime = {
      animeId: 1001 + index,
      bangumiId: `${source}-show`,
      animeTitle: `${title}(2026)【电视剧】from ${source}`,
      type: '电视剧',
      source
    };
    const adapter = getSourceByKey(source);
    t.mock.method(adapter, 'search', async keyword => {
      return keyword === title ? [anime] : [];
    });
    t.mock.method(adapter, 'handleAnimes', async (results, _keyword, candidates, details) => {
      const [result] = results;
      if (!result) return;
      const links = episodeLists[source].map(episode => ({
        title: `【${platforms.get(`${source}:${episode}`) ?? 'qq'}】 第${episode}集`,
        url: `https://v.qq.com/x/cover/${source}/episode${episode}.html`
      }));
      addAnime({ ...result, episodeCount: links.length, links }, details);
      candidates.push(result);
    });
  }
  return {
    episodeLists,
    platforms,
    doubanSearch: getSourceByKey('douban').search.mock,
    kanSearch: getSourceByKey('360').search.mock
  };
}

async function play(episode, name = playerTitle) {
  const url = new URL('https://test.invalid/api/v2/fongmi/danmaku');
  url.searchParams.set('name', name);
  url.searchParams.set('episode', typeof episode === 'number' ? `第${episode}集` : episode);
  return (await getFongmiDanmaku(url, new Request(url))).json();
}

async function correctSource(anime, originalName = playerTitle) {
  const request = new Request('https://test.invalid/api/v2/fongmi/manual-correction', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ originalName, searchName: title,
      animeId: anime.animeId, source: anime.source, episodeId: anime.links[0].id })
  });
  assert.equal((await (await handleFongmiManualCorrection(request)).json()).remembered, true);
}

function edition(source, name, year, animeId) {
  return { animeId, bangumiId: `${source}-${animeId}`, animeTitle: `${name}(${year})【电视剧】from ${source}`, type: '电视剧', source };
}

test('FongMi respects the requested edition before saving the first automatic result', async t => {
  const { episodeLists } = setup(t);
  episodeLists.douban.unshift(1);
  const old = edition('douban', title, 2012, 1001);
  getSourceByKey('douban').search.mock.mockImplementation(async keyword => keyword === title ? [old] : []);

  assert.match((await play(1))[0].name, /\(2026\).*from 360/);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, '360');
  assert.match((await play(2))[0].name, /\(2026\).*from 360/);
});

test('FongMi can start on the second season when the playback title gives the first season year', async t => {
  setup(t);
  const sequel = edition('douban', `${title}第2季`, 2027, 1009);
  getSourceByKey('douban').search.mock.mockImplementation(async keyword => keyword === title ? [sequel] : []);

  assert.match((await play('S02E02'))[0].name, /第2季\(2027\).*from douban.*第2集$/);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, 'douban');
  assert.match((await play('S02E03'))[0].name, /第2季\(2027\).*from douban.*第3集$/);
  assert.match((await play('S01E01'))[0].name, /\(2026\).*from 360.*第1集$/);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, 'douban');
  globals.searchCache.clear();
  globals.lastSelectMap.clear();
  getSourceByKey('douban').search.mock.mockImplementation(async keyword => keyword === title ? [edition('douban', `${title}第2季`, 2013, 1010)] : []);
  assert.deepEqual(await play('S02E02'), []);
});

test('FongMi rejects a cached edition that changed under the same source and anime ID', async t => {
  const { kanSearch } = setup(t);
  await play(1);
  const saved = globals.animes.find(anime => anime.source === '360');
  const old = { ...saved, animeTitle: saved.animeTitle.replace('(2026)', ' 2012') };
  addAnime(old);
  setSearchCache(title, [old], new Map([[old.animeId, old]]));

  assert.match((await play(2))[0].name, /\(2026\).*from 360.*第2集$/);
  assert.equal(kanSearch.callCount(), 2);
});

test('FongMi keeps matching a cached title with a missing year and a generated start date', async t => {
  const { kanSearch } = setup(t);
  const year = new Date().getFullYear() - 1;
  const requestedTitle = `${title}(${year})`;
  const anime = edition('360', title, year, 1002);
  const source = getSourceByKey('360');
  source.search.mock.mockImplementation(async keyword => keyword === title ? [anime] : []);
  await play(1, requestedTitle);
  const saved = globals.animes.find(anime => anime.source === '360');
  const withoutYear = { ...saved, animeTitle: `${title}(N/A)【电视剧】from 360`, startDate: generateValidStartDate(undefined) };
  addAnime(withoutYear);
  setSearchCache(title, [withoutYear], new Map([[withoutYear.animeId, withoutYear]]));

  assert.match((await play(2, requestedTitle))[0].name, /\(N\/A\).*from 360.*第2集$/);
  assert.equal(kanSearch.callCount(), 1);
});

test('FongMi keeps separate source preferences for years that map to the same title', async t => {
  const { episodeLists, doubanSearch, kanSearch } = setup(t);
  episodeLists.douban.unshift(1);
  const old = edition('douban', title, 2012, 1001);
  getSourceByKey('douban').search.mock.mockImplementation(async keyword => keyword === title ? [old] : []);
  const oldTitle = `${title}(2012)`;
  Globals.envs.titleMappingTable.set(playerTitle, title);
  Globals.envs.titleMappingTable.set(oldTitle, title);
  assert.match((await play(1))[0].name, /\(2026\).*from 360/);
  assert.match((await play(1, oldTitle))[0].name, /\(2012\).*from douban/);

  globals.searchCache.clear();
  assert.equal(getFongmiAutomaticPreference(title, 2026)?.source, '360');
  assert.equal(getFongmiAutomaticPreference(title, 2012)?.source, 'douban');
  assert.match((await play(2))[0].name, /\(2026\).*from 360/);
  assert.match((await play(2, oldTitle))[0].name, /\(2012\).*from douban/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 1);

  await correctSource(globals.animes.find(anime => anime.source === 'douban'), title);
  assert.match((await play(2))[0].name, /\(2026\).*from 360/);
  assert.match((await play(2, oldTitle))[0].name, /\(2012\).*from douban/);
});

test('FongMi continues to the next keyword when the first second-season result lacks the episode', async t => {
  setup(t);
  const partial = edition('douban', `${title}第2季`, 2027, 1009);
  const complete = edition('douban', `${title}第2季`, 2027, 1010);
  const adapter = getSourceByKey('douban');
  adapter.search.mock.mockImplementation(async keyword => [keyword === title ? partial : complete]);
  adapter.handleAnimes.mock.mockImplementation(async (results, _keyword, candidates, details) => {
    for (const anime of results) {
      const number = anime === partial ? 1 : 2;
      const links = [{ title: `【qq】 第${number}集`, url: `https://v.qq.com/x/cover/douban/s2e${number}.html` }];
      addAnime({ ...anime, links }, details);
      candidates.push(anime);
    }
  });

  assert.match((await play('S02E02'))[0].name, /第2季\(2027\).*第2集$/);
  assert.equal(adapter.search.mock.callCount(), 2);
});

test('FongMi reuses an existing title-only source preference when its edition matches', async t => {
  const { doubanSearch, kanSearch } = setup(t);
  await play(1);
  const saved = getFongmiAutomaticPreference(playerTitle);
  globals.lastSelectMap.clear();
  globals.lastSelectMap.set(`\0fongmi:${title}`, saved);
  Globals.envs.titleMappingTable.set(playerTitle, title);
  globals.searchCache.clear();

  assert.match((await play(2))[0].name, /\(2026\).*from 360/);
  assert.equal(getFongmiAutomaticPreference(title, 2012), null);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 1);
});

test('FongMi ignores a second season from before the remembered first season', async t => {
  const { episodeLists, doubanSearch } = setup(t);
  assert.match((await play('S01E01'))[0].name, /\(2026\).*from 360/);
  const old = edition('360', `${title}第2季`, 2013, 1008);
  const sequel = edition('douban', `${title}第2季`, 2027, 1009);
  episodeLists.douban.unshift(1);
  getSourceByKey('360').search.mock.mockImplementation(async keyword => keyword === title ? [old] : []);
  getSourceByKey('douban').search.mock.mockImplementation(async keyword => keyword === title ? [sequel] : []);
  globals.searchCache.clear();

  assert.match((await play('S02E01'))[0].name, /第2季\(2027\).*from douban/);
  assert.equal(doubanSearch.callCount(), 2);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, '360');
});

test('FongMi rejects a same-year spinoff during cached and live fallback', async t => {
  setup(t);
  const spinoff = edition('douban', `${title}【外传】`, 2026, 1001);
  getSourceByKey('douban').search.mock.mockImplementation(async keyword => keyword === title ? [spinoff] : []);

  assert.match((await play(1))[0].name, /from 360/);
  assert.deepEqual(await play(3), []);
  globals.searchCache.clear();
  assert.deepEqual(await play(3), []);
});

test('FongMi remembers the first automatic result under the playback title and reuses that source', async t => {
  const { episodeLists, doubanSearch, kanSearch } = setup(t);
  assert.match((await play(1))[0].name, /from 360 - .*第1集$/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 1);
  assert.deepEqual(getFongmiAutomaticPreference(playerTitle), {
    animeId: 1002, source: '360', animeTitle: `${title}(2026)【电视剧】from 360`, keyword: title
  });
  assert.deepEqual(getPreferAnimeId(playerTitle), [null, null, null]);

  globals.searchCache.clear();
  assert.match((await play(2))[0].name, /from 360 - .*第2集$/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 1);

  episodeLists['360'].push(3);
  assert.match((await play(3))[0].name, /from 360 - .*第3集$/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 2);

  episodeLists['360'].push(4);
  assert.match((await play(4))[0].name, /from 360 - .*第4集$/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 3);
});

test('FongMi keeps a manual correction ahead of an earlier automatic source', async t => {
  const { doubanSearch, kanSearch } = setup(t);
  await play(1);
  await correctSource(globals.animes.find(anime => anime.source === 'douban'));

  Globals.envs.titleMappingTable.set(playerTitle, '另一部电视剧');
  assert.match((await play(2))[0].name, /from douban - .*第2集$/);
  globals.animes = [];
  globals.searchCache.clear();
  assert.match((await play(3))[0].name, /from douban - .*第3集$/);
  assert.equal(doubanSearch.callCount(), 2);
  assert.equal(kanSearch.callCount(), 1);
  const saved = globals.lastSelectMap.get(playerTitle);
  assert.equal(saved.sourceBySeason.default, 'douban');
  assert.equal(saved.explicitBySeason.default, true);
});

test('FongMi can reuse the automatic source from a search snapshot after the detail is evicted', async t => {
  const { doubanSearch, kanSearch } = setup(t);
  await play(1);
  globals.animes = [];
  assert.match((await play(2))[0].name, /from 360 - .*第2集$/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 1);
});

test('FongMi falls back for a missing episode without replacing the saved source', async t => {
  const { episodeLists, doubanSearch, kanSearch } = setup(t);
  await play(1);
  globals.searchCache.clear();

  assert.match((await play(3))[0].name, /from douban - .*第3集$/);
  assert.equal(doubanSearch.callCount(), 2);
  assert.equal(kanSearch.callCount(), 2);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, '360');

  episodeLists['360'].push(4);
  assert.match((await play(4))[0].name, /from 360 - .*第4集$/);
  assert.equal(doubanSearch.callCount(), 2);
  assert.equal(kanSearch.callCount(), 3);
});

test('FongMi skips cached fallback episodes from a disabled source', async t => {
  const { kanSearch, doubanSearch } = setup(t);
  await play(1);
  globals.sourceOrderArr = ['360'];

  assert.deepEqual(await play(3), []);
  assert.ok(kanSearch.callCount() > 1);
  assert.equal(doubanSearch.callCount(), 1);
});

test('FongMi skips episodes from a different edition during cached and live fallback', async t => {
  setup(t);
  getSourceByKey('douban').search.mock.mockImplementation(async keyword => keyword === title ? [{
    animeId: 1001, bangumiId: 'douban-show', animeTitle: `${title}(2012)【电视剧】from douban`, type: '电视剧', source: 'douban'
  }] : []);

  assert.match((await play(1))[0].name, /\(2026\).*from 360/);
  assert.deepEqual(await play(3), []);
  globals.searchCache.clear();
  assert.deepEqual(await play(3), []);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, '360');
});

test('FongMi retries the same episode after the sources publish it', async t => {
  const { episodeLists, kanSearch } = setup(t);
  await play(1);
  assert.deepEqual(await play(4), []);
  const searches = kanSearch.callCount();

  episodeLists['360'].push(4);
  assert.match((await play(4))[0].name, /from 360 - .*第4集$/);
  assert.equal(kanSearch.callCount(), searches + 1);
});

test('FongMi finds the requested season on the remembered source', async t => {
  const { doubanSearch } = setup(t);
  const adapter = getSourceByKey('360');
  let seasons = [1, 2];
  adapter.search.mock.mockImplementation(async keyword => keyword === title ? seasons.map(season => ({
    animeId: 1100 + season,
    bangumiId: `360-season-${season}`,
    animeTitle: `${title}${season === 2 ? '第2季(2027)' : '(2026)'}【电视剧】from 360`,
    type: '电视剧',
    source: '360'
  })) : []);
  adapter.handleAnimes.mock.mockImplementation(async (results, _keyword, candidates, details) => {
    for (const anime of results) {
      const links = [{ title: '【qq】 第1集', url: `https://v.qq.com/x/cover/${anime.bangumiId}/ep1.html` }];
      addAnime({ ...anime, links }, details);
      candidates.push(anime);
    }
  });

  assert.match((await play('S01E01'))[0].name, /测试电视剧\(2026\).*from 360/);
  assert.match((await play('S02E01'))[0].name, /第2季.*from 360/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, '360');

  globals.searchCache.clear();
  seasons = [1];
  assert.deepEqual(await play('S02E01'), []);
});

test('FongMi recognizes an ordinary episode title containing the word 特别 and skips explicit extras', async t => {
  setup(t);
  const adapter = getSourceByKey('360');
  adapter.handleAnimes.mock.mockImplementation(async (results, _keyword, candidates, details) => {
    for (const anime of results) {
      const links = ['第1集', '第2集 特别的礼物', '【花絮】第3集', '第4集 预告 下集看点'].map((episode, index) => ({
        title: `【qq】 ${episode}`, url: `https://v.qq.com/x/cover/360/ep${index + 1}.html`
      }));
      addAnime({ ...anime, links }, details);
      candidates.push(anime);
    }
  });
  getSourceByKey('douban').search.mock.mockImplementation(async () => []);

  await play(1);
  assert.match((await play(2))[0].name, /from 360 - 【qq】 第2集 特别的礼物$/);
  assert.deepEqual(await play(3), []);
  assert.deepEqual(await play(4), []);
});

test('FongMi can retrieve an explicitly requested member edition from a remembered source', async t => {
  const { kanSearch, doubanSearch } = setup(t);
  const adapter = getSourceByKey('360');
  adapter.handleAnimes.mock.mockImplementation(async (results, _keyword, candidates, details) => {
    for (const anime of results) {
      const links = ['第1集', '第2集', '第2集 会员版'].map((label, index) => ({
        title: `【qq】 ${label}`, url: `https://v.qq.com/x/cover/360/episode${index + 1}.html`
      }));
      addAnime({ ...anime, links }, details);
      candidates.push(anime);
    }
  });
  await play(1);

  for (const label of ['第2集 会员版', 'S01E02 会员版', '第2集【会员版】', '第2集会员版']) {
    assert.match((await play(label))[0]?.name ?? '', /from 360 - 【qq】 第2集 会员版$/, label);
  }
  assert.match((await play(2))[0].name, /from 360 - 【qq】 第2集$/);
  assert.equal(kanSearch.callCount(), 1);

  globals.animes = [];
  globals.searchCache.clear();
  assert.match((await play('S01E02 会员版.mp4'))[0]?.name ?? '', /from 360 - 【qq】 第2集 会员版$/);
  assert.equal(kanSearch.callCount(), 2);
  assert.equal(doubanSearch.callCount(), 1);
});

test('FongMi retries the same episode on a manually selected source', async t => {
  const { episodeLists, kanSearch } = setup(t);
  await play(1);
  await correctSource(globals.animes.find(anime => anime.source === '360'));

  assert.deepEqual(await play(3), []);
  const searches = kanSearch.callCount();
  episodeLists['360'].push(3);
  assert.match((await play(3))[0].name, /from 360 - .*第3集$/);
  assert.equal(kanSearch.callCount(), searches + 1);
  assert.equal(globals.lastSelectMap.get(playerTitle).sourceBySeason.default, '360');
});

test('FongMi tries the general snapshot when the manual source snapshot is missing an episode', async t => {
  const { kanSearch } = setup(t);
  await play(1);
  const anime = globals.animes.find(anime => anime.source === '360');
  await correctSource(anime);
  setSearchCache(`${title}::fongmi-source:360`, [anime], new Map([[anime.animeId, anime]]));
  const link = { id: 15003, title: '【qq】 第3集', url: 'https://v.qq.com/x/cover/360/episode3.html' };
  const complete = { ...anime, links: [...anime.links, link] };
  setSearchCache(title, [complete], new Map([[complete.animeId, complete]]));
  globals.animes = [];
  getSourceByKey('360').search.mock.mockImplementation(async () => []);

  assert.match((await play(3))[0].url, /\/15003\?format=xml$/);
  assert.equal(kanSearch.callCount(), 1);
});

for (const year of [2026, 2012]) {
  test(`FongMi considers a manual correction on the remembered keyword for edition ${year}`, async t => {
    const { episodeLists, kanSearch, doubanSearch } = setup(t);
    await play(1);
    const douban = globals.animes.find(anime => anime.source === 'douban');
    douban.animeTitle = douban.animeTitle.replace('(2026)', `(${year})`);
    await correctSource(douban, title);

    assert.match((await play(2, title))[0].name, /from douban - .*第2集$/);
    assert.match((await play(2))[0].name, year === 2026 ? /from douban - .*第2集$/ : /from 360 - .*第2集$/);
    assert.equal(kanSearch.callCount(), 1);
    assert.equal(doubanSearch.callCount(), 1);
    if (year !== 2026) {
      episodeLists['360'].push(3);
      assert.match((await play(3))[0].name, /from 360 - .*第3集$/);
      assert.equal(doubanSearch.callCount(), 1);
    }
  });
}

test('FongMi retains a verified manual alias after the details and search snapshots are evicted', async t => {
  const { kanSearch, doubanSearch } = setup(t);
  await play(1);
  await correctSource(globals.animes.find(anime => anime.source === 'douban'), title);

  globals.lastSelectMap = new Map(Object.entries(JSON.parse(JSON.stringify(Object.fromEntries(globals.lastSelectMap)))));
  globals.animes = globals.animes.filter(anime => anime.source !== 'douban');
  globals.searchCache.clear();
  assert.match((await play(2))[0].name, /from douban - .*第2集$/);
  assert.equal(kanSearch.callCount(), 1);
  assert.equal(doubanSearch.callCount(), 2);
});

test('FongMi clears a verified alias when the manual choice changes editions', async t => {
  setup(t);
  await play(1);
  const anime = globals.animes.find(anime => anime.source === 'douban');
  await correctSource(anime, title);
  assert.match((await play(2))[0].name, /from douban/);

  const remake = { ...anime, animeId: 2012, bangumiId: 'douban-2012', animeTitle: anime.animeTitle.replace('(2026)', '(2012)') };
  addAnime(remake);
  await correctSource(globals.animes.find(anime => anime.animeId === 2012), title);
  globals.searchCache.clear();
  globals.animes = globals.animes.filter(anime => anime.source === '360');
  assert.match((await play(2))[0].name, /from 360/);
});

test('FongMi remembers the source alongside a title platform rule and falls back for a missing platform', async t => {
  const { platforms, doubanSearch, kanSearch, episodeLists } = setup(t);
  globals.titlePlatformMap = new Map([[playerTitle, 'qq']]);
  episodeLists['360'].push(3);
  platforms.set('360:3', 'imgo');

  assert.match((await play(1))[0].name, /from 360 - 【qq】 第1集$/);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, '360');
  globals.searchCache.clear();
  assert.match((await play(2))[0].name, /from 360 - 【qq】 第2集$/);
  assert.equal(doubanSearch.callCount(), 1);
  assert.equal(kanSearch.callCount(), 1);

  assert.match((await play(3))[0].name, /from douban - 【qq】 第3集$/);
  assert.equal(doubanSearch.callCount(), 2);
  assert.equal(kanSearch.callCount(), 2);
  assert.equal(getFongmiAutomaticPreference(playerTitle)?.source, '360');
});

test('FongMi skips automatic preference writes when remembering is disabled or no episode matches', async t => {
  await t.test('disabled', async t => {
    setup(t, false);
    assert.match((await play(1))[0].name, /from 360/);
    globals.rememberLastSelect = true;
    assert.equal(getFongmiAutomaticPreference(playerTitle), null);
  });
  await t.test('missing episode', async t => {
    setup(t);
    await play(4);
    assert.equal(getFongmiAutomaticPreference(playerTitle), null);
  });
});
