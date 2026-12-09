import assert from 'node:assert/strict';
import test from 'node:test';
import { getFongmiDanmaku } from '../../../apis/clients/fongmi-api.js';
import { handleFongmiManualCorrection } from '../../../apis/clients/fongmi-manual-correction.js';
import { Globals, globals } from '../../../configs/globals.js';
import { getSourceByKey } from '../../../sources/registry.js';
import { addAnime, getLastSearch } from '../../../utils/cache-util.js';
import { handleRequest } from '../../../worker.js';

const originalName = '【电视剧】天龙八部6个版本【收藏版】';
const searchName = '天龙八部';
const anime = {
  animeId: 226341,
  bangumiId: '226341',
  animeTitle: '天龙八部之六脉神剑[普通话版](1982)【电视剧】from 360',
  source: '360',
  type: '电视剧'
};
const links = [
  { id: 10434, title: '【qq】 第10集', url: 'https://v.qq.com/x/cover/test/episode10.html' },
  { id: 10436, title: '【qq】 第12集', url: 'https://v.qq.com/x/cover/test/episode12.html' }
];
const env = { LOG_LEVEL: 'error', TOKEN: 'fongmi-test-token', SOURCE_ORDER: '360' };
const clientIp = '127.0.0.1';

function request(path, init) {
  return new Request(`https://test.invalid/fongmi-test-token/api/v2/${path}`, init);
}

function autoRequest(episode) {
  return request(`fongmi/danmaku?${new URLSearchParams({ name: originalName, episode })}`);
}

function resetState() {
  Globals.init(env);
  globals.localCacheValid = globals.redisValid = globals.localRedisValid = false;
  globals.animes = [];
  globals.episodeIds = [];
  globals.episodeNum = 12000;
  globals.searchCache.clear();
  globals.favoriteCache.clear();
  globals.commentCache.clear();
  globals.lastSelectMap.clear();
  globals.requestHistory.clear();
}

function correctionRequest() {
  return request('fongmi/manual-correction', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ originalName, searchName, animeId: anime.animeId, source: anime.source, episodeId: 10434 })
  });
}

test('worker uses the remembered 360 entry from animes and keeps its episode ID and token', async t => {
  resetState();
  const cached = { ...anime, links };
  globals.animes = [{ ...cached, animeId: 226340, animeTitle: '同编号的其他来源', source: 'youku',
    links: [{ ...links[1], id: 10435, url: 'https://v.youku.com/v_show/test.html' }] }, cached];
  const source = getSourceByKey('360');
  t.mock.method(source, 'search', async () => { throw new Error('unexpected 360 search'); });
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/get/localDanmu:index');
    return Response.json({ result: null });
  });

  const correction = await handleRequest(correctionRequest(), env, 'test', clientIp);
  assert.equal((await correction.json()).remembered, true);
  const response = await handleRequest(autoRequest('[782.19MB] 天龙八部Ⅰ六脉神剑(82版).12.mp4'), env, 'test', clientIp);
  assert.equal(response.status, 200);
  const items = await response.json();
  assert.deepEqual(items, [{
    name: `${anime.animeTitle} - ${links[1].title}`,
    url: 'https://test.invalid/fongmi-test-token/api/v2/comment/10436?format=xml'
  }]);
  assert.equal(source.search.mock.callCount(), 0);
  assert.equal(globals.searchCache.size, 0);
  assert.equal(globals.animes[1], cached);
  assert.equal(getLastSearch(clientIp).episodeId, 10436);

  const tencent = getSourceByKey('tencent');
  t.mock.method(tencent, 'getComments', async url => {
    assert.equal(url, links[1].url);
    return [{ p: '12,1,16777215,qq', m: '第12集弹幕' }];
  });
  const comment = await handleRequest(new Request(items[0].url), env, 'test', clientIp);
  assert.equal(comment.status, 200);
  assert.match(await comment.text(), /第12集弹幕/);
  assert.equal(tencent.getComments.mock.callCount(), 1);
  assert.equal(globals.lastSelectMap.get(originalName).preferBySeason.default, String(anime.animeId));
});

for (const { description, cachedLinks, explicit = true, input = '第12集', cachedAnime = anime } of [
  { description: 'the remembered anime was evicted', cachedLinks: null },
  { description: 'the requested episode is missing', cachedLinks: links.slice(0, 1) },
  { description: 'the cached episode number is ambiguous', cachedLinks: [...links, { ...links[1], id: 10437, title: '【qq】 第十二集', url: 'https://v.qq.com/x/cover/test/alt12.html' }] },
  { description: 'the saved result was only an automatic preference', cachedLinks: links, explicit: false },
  { description: 'the cache belongs to another season', cachedLinks: links, input: 'S01E12', cachedAnime: { ...anime, animeTitle: '天龙八部 第二季(1982)【电视剧】from 360' } }
]) {
  test(`FongMi searches 360 when ${description}`, async t => {
    resetState();
    if (cachedLinks) globals.animes = [{ ...cachedAnime, links: cachedLinks }];
    if (explicit) {
      assert.equal((await (await handleFongmiManualCorrection(correctionRequest())).json()).remembered, true);
    } else {
      globals.lastSelectMap.set(originalName, { fongmiCorrectedTitle: searchName,
        preferBySeason: { default: String(anime.animeId) }, sourceBySeason: { default: anime.source } });
    }

    const source = getSourceByKey('360');
    t.mock.method(source, 'search', async () => [anime]);
    t.mock.method(source, 'handleAnimes', async (results, keyword, candidates, details) => {
      assert.equal(keyword, searchName);
      assert.equal(addAnime({ ...results[0], links }, details), true);
      candidates.push(results[0]);
    });

    const req = autoRequest(input);
    const items = await (await getFongmiDanmaku(new URL(req.url), req)).json();
    assert.equal(source.search.mock.callCount(), 1);
    assert.deepEqual(items, [{
      name: `${anime.animeTitle} - ${links[1].title}`,
      url: 'https://test.invalid/fongmi-test-token/api/v2/comment/12002?format=xml'
    }]);
  });
}

const variety = {
  animeId: 2726332,
  bangumiId: 'mzc00200lk7yd24',
  animeTitle: '一饭封神2(2026)【综艺】from tencent',
  source: 'tencent',
  type: '综艺'
};
const upper = { id: 11278, title: '【qq】 第3期上：爆改经典菜→小厨绝地求生', url: 'https://v.qq.com/x/cover/test/upper.html' };
const lower = { id: 11279, title: '【qq】 第3期下：爆改经典菜', url: 'https://v.qq.com/x/cover/test/lower.html' };
const datedUpper = { ...upper, title: `${upper.title} 2026-08-12期` };

for (const { description, cachedLinks, expected } of [
  { description: 'matches an undated episode by issue and part', cachedLinks: [lower, upper], expected: upper },
  { description: 'matches the date and part', cachedLinks: [lower, datedUpper], expected: datedUpper },
  { description: 'searches again when the cached date conflicts', cachedLinks: [{ ...upper, title: `${upper.title} 2026-07-29期` }] },
  { description: 'searches again when two versions match the issue and part', cachedLinks: [upper, { ...lower, title: '【qq】 第3期上：加更' }] },
  { description: 'searches again when the requested part is missing', cachedLinks: [lower] }
]) {
  test(`FongMi dated manual preference ${description}`, async t => {
    resetState();
    globals.sourceOrderArr = ['tencent'];
    globals.animes = [{ ...variety, links: cachedLinks }];
    const correction = request('fongmi/manual-correction', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ originalName: '一饭封神2026', searchName: '一饭封神',
        animeId: variety.animeId, source: variety.source, episodeId: upper.id })
    });
    assert.equal((await (await handleFongmiManualCorrection(correction)).json()).remembered, true);

    const source = getSourceByKey('tencent');
    t.mock.method(source, 'search', async () => [variety]);
    t.mock.method(source, 'handleAnimes', async (results, keyword, candidates, details) => {
      assert.equal(keyword, '一饭封神');
      assert.equal(addAnime({ ...results[0], links: [upper] }, details), true);
      candidates.push(results[0]);
    });
    const req = request(`fongmi/danmaku?${new URLSearchParams({
      name: '一饭封神2026', episode: '[1.14GB] 2026.08.12-第3期上.mp4'
    })}`);
    const items = await (await getFongmiDanmaku(new URL(req.url), req)).json();
    assert.equal(source.search.mock.callCount(), expected ? 0 : 1);
    assert.deepEqual(items, [{
      name: `${variety.animeTitle} - ${(expected ?? upper).title}`,
      url: `https://test.invalid/fongmi-test-token/api/v2/comment/${expected?.id ?? 12001}?format=xml`
    }]);
  });
}
