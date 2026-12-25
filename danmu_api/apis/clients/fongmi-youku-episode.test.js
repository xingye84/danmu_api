import assert from "node:assert/strict";
import test from "node:test";
import { Globals } from "../../configs/globals.js";
import TencentSource from "../../sources/tencent.js";
import YoukuSource from "../../sources/youku.js";
import { mockPublicDns } from "../../tests/helpers/context.js";
import { setSearchCache } from "../../utils/cache-util.js";
import { selectFongmiCandidateByAi } from "./fongmi-ai-match.js";
import { getFongmiDanmaku } from "./fongmi-api.js";

test.beforeEach(mockPublicDns);

const NAME = "炙热游戏：百厨大战";
const KEYWORD = "炙热游戏百厨大战";
const RAW = "[438.95MB] 2025.09.02-第2期上.mp4";
const ANIME = { animeId: 5390886, animeTitle: `${NAME}(2025)【综艺】from youku`, source: "youku" };

function reset() {
  Globals.init({ LOG_LEVEL: "error" });
  const globals = Globals.getConfig();
  globals.aiValid = false;
  globals.aiApiKey = "";
  globals.sourceOrderArr = ["douban", "youku"];
  globals.enableAnimeEpisodeFilter = false;
  globals.searchCache.clear();
  globals.lastSelectMap.clear();
  return globals;
}

function youkuCandidate(id, displayName, published = "2025-09-02") {
  const title = new YoukuSource()._formatEpisodeTitle({ displayName, published }, id, "variety");
  return { anime: ANIME, episode: { episodeId: id, episodeTitle: `【youku】 ${title}` } };
}

test("FongMi API matches the reported filename against Youku's sequential catalog", async t => {
  const globals = reset();
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("cached lookup must stay offline"); });
  const source = new YoukuSource();
  const displayNames = [
    "上：抢位赛", "下：潘玮柏吃牛分泌物", "下饭纯享：超级美味吃不停", "潘玮柏专访",
    "上：百厨美味发布会", "下：百厨美味发布会", "上：天价炒饭令岳云鹏深陷内疚",
    "下：全红婵哥哥做白切鸡", "下饭纯享：吃一口原地升仙"
  ];
  t.mock.method(source, "getEpisodes", async () => displayNames.map((displayName, index) => ({
    id: `video${index + 1}`,
    displayName,
    published: index < 3 ? "2025-08-27" : index < 6 ? "2025-08-28" : "2025-09-02"
  })));
  t.mock.method(source, "getShowName", async () => NAME);
  const results = [];
  const details = new Map();
  await source.handleAnimes([{
    mediaId: "cceadce908f2405c900a", title: NAME, year: 2025, type: "综艺", imageUrl: "", fromDouban: true
  }], NAME, results, details);
  setSearchCache(KEYWORD, results, details);

  const [anime] = globals.animes;
  const expected = anime.links[6];
  assert.equal(expected.title, "【youku】 第7期 2025-09-02 上：天价炒饭令岳云鹏深陷内疚");
  const url = new URL("http://localhost/api/v2/fongmi/danmaku");
  url.searchParams.set("name", NAME);
  url.searchParams.set("episode", RAW);

  for (const preference of ["none", "manual"]) {
    if (preference === "manual") {
      globals.lastSelectMap.set(NAME, {
        animeIds: [anime.animeId], preferBySeason: { default: anime.animeId },
        sourceBySeason: { default: "youku" }, explicitBySeason: { default: true }
      });
    }
    const items = await (await getFongmiDanmaku(url, new Request(url))).json();
    assert.deepEqual(items, [{
      name: `${anime.animeTitle} - ${expected.title}`,
      url: `http://localhost/api/v2/comment/${expected.id}?format=xml`
    }], preference);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("FongMi prefers an existing period match and can recover from a conflicting Youku list entry", async () => {
  const globals = reset();
  const expected = youkuCandidate(7, "上：天价炒饭");
  const samePeriod = youkuCandidate(2, "上：另一集", "2025-08-27");
  const candidates = [samePeriod, expected];
  assert.equal(await selectFongmiCandidateByAi(globals, NAME, RAW, candidates), expected);

  const strict = youkuCandidate(2, "上：天价炒饭");
  assert.equal(await selectFongmiCandidateByAi(globals, NAME, RAW, [expected, strict]), strict);
});

test("FongMi preserves explicit periods from Youku and other sources", async () => {
  const globals = reset();
  const tencent = new TencentSource();
  const tencentTitle = tencent.buildEpisodeTitle({ playTitle: "第7期 2025-09-02 上：天价炒饭" });
  const candidatesWithOfficialPeriods = [
    youkuCandidate(7, "第7期 上：天价炒饭"),
    youkuCandidate(7, "上：第7期 天价炒饭"),
    { anime: { ...ANIME, source: "tencent" }, episode: { episodeId: 7, episodeTitle: `【tencent】 ${tencentTitle}` } },
    { anime: { ...ANIME, source: "iqiyi" }, episode: { episodeId: 7, episodeTitle: "【qiyi】 第7期 2025-09-02 上：天价炒饭" } }
  ];
  for (const candidate of candidatesWithOfficialPeriods) {
    const candidates = [candidate];
    assert.equal(await selectFongmiCandidateByAi(globals, NAME, RAW, candidates), null, candidate.episode.episodeTitle);
    assert.deepEqual(candidates, []);
  }
});

test("FongMi requires a unique Youku main episode with the requested date and part", async () => {
  const globals = reset();
  const upper = youkuCandidate(7, "上：天价炒饭");
  for (const [raw, candidates] of [
    [RAW, [upper, youkuCandidate(8, "上：另一条正片")]],
    [RAW, [upper, youkuCandidate(8, "第8期 上：另一条正片")]],
    [RAW, [youkuCandidate(8, "下：全红婵哥哥做白切鸡")]],
    [RAW, [youkuCandidate(8, "上：天价炒饭（纯享版）")]],
    [RAW, [youkuCandidate(8, "上：天价炒饭", "2024-09-02")]],
    ["09.02-第2期上.mp4", [upper]],
    ["2025.09.02-第2期.mp4", [upper]],
    ["2025.09.02-第2期上花絮.mp4", [upper]],
    [RAW, [{ ...upper, anime: { ...ANIME, animeTitle: "食神·百厨大战(2025)【综艺】from youku" } }]],
    [`第2季 ${RAW}`, [{ ...upper, anime: { ...ANIME, animeTitle: `${NAME}第1季(2025)【综艺】from youku` } }]]
  ]) {
    const label = `${raw} / ${candidates.map(item => item.episode.episodeTitle).join(", ")}`;
    assert.equal(await selectFongmiCandidateByAi(globals, NAME, raw, candidates), null, label);
    assert.deepEqual(candidates, [], label);
  }
});
