import { globals } from "../../configs/globals.js";
import { findUrlById, getPreferAnimeId } from "../../utils/cache-util.js";
import { jsonResponse } from "../../utils/http-util.js";
import { log } from "../../utils/log-util.js";
import { buildBangumiData, resolveCandidateSeason, searchAnime } from "../dandan-api.js";
import { matchCachedFongmiEpisode } from "./fongmi-ai-match.js";
import { normalizeFongmiDetailStoreEpisodeTitles } from "./fongmi-display-title.js";
import { getFongmiCorrectedTitle } from "./fongmi-manual-correction.js";
import { resolveFongmiTitleSeason } from "./fongmi-ordinal-candidate.js";
import { rememberFongmiSearchContext } from "./fongmi-prefer.js";

function toSearchAnimes(searchData) {
  return Array.isArray(searchData?.animes) ? searchData.animes : [];
}

/**
 * 为“剧名2”这类媒体库标题生成明确的季度搜索词。
 * @param {string[]} keywords 已清洗的 FongMi 搜索词
 * @returns {string[]} 明确季度搜索词
 */
export function buildFongmiCompactSeasonKeywords(keywords) {
  const variants = [];

  for (const keyword of keywords) {
    const seasonMatch = String(keyword || "").match(/^(.*\D)([1-9]\d?)$/);
    if (!seasonMatch) continue;

    const variant = `${seasonMatch[1]}第${seasonMatch[2]}季`;
    if (!keywords.includes(variant) && !variants.includes(variant)) {
      variants.push(variant);
    }
  }

  return variants;
}

async function searchWithSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, sources, cacheKeySuffix, preference) {
  const response = await searchAnime(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, {
    sourceOrderOverride: sources,
    cacheKeySuffix
  }, preference);
  normalizeFongmiDetailStoreEpisodeTitles(detailStore);
  return response;
}

async function searchWithDefaultSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, preference) {
  const response = await searchAnime(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, undefined, preference);
  normalizeFongmiDetailStoreEpisodeTitles(detailStore);
  return response;
}

function findFongmiManualCachedCandidate({ name, episode, season, preference }, buildItems) {
  if (!episode || globals.lastSelectMap.get(name)?.explicitBySeason?.default !== true) return null;
  const [animeId, source] = getPreferAnimeId(name);
  if (!animeId || !source) return null;

  const matches = globals.animes.filter(item => item?.source === source &&
    (String(item.animeId) === String(animeId) || String(item.bangumiId) === String(animeId)));
  if (matches.length !== 1) return null;
  const [anime] = matches;
  if (!Array.isArray(anime.links) || !anime.links.length || anime.isHiddenChild) return null;
  if (anime.links.some(link => !link)) return null;
  if (globals.enableAnimeEpisodeFilter && globals.animeTitleFilter?.test(anime.animeTitle)) return null;

  const animeSeason = resolveCandidateSeason(anime);
  if (season !== null && season !== animeSeason) return null;
  // 按剧优选的后续季度可能需要其他候选和季边界来换算集号。
  if (preference && (!preference.matches(anime) || animeSeason > 1)) return null;

  const details = new Map([[anime.animeId, anime]]);
  normalizeFongmiDetailStoreEpisodeTitles(details);
  const data = buildBangumiData(details.get(anime.animeId), animeId, preference?.platform);
  const candidate = matchCachedFongmiEpisode(episode, buildItems([{ anime, data }]));
  if (!candidate) return null;

  const { episodeId, url } = candidate.episode;
  if (!Number.isSafeInteger(episodeId) || !url || findUrlById(episodeId) !== url) return null;
  return candidate;
}

export function getFongmiManualCacheResponse(context, buildItems) {
  const candidate = findFongmiManualCachedCandidate(context, buildItems);
  if (!candidate) return null;

  const { episode, primaryName, clientIp, phase } = context;
  rememberFongmiSearchContext(clientIp, primaryName, candidate);
  log("info", `[Fongmi][Prefer] manual selection cache hit: animeId=${candidate.anime.animeId}, episodeId=${candidate.episode.episodeId}`);
  phase('弹幕·候选检索', {
    status: 'hit', reason: '手动选择命中剧集缓存', inputs: { episode }, outputs: { animeCount: 1 }
  });
  return jsonResponse([{
    name: `${candidate.anime.animeTitle} - ${candidate.episode.episodeTitle}`,
    url: candidate.commentUrl
  }], 200);
}

export async function searchFongmiAnimeBySourcePreference(searchUrl, preferAnimeId = null, preferSource = null, detailStore = null, targetPlatform = null, preferTitle = null, preference = undefined, matchesSeason) {
  const keyword = searchUrl.searchParams.get("keyword");
  const [, savedSource] = getPreferAnimeId(preferTitle || keyword);
  const canUsePreferredSource = savedSource && globals.sourceOrderArr.includes(savedSource);

  if (!canUsePreferredSource) {
    return searchWithDefaultSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, preference);
  }

  const preferredRes = await searchWithSourceOrder(
    searchUrl,
    preferAnimeId,
    preferSource,
    detailStore,
    targetPlatform,
    [savedSource],
    `fongmi-source:${savedSource}`,
    preference
  );
  const preferredData = await preferredRes.json();
  const preferredAnimes = toSearchAnimes(preferredData);
  if (preferredAnimes.some(anime => (!preference || preference.matches(anime)) && (!matchesSeason || matchesSeason(anime)))) {
    log("info", `[Fongmi][Prefer] search preferred source hit: keyword=${keyword}, source=${savedSource}, count=${preferredAnimes.length}`);
    return jsonResponse(preferredData, preferredRes.status);
  }

  const remainingSources = globals.sourceOrderArr.filter(source => source !== savedSource);
  log("info", `[Fongmi][Prefer] preferred source fallback: keyword=${keyword}, source=${savedSource}`);
  return searchWithSourceOrder(
    searchUrl,
    preferAnimeId,
    preferSource,
    detailStore,
    targetPlatform,
    remainingSources,
    `fongmi-source-fallback:${savedSource}:${remainingSources.join(",")}`,
    preference
  );
}

export function prepareFongmiSeasonSearch(originalName, mappedTitle, episode) {
  const name = mappedTitle || originalName;
  const primaryTitle = getFongmiCorrectedTitle(name) || name;
  const target = resolveFongmiTitleSeason(primaryTitle, episode) ?? resolveFongmiTitleSeason(originalName, episode);
  if (!target) return { episode, searchAnime: searchFongmiAnimeBySourcePreference };

  return {
    episode: target.episode,
    season: target.season,
    async searchAnime(searchUrl, animeId, source, detailStore, platform, title, preference) {
      const response = await searchFongmiAnimeBySourcePreference(searchUrl, animeId, source, detailStore, platform, title, preference, target.matches);
      if (!response.ok) return response;
      const data = await response.json();
      return jsonResponse({ ...data, animes: toSearchAnimes(data).filter(target.matches) }, response.status);
    }
  };
}
