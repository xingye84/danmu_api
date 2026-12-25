import { globals } from "../../configs/globals.js";
import { findUrlById, getSearchCache } from "../../utils/cache-util.js";
import { extractEpisodeTitle } from "../../utils/common-util.js";
import { jsonResponse } from "../../utils/http-util.js";
import { log } from "../../utils/log-util.js";
import { simplized } from "../../utils/zh-util.js";
import { buildEpisodeCatalogs, scoreAnimePlatform, searchAnime } from "../dandan-api.js";
import { extractFongmiEpisodeDate, matchCachedFongmiEpisode, matchCachedFongmiManualEpisode, selectFongmiCandidateByAi } from "./fongmi-ai-match.js";
import { normalizeFongmiDetailStoreEpisodeTitles } from "./fongmi-display-title.js";
import { belongsToFongmiSeries, getFongmiReleaseYear } from "./fongmi-edition.js";
import { getFongmiCorrectedTitle } from "./fongmi-manual-correction.js";
import { extractFongmiOrdinalSeason, findFongmiCandidateSeason, resolveFongmiTitleSeason } from "./fongmi-ordinal-candidate.js";
import { getFongmiAutomaticPreference, getFongmiPreferenceTitle, getFongmiPreferredAnime, rememberFongmiAutomaticPreference, rememberFongmiSearchContext } from "./fongmi-prefer.js";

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

async function searchWithSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, sources, cacheKeySuffix, preference, refresh = false) {
  const response = await searchAnime(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, {
    sourceOrderOverride: sources,
    cacheKeySuffix,
    forceRefresh: refresh
  }, preference, refresh ? { deferCacheWrite: true } : null);
  normalizeFongmiDetailStoreEpisodeTitles(detailStore);
  return response;
}

async function searchWithDefaultSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, preference) {
  const response = await searchAnime(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, undefined, preference);
  normalizeFongmiDetailStoreEpisodeTitles(detailStore);
  return response;
}

function matchesSavedAnime(anime, animeId, source) {
  return anime?.source === source && (String(anime.animeId) === String(animeId) || String(anime.bangumiId) === String(animeId));
}

function matchesPlatform(candidate, platform) {
  return !platform || platform.split(/[&＆]/).filter(part => part.trim()).every(part =>
    scoreAnimePlatform(candidate.anime, part, extractEpisodeTitle(candidate.episode.episodeTitle)) > 0);
}

function createEpisodeMatcher({ name, title, episode, titleSeason, releaseYear, automatic, manual, buildItems, resolveEpisodeTarget }) {
  const season = titleSeason?.season ?? extractFongmiOrdinalSeason(episode);
  const rememberedSeason = automatic && (automatic.season ?? findFongmiCandidateSeason(automatic) ?? 1);
  const rememberedYear = getFongmiReleaseYear(automatic?.animeTitle);
  const startsOnLaterSeason = !automatic && !manual && releaseYear && !titleSeason && season > 1 && season <= 50;
  const requiresEpisode = Boolean(automatic || startsOnLaterSeason);

  function matchesAnime(anime, preference, seasonYear) {
    if (anime.isHiddenChild || (preference && !preference.matches(anime))) return false;
    const candidateSeason = findFongmiCandidateSeason(anime);
    if (titleSeason && !titleSeason.matches(anime)) return false;
    if (manual) return true;

    const year = getFongmiReleaseYear(anime.animeTitle);
    if (!automatic) {
      if (startsOnLaterSeason) {
        return candidateSeason === season && (!year || year >= releaseYear) && belongsToFongmiSeries({ animeTitle: title }, anime);
      }
      return !releaseYear || !year || year === releaseYear;
    }

    const remembered = matchesSavedAnime(anime, automatic.animeId, automatic.source);
    if (!remembered && !belongsToFongmiSeries(automatic, anime)) return false;
    const effectiveSeason = candidateSeason ?? (remembered ? rememberedSeason : 1);
    if (season != null && effectiveSeason !== season) return false;

    // 第一次匹配可能发生在续季，播放标题的年份仍可用于确认第一季。
    const expectedYear = seasonYear ?? (effectiveSeason === 1 ? releaseYear : null) ??
      (effectiveSeason === rememberedSeason ? rememberedYear : null);
    if (expectedYear && year && year !== expectedYear) return false;
    return !year || !rememberedYear || (effectiveSeason - rememberedSeason) * (year - rememberedYear) >= 0;
  }

  function confirmedEpisodes(target, candidates) {
    if (!extractFongmiEpisodeDate(target)) return candidates.filter(candidate => matchCachedFongmiEpisode(target, [candidate]));

    // 日期与上下集都相同时，保留同一作品内的歧义判断。
    const byAnime = new Map();
    for (const candidate of candidates) {
      if (!byAnime.has(candidate.anime)) byAnime.set(candidate.anime, []);
      byAnime.get(candidate.anime).push(candidate);
    }
    return [...byAnime.values()].map(group => matchCachedFongmiEpisode(target, group, title)).filter(Boolean);
  }

  function inspect(snapshot, preference, seasonYear = null) {
    const animes = toSearchAnimes(snapshot.data).filter(anime => matchesAnime(anime, preference, seasonYear));
    const catalogs = [...buildEpisodeCatalogs(animes, snapshot.details, preference, snapshot.data.tmdbSeasonBoundaries)];
    const target = preference ? resolveEpisodeTarget(catalogs, episode) : episode;
    const candidates = buildItems(catalogs, episode);
    const confirmed = confirmedEpisodes(target, candidates);
    return {
      ...snapshot,
      data: { ...snapshot.data, animes },
      confirmed,
      hasEpisode: manual ? Boolean(matchCachedFongmiManualEpisode(target, candidates, name)) : confirmed.length > 0
    };
  }

  function select(candidates, target, platform) {
    const eligible = requiresEpisode ? confirmedEpisodes(target, candidates) : candidates;
    const preferred = automatic && platform && eligible.filter(candidate => matchesPlatform(candidate, platform));
    if (preferred?.length) return preferred;
    if (!automatic && !manual && releaseYear) {
      const sameYear = eligible.filter(candidate => getFongmiReleaseYear(candidate.anime.animeTitle) === releaseYear);
      if (sameYear.length) return sameYear;
    }
    return eligible;
  }

  // 用记忆源的片单确认其它季度的发行年份。
  function yearForSeason(animes) {
    if (!automatic || season == null || season === rememberedSeason) return null;
    const years = new Set(animes.filter(anime => findFongmiCandidateSeason(anime) === season)
      .map(anime => getFongmiReleaseYear(anime.animeTitle)).filter(Boolean));
    return years.size === 1 ? years.values().next().value : null;
  }

  return { inspect, select, matchesAnime, requiresEpisode, yearForSeason };
}

function readSnapshot(keyword) {
  const details = new Map();
  const animes = getSearchCache(keyword, details) || [];
  normalizeFongmiDetailStoreEpisodeTitles(details);
  return { data: { errorCode: 0, success: true, errorMessage: "", animes }, details, status: 200 };
}

function withAnimes(snapshot, animes) {
  return { ...snapshot, data: { ...snapshot.data, animes } };
}

function replyWithSnapshot(snapshot, detailStore) {
  for (const [key, detail] of snapshot.details) detailStore.set(key, detail);
  return jsonResponse(snapshot.data, snapshot.status);
}

async function fetchSourceSnapshot(searchUrl, sources, suffix, preference, refresh) {
  const details = new Map();
  const response = await searchWithSourceOrder(searchUrl, null, null, details, null, sources, suffix, preference, refresh);
  return { data: await response.json(), details, status: response.status };
}

async function searchRememberedSource(searchUrl, detailStore, preference, matcher, remembered, manual) {
  const { animeId, source } = remembered;
  const keyword = searchUrl.searchParams.get("keyword");
  const cleanedKeyword = globals.titleNoiseFilter ? keyword.replace(globals.titleNoiseFilter, "").trim() : keyword;
  const cacheKey = globals.animeTitleSimplified ? simplized(cleanedKeyword) : cleanedKeyword;
  const suffix = `fongmi-source:${source}`;
  const inspect = (snapshot, seasonYear) => matcher.inspect(snapshot, preference, seasonYear);
  const selectSource = snapshot => {
    const fromSource = toSearchAnimes(snapshot.data).filter(anime => anime.source === source);
    const exact = fromSource.filter(anime => matchesSavedAnime(anime, animeId, source));
    const saved = inspect(withAnimes(snapshot, exact));
    return manual || hasPreferredEpisode(saved) ? saved : inspect(withAnimes(snapshot, fromSource));
  };
  const hasPreferredEpisode = snapshot => snapshot.hasEpisode &&
    (manual || snapshot.confirmed.some(candidate => matchesPlatform(candidate, preference?.platform)));

  if (manual) {
    const scoped = selectSource(readSnapshot(`${cacheKey}::${suffix}`));
    if (hasPreferredEpisode(scoped)) return replyWithSnapshot(scoped, detailStore);
  }
  const generalCache = readSnapshot(cacheKey);
  const cached = selectSource(generalCache);
  if (hasPreferredEpisode(cached)) return replyWithSnapshot(cached, detailStore);

  // 用新片单判断是否缺集。部分结果不能覆盖通用搜索缓存。
  const live = await fetchSourceSnapshot(searchUrl, [source], suffix, preference, true);
  const preferred = selectSource(live);
  if (hasPreferredEpisode(preferred)) return replyWithSnapshot(preferred, detailStore);
  // 手动选定的作品仍可按原流程用标题或 AI 处理复杂分集。
  if (manual && preferred.data.animes.length) return replyWithSnapshot(preferred, detailStore);

  const sameSource = preferred.hasEpisode ? preferred : cached.hasEpisode ? cached : preferred;
  const seasonYear = matcher.yearForSeason([...preferred.data.animes, ...cached.data.animes]);
  const otherSources = globals.sourceOrderArr.filter(item => item !== source);
  const isFallbackSource = anime => otherSources.includes(anime.source);
  const combine = snapshot => ({
    ...snapshot,
    data: {
      ...snapshot.data,
      animes: [...sameSource.data.animes, ...toSearchAnimes(snapshot.data).filter(isFallbackSource)],
      tmdbSeasonBoundaries: snapshot.data.tmdbSeasonBoundaries ?? sameSource.data.tmdbSeasonBoundaries
    },
    details: new Map([...snapshot.details].filter(([, anime]) => isFallbackSource(anime)).concat([...sameSource.details]))
  });
  if (!manual) {
    const fallback = inspect(combine(generalCache), seasonYear);
    if (hasPreferredEpisode(fallback)) return replyWithSnapshot(fallback, detailStore);
  }

  log("info", `[Fongmi][Prefer] preferred source fallback: keyword=${keyword}, source=${source}`);
  const fallback = otherSources.length
    ? await fetchSourceSnapshot(searchUrl, otherSources, `fongmi-source-fallback:${source}:${otherSources.join(",")}`, preference, !manual)
    : { data: { success: true, animes: [] }, details: new Map(), status: 200 };
  const selected = inspect(combine(fallback), seasonYear);
  if (!manual && !selected.hasEpisode) selected.data.animes = [];
  return replyWithSnapshot(selected, detailStore);
}

export async function searchFongmiAnimeBySourcePreference(searchUrl, preferAnimeId = null, preferSource = null, detailStore = null, targetPlatform = null, preferTitle = null, preference = undefined, matchesSeason) {
  const title = preferTitle || searchUrl.searchParams.get("keyword");
  const [, source] = getFongmiPreferredAnime(title);
  if (!globals.sourceOrderArr.includes(source)) {
    return searchWithDefaultSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, preference);
  }

  const response = await searchWithSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, [source], `fongmi-source:${source}`, preference);
  const data = await response.json();
  if (toSearchAnimes(data).some(anime => (!preference || preference.matches(anime)) && (!matchesSeason || matchesSeason(anime)))) {
    return jsonResponse(data, response.status);
  }

  const fallback = globals.sourceOrderArr.filter(item => item !== source);
  return searchWithSourceOrder(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, fallback, `fongmi-source-fallback:${source}:${fallback.join(",")}`, preference);
}

export function prepareFongmiSeasonSearch(originalName, mappedTitle, episode, { buildItems, resolveEpisodeTarget, clientIp }) {
  const releaseYear = getFongmiReleaseYear(originalName) ?? getFongmiReleaseYear(mappedTitle);
  const preferenceTitle = getFongmiPreferenceTitle(originalName, mappedTitle, releaseYear);
  const automaticTitle = mappedTitle || originalName;
  const correctedTitle = getFongmiCorrectedTitle(preferenceTitle);
  const title = correctedTitle || automaticTitle;
  const titleSeason = resolveFongmiTitleSeason(title, episode) ?? resolveFongmiTitleSeason(originalName, episode);
  const matchEpisode = titleSeason?.episode ?? episode;
  const manual = globals.lastSelectMap.get(preferenceTitle)?.explicitBySeason?.default === true;
  const automatic = !manual && getFongmiAutomaticPreference(automaticTitle, releaseYear);
  const [animeId, source] = getFongmiPreferredAnime(preferenceTitle, automatic);
  const remembered = (automatic || manual) && animeId && source ? { animeId, source } : null;
  const matcher = createEpisodeMatcher({ name: preferenceTitle, title, episode: matchEpisode, titleSeason, releaseYear,
    automatic, manual, buildItems: catalogs => buildItems(catalogs, matchEpisode), resolveEpisodeTarget });

  return {
    correctedTitle,
    episode: matchEpisode,
    season: titleSeason?.season,
    getCachedResponse(primaryName, _season, preference, phase) {
      if (!remembered || !matchEpisode) return null;
      const animes = globals.animes.filter(anime => matchesSavedAnime(anime, animeId, source) &&
        Array.isArray(anime.links) && anime.links.length && anime.links.every(Boolean) &&
        !(globals.enableAnimeEpisodeFilter && globals.animeTitleFilter?.test(anime.animeTitle)));
      const details = new Map(animes.map(anime => [anime.animeId, anime]));
      normalizeFongmiDetailStoreEpisodeTitles(details);
      const { confirmed } = matcher.inspect({ data: { animes }, details }, preference);
      if (confirmed.length !== 1) return null;
      const [candidate] = confirmed;
      const { episodeId, url } = candidate.episode;
      if (!Number.isSafeInteger(episodeId) || !url || findUrlById(episodeId) !== url ||
          (automatic && !matchesPlatform(candidate, preference?.platform))) return null;
      rememberFongmiSearchContext(clientIp, primaryName, candidate);
      phase("弹幕·候选检索", { status: "hit", reason: "来源偏好命中剧集缓存", inputs: { episode: matchEpisode }, outputs: { animeCount: 1 } });
      return jsonResponse([{ name: `${candidate.anime.animeTitle} - ${candidate.episode.episodeTitle}`, url: candidate.commentUrl }]);
    },
    async searchAnime(searchUrl, detailStore, preference) {
      if (remembered && globals.sourceOrderArr.includes(source)) {
        return searchRememberedSource(searchUrl, detailStore, preference, matcher, remembered, manual);
      }
      const response = await searchFongmiAnimeBySourcePreference(searchUrl, null, null, detailStore, null, preferenceTitle, preference, titleSeason?.matches);
      if (!response.ok || (!titleSeason && !releaseYear)) return response;
      const data = await response.json();
      const animes = toSearchAnimes(data).filter(anime => matcher.matchesAnime(anime, preference));
      if (matcher.requiresEpisode && !matcher.inspect({ data: { ...data, animes }, details: detailStore }, preference).hasEpisode) {
        return jsonResponse({ ...data, animes: [] }, response.status);
      }
      return jsonResponse({ ...data, animes }, response.status);
    },
    async selectCandidate(candidates, matchedKeyword, target, platform) {
      const eligible = matcher.select(candidates, target, platform);
      if (eligible !== candidates) candidates.splice(0, candidates.length, ...eligible);
      const preferenceKeyword = automatic || releaseYear ? preferenceTitle : matchedKeyword;
      const selected = await selectFongmiCandidateByAi(globals, preferenceTitle, matchEpisode, candidates, preferenceKeyword, false);
      const candidate = selected || candidates[0];
      rememberFongmiSearchContext(clientIp, matchedKeyword, candidate);
      if (!manual && candidate?.commentUrl && (selected || matchCachedFongmiEpisode(target, [candidate]))) {
        await rememberFongmiAutomaticPreference(automaticTitle, matchedKeyword, candidate, extractFongmiOrdinalSeason(target), releaseYear);
      }
      return selected;
    }
  };
}
