import { globals } from "../../configs/globals.js";
import { log } from "../../utils/log-util.js";
import {
  findAnimeIdByCommentId,
  getLastSearch,
  getPreferAnimeId,
  resolveAnimeById,
  setLastSearch,
  setPreferByAnimeId,
  writeCacheToFile
} from "../../utils/cache-util.js";
import { setRedisKey } from "../../utils/redis-util.js";
import { setLocalRedisKey } from "../../utils/local-redis-util.js";
import { stripCandidateTitleMetadata } from "../../utils/auto-match-mapping-util.js";
import { normalizeTitleForMatch, titleMatches } from "../../utils/common-util.js";
import { getFongmiReleaseYear } from "./fongmi-edition.js";

async function persistLastSelectMap() {
  const writes = [];
  if (globals.localCacheValid) {
    writeCacheToFile("lastSelectMap", JSON.stringify(Object.fromEntries(globals.lastSelectMap)));
  }
  if (globals.redisValid) {
    writes.push(setRedisKey("lastSelectMap", globals.lastSelectMap));
  }
  if (globals.localRedisValid) {
    writes.push(setLocalRedisKey("lastSelectMap", globals.lastSelectMap));
  }
  await Promise.all(writes);
}

export function isFongmiTvSeries(anime) {
  return [anime?.type, anime?.typeDescription].some(type =>
    /^(?:电视剧|剧集|网剧|国产剧|大陆剧|港台剧|香港剧|台湾剧|日韩剧|日本剧|韩国剧|欧美剧|海外剧|泰剧|韩剧|日剧|美剧|英剧|tv|tv[ _-]?series|series|drama)$/i.test(type));
}

// 与通用 /match 的剧名偏好共用存储，FongMi 自动选择使用独立键。
const AUTOMATIC_PREFERENCE_PREFIX = "\0fongmi:";
const automaticPreferenceKey = (name, year) => `${AUTOMATIC_PREFERENCE_PREFIX}${name}${year ? `\0${year}` : ""}`;

function readAutomaticPreference(name, releaseYear) {
  const saved = globals.lastSelectMap.get(automaticPreferenceKey(name, releaseYear)) ??
    globals.lastSelectMap.get(automaticPreferenceKey(name));
  const savedYear = saved?.releaseYear ?? getFongmiReleaseYear(saved?.animeTitle);
  return releaseYear && savedYear !== releaseYear ? null : saved;
}

function matchesManualAlias(alias, animeId, source) {
  return alias?.animeId === String(animeId) && alias?.source === source;
}

function isSameFongmiEdition(left, right) {
  const year = getFongmiReleaseYear(left);
  if (!year || getFongmiReleaseYear(right) !== year) return false;
  const workTitle = title => normalizeTitleForMatch(stripCandidateTitleMetadata(title.normalize("NFKC"))).toLowerCase();
  return workTitle(left) === workTitle(right);
}

export function rememberFongmiManualAliases(title, animeId, source) {
  if (!source) return;
  const anime = resolveAnimeById(animeId, null, source);
  const hasEdition = anime?.source === source && getFongmiReleaseYear(anime.animeTitle);
  for (const [key, saved] of globals.lastSelectMap) {
    if (!key.startsWith(AUTOMATIC_PREFERENCE_PREFIX) || saved?.keyword !== title) continue;
    if (hasEdition && isSameFongmiEdition(saved.animeTitle, anime.animeTitle)) {
      saved.manualAlias = { animeId: String(animeId), source };
    } else if (hasEdition || !matchesManualAlias(saved.manualAlias, animeId, source)) {
      delete saved.manualAlias;
    }
  }
}

export function getFongmiPreferenceTitle(originalName, mappedTitle, releaseYear) {
  if (globals.lastSelectMap.get(originalName)?.explicitBySeason?.default === true) return originalName;
  const name = mappedTitle || originalName;
  const automatic = readAutomaticPreference(name, releaseYear);
  for (const key of new Set([name, automatic?.keyword])) {
    if (!key || globals.lastSelectMap.get(key)?.explicitBySeason?.default !== true) continue;
    if (key === name && !releaseYear) return key;
    const [animeId, source] = getPreferAnimeId(key);
    if (!animeId || !source) continue;
    if (source === automatic?.source && String(animeId) === String(automatic.animeId)) return key;
    if (matchesManualAlias(automatic?.manualAlias, animeId, source)) return key;

    const anime = resolveAnimeById(animeId, null, source);
    if (anime?.source !== source) continue;
    if (!automatic) {
      if (getFongmiReleaseYear(anime.animeTitle) === releaseYear) return key;
      continue;
    }
    if (!isSameFongmiEdition(automatic.animeTitle, anime.animeTitle)) continue;
    automatic.manualAlias = { animeId: String(animeId), source };
    persistLastSelectMap().catch(error => log("error", `[Fongmi][Prefer] failed to persist manual alias: ${error.message}`));
    return key;
  }
  return globals.lastSelectMap.get(name)?.explicitBySeason?.default === true ? originalName : name;
}

export function getFongmiAutomaticPreference(name, releaseYear = getFongmiReleaseYear(name)) {
  if (!globals.rememberLastSelect) return null;
  const saved = readAutomaticPreference(name, releaseYear);
  return globals.sourceOrderArr.includes(saved?.source) ? saved : null;
}

export function getFongmiPreferredAnime(name, automatic) {
  return automatic ? [automatic.animeId, automatic.source] : getPreferAnimeId(name);
}

export async function rememberFongmiAutomaticPreference(name, matchedKeyword, candidate, season, releaseYear) {
  const anime = candidate?.anime;
  if (!globals.rememberLastSelect || !isFongmiTvSeries(anime)) return;
  const { animeId, source } = anime;
  if (!name || animeId == null || !globals.sourceOrderArr.includes(source)) return;
  const candidateYear = getFongmiReleaseYear(anime.animeTitle);
  if (releaseYear && !candidateYear) return;

  const key = automaticPreferenceKey(name, releaseYear);
  // 单集回退命中其他源时，保留整部剧已记住的来源。
  if (getFongmiAutomaticPreference(name, releaseYear)) return;

  globals.lastSelectMap.delete(key);
  globals.lastSelectMap.set(key, {
    animeId, source, animeTitle: anime.animeTitle, keyword: matchedKeyword,
    ...(season != null && { season }),
    ...(releaseYear && releaseYear !== candidateYear && { releaseYear }),
    ...(anime.aliases?.length && { aliases: anime.aliases })
  });
  if (globals.lastSelectMap.size > globals.MAX_LAST_SELECT_MAP) {
    globals.lastSelectMap.delete(globals.lastSelectMap.keys().next().value);
  }

  try {
    await persistLastSelectMap();
    log("info", `[Fongmi][Prefer] remembered automatic selection: key=${name}, animeId=${animeId}, source=${source}`);
  } catch (error) {
    log("error", `[Fongmi][Prefer] failed to persist automatic selection: ${error.message}`);
  }
}

export function rememberFongmiCommentPreference(commentId, animeTitle, clientIp) {
  if (!clientIp) return;

  const lastSearch = getLastSearch(clientIp);
  if (!lastSearch?.title || !titleMatches(animeTitle, lastSearch.title)) return;
  if (lastSearch.episodeId !== null && lastSearch.episodeId !== undefined &&
      String(lastSearch.episodeId) === String(commentId)) return;

  const [animeId, source] = findAnimeIdByCommentId(commentId);
  if (!animeId || !source) return;

  const updatedKey = setPreferByAnimeId(animeId, source, lastSearch.season ?? null, null);
  if (!updatedKey) return;

  rememberFongmiManualAliases(updatedKey, animeId, source);
  log("info", `[Fongmi][Prefer] remembered manual selection: key=${updatedKey}, animeId=${animeId}, source=${source || ""}`);
  persistLastSelectMap().catch(error => log("error", `[Fongmi][Prefer] failed to persist manual selection: ${error.message}`));
}

export function rememberFongmiSearchContext(clientIp, title, candidate) {
  if (!clientIp || !title || !candidate) return;

  setLastSearch(clientIp, {
    title,
    season: null,
    episode: null,
    episodeId: candidate?.episode?.episodeId
  });
}
