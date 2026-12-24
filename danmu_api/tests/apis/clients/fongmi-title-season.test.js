import assert from 'node:assert/strict';
import test from 'node:test';
import { getFongmiDanmaku } from '../../../apis/clients/fongmi-api.js';
import { resolveFongmiTitleSeason } from '../../../apis/clients/fongmi-ordinal-candidate.js';
import { Globals, globals } from '../../../configs/globals.js';
import { getSourceByKey } from '../../../sources/registry.js';
import { setSearchCache } from '../../../utils/cache-util.js';
import { mockPublicDns } from '../../helpers/context.js';

const filename = '[1.61GB] 奔跑吧兄弟 - S05E05 - WEB1080P.20170512.保卫黄河.mp4';
const correctedTitle = '奔跑吧第一季';

function makeAnime(animeId, title, episodeTitle) {
  return {
    animeId,
    bangumiId: `variety-${animeId}`,
    animeTitle: `${title}【综艺】from tencent`,
    type: '综艺',
    source: 'tencent',
    links: [{ id: animeId + 10000, title: `【qq】 ${episodeTitle}`, url: `https://v.qq.com/x/cover/test/ep${animeId}.html` }]
  };
}

function resetState() {
  Globals.init({ LOG_LEVEL: 'error', SOURCE_ORDER: 'tencent', ENABLE_ANIME_EPISODE_FILTER: 'false' });
  globals.aiValid = false;
  globals.localCacheValid = globals.redisValid = globals.localRedisValid = false;
  globals.animes = [];
  globals.episodeIds = [];
  globals.searchCache.clear();
  globals.lastSelectMap.clear();
}

function seedSearch(name, results) {
  setSearchCache(name, results, new Map(results.map(item => [item.bangumiId, item])));
}

async function getItems(name, episode = filename) {
  const url = new URL(`https://test.invalid/api/v2/fongmi/danmaku?${new URLSearchParams({ name, episode })}`);
  const response = await getFongmiDanmaku(url, new Request(url));
  assert.equal(response.status, 200);
  return response.json();
}

function expected(anime) {
  const [link] = anime.links;
  return [{ name: `${anime.animeTitle} - ${link.title}`, url: `https://test.invalid/api/v2/comment/${link.id}?format=xml` }];
}

test('FongMi uses the corrected title season for the dated Running Man filename', async () => {
  resetState();
  globals.lastSelectMap.set('奔跑吧', { fongmiCorrectedTitle: correctedTitle });
  const first = makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12');
  const fifth = makeAnime(5, '奔跑吧 第五季(2021)', '第5期 2021-05-21');
  seedSearch(correctedTitle, [fifth, first]);

  assert.deepEqual(await getItems('奔跑吧'), expected(first));
  assert.deepEqual(await getItems('奔跑吧', '奔跑吧兄弟.S05.20170512.第5期.保卫黄河.mp4'), expected(first));
});

test('FongMi tries the original search when the corrected search only returns another season', async () => {
  resetState();
  globals.lastSelectMap.set('奔跑吧', { fongmiCorrectedTitle: correctedTitle });
  const first = makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12');
  const fifth = makeAnime(5, '奔跑吧 第五季(2021)', '第5期 2021-05-21');
  seedSearch(correctedTitle, [fifth]);
  seedSearch('奔跑吧', [first]);

  assert.deepEqual(await getItems('奔跑吧'), expected(first));
});

test('FongMi tries other sources when the preferred source only returns another season', async () => {
  resetState();
  globals.sourceOrderArr = ['tencent', 'youku'];
  globals.lastSelectMap.set(correctedTitle, { sourceBySeason: { default: 'tencent' } });
  const first = { ...makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12'), source: 'youku' };
  const fifth = makeAnime(5, '奔跑吧 第五季(2021)', '第5期 2021-05-21');
  seedSearch(`${correctedTitle}::fongmi-source:tencent`, [fifth]);
  seedSearch(`${correctedTitle}::fongmi-source-fallback:tencent:youku`, [first]);

  assert.deepEqual(await getItems(correctedTitle), expected(first));
});

test('FongMi checks a candidate alias for its season when the display title has no season', async () => {
  resetState();
  const fifth = { ...makeAnime(5, '奔跑吧(2021)', '第5期'), aliases: ['奔跑吧 第五季'] };
  seedSearch(correctedTitle, [fifth]);

  assert.deepEqual(await getItems(correctedTitle, 'S05E05.mp4'), []);
});

test('FongMi keeps a season-unknown candidate whose alias is a numeric title', async () => {
  resetState();
  const anime = { ...makeAnime(1, '不存在的战区(2021)', '第5集'), aliases: ['86'] };
  seedSearch('不存在的战区第二季', [anime]);

  assert.deepEqual(await getItems('不存在的战区 第二季', 'S02E05.mp4'), expected(anime));
});

test('FongMi keeps the episode number when a matching season is separated by an underscore', async () => {
  resetState();
  const first = makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12');
  const wrongIssue = makeAnime(2, '奔跑吧 第一季(2017)', '第4期 2017-05-12');
  seedSearch(correctedTitle, [{ ...first, links: [...wrongIssue.links, ...first.links] }]);

  assert.deepEqual(await getItems(correctedTitle, '奔跑吧.S01_E05.20170512.mp4'), expected(first));
});

test('FongMi matches the date when a filename only has a labeled aspect ratio and no issue', async () => {
  resetState();
  const first = makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12');
  seedSearch(correctedTitle, [first]);

  assert.deepEqual(await getItems(correctedTitle, '奔跑吧.AR 16x9.20170512.mp4'), expected(first));
});

test('FongMi prefers a clear numbered episode over a bare aspect ratio', async () => {
  resetState();
  const first = makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12');
  const otherIssue = makeAnime(2, '奔跑吧 第一季(2017)', '第9期 2017-05-12');
  seedSearch(correctedTitle, [{ ...first, links: [...otherIssue.links, ...first.links] }]);

  for (const raw of ['奔跑吧.16x9.2x05.20170512.mp4', '奔跑吧.S05.16x9.2x05.20170512.mp4']) {
    assert.deepEqual(await getItems(correctedTitle, raw), expected(first), raw);
  }
});

test('FongMi uses the corrected title season on the manual cache path', async t => {
  resetState();
  const first = makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12');
  globals.animes = [first];
  globals.lastSelectMap.set('奔跑吧', {
    fongmiCorrectedTitle: correctedTitle,
    preferBySeason: { default: first.animeId },
    sourceBySeason: { default: first.source },
    explicitBySeason: { default: true }
  });
  const search = t.mock.method(getSourceByKey('tencent'), 'search', async () => assert.fail('unexpected search'));

  assert.deepEqual(await getItems('奔跑吧'), expected(first));
  assert.equal(search.mock.callCount(), 0);
});

test('FongMi sends the corrected title and normalized file to AI when multiple sources match', async t => {
  resetState();
  mockPublicDns(t);
  globals.aiValid = true;
  globals.aiApiKey = 'test-key';
  globals.aiBaseUrl = 'https://ai.invalid';
  globals.lastSelectMap.set('奔跑吧', { fongmiCorrectedTitle: correctedTitle });
  const first = makeAnime(1, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12');
  const second = { ...makeAnime(2, '奔跑吧 第一季(2017)', '第5期：保卫黄河 2017-05-12'), source: 'youku' };
  const otherYear = makeAnime(3, '奔跑吧 第一季(2020)', '第5期 2020-05-12');
  seedSearch(correctedTitle, [otherYear, first, second]);
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.equal(payload.name, correctedTitle);
    assert.match(payload.episodeRaw, /S1E05.*20170512.*保卫黄河/);
    assert.equal(payload.groups.length, 2);
    assert.ok(payload.groups.every(group => group.animeTitle.includes('(2017)')));
    return Response.json({ choices: [{ message: { content: '{"candidateId":"10001"}' } }] });
  });

  assert.deepEqual(await getItems('奔跑吧'), expected(first));
  assert.equal(fetch.mock.callCount(), 1);
});

test('FongMi prefers the title season and falls back to the filename season for a bare title', async () => {
  resetState();
  const first = makeAnime(1, '测试综艺 第一季(2017)', '第5期');
  const second = makeAnime(2, '测试综艺 第二季(2018)', '第5期');
  seedSearch('测试综艺', [first, second]);
  seedSearch('测试综艺第二季', [first, second]);

  assert.deepEqual(await getItems('测试综艺 第二季', 'S01E05.mp4'), expected(second));
  assert.deepEqual(await getItems('测试综艺 第二季', '第5期.mp4'), expected(second));
  assert.deepEqual(await getItems('测试综艺', 'S01E05.mp4'), expected(first));
});

test('FongMi treats the explicit S00 title as specials even when the filename has a normal season', async () => {
  resetState();
  const regular = makeAnime(1, '测试综艺 第一季(2017)', '第5期');
  const special = makeAnime(2, '测试综艺 特别篇(2017)', '第5期');
  seedSearch('测试综艺S00', [regular, special]);

  assert.deepEqual(await getItems('测试综艺 S00', 'S01E05.mp4'), expected(special));
});

test('FongMi normalizes only season markers, retaining the issue and episode details', () => {
  for (const [raw, normalized] of [
    ['ShowS05E05.20170512.mp4', 'ShowS2E05.20170512.mp4'],
    ['DTS5.1 - 5x05.mp4', 'DTS5.1 - S2E05.mp4'],
    ['16x9 - Show.S05E05.20170512.mp4', '16x9 - Show.S2E05.20170512.mp4'],
    ['2x05.20170512.mp4', 'S2E05.20170512.mp4'],
    ['16x9.mp4', 'S2E9.mp4'],
    ['AR 16x9 2x05.20170512.mp4', '  S2E05.20170512.mp4'],
    ['第5季第5期下 20170512', '第2季第5期下 20170512'],
    ['Show.S05.2017.05.12.第5期', 'Show.第2季.2017.05.12.第5期'],
    ['Season 5 EP05', '第2季 EP05'],
    ['S02E05.mp4', 'S02E05.mp4'],
    ['第5期下 20170512', '第5期下 20170512']
  ]) {
    assert.equal(resolveFongmiTitleSeason('测试综艺 第二季', raw).episode, normalized);
  }
  assert.equal(resolveFongmiTitleSeason('测试综艺 第5期', 'S01E05'), null);
  assert.equal(resolveFongmiTitleSeason('测试综艺2024', 'S01E05'), null);
});
