import { extractSeasonNumberFromAnimeTitle, normalizeTitleForMatch } from "../../utils/common-util.js";

const RELEASE_YEAR = /(?:\(\s*((?:19|20)\d{2})\s*\)|\[\s*((?:19|20)\d{2})\s*\]|【\s*((?:19|20)\d{2})\s*】|\s+((?:19|20)\d{2})$)/;
const SOURCE_SUFFIX = /(?:\s*【(?![^】]*(?:外[传傳]|番外|前[传傳]|衍生))[^】]+】\s*|\s+)from\s+.+$/i;
const SEASON_SUFFIX = /(?:第\s*[零〇一二三四五六七八九十百\d]+\s*[季部]|(?:season|s|part)\s*\d{1,2})$/i;
const DERIVED_WORK = /外[传傳]|番外|前[传傳]|衍生/;

export function getFongmiReleaseYear(title) {
  const year = titleWithoutSource(title).match(RELEASE_YEAR);
  return year ? Number(year.slice(1).find(Boolean)) : null;
}

function titleWithoutSource(value) {
  const title = String(value || "").normalize("NFKC").trim();
  // 只移除带来源后缀的分类标签，保留作为剧名一部分的【外传】等标记。
  return title.replace(SOURCE_SUFFIX, "").trim();
}

function workTitle(value) {
  return titleWithoutSource(value).replace(RELEASE_YEAR, "").trim();
}

function seriesTitles(anime) {
  const aliases = Array.isArray(anime.aliases) ? anime.aliases : [];
  const names = new Set();
  for (const value of [anime.animeTitle, ...aliases]) {
    const title = workTitle(value);
    if (!title) continue;
    names.add(normalizeTitleForMatch(title).toLowerCase());
    const withoutSeason = title.replace(SEASON_SUFFIX, "").trim();
    const { season, baseTitle } = extractSeasonNumberFromAnimeTitle(title);
    if (withoutSeason !== title) names.add(normalizeTitleForMatch(withoutSeason).toLowerCase());
    else if (season > 0 && season <= 50 && !/[([【]/.test(title)) names.add(normalizeTitleForMatch(baseTitle).toLowerCase());
  }
  names.delete("");
  return names;
}

export function belongsToFongmiSeries(known, candidate) {
  if (DERIVED_WORK.test(workTitle(known.animeTitle)) !== DERIVED_WORK.test(workTitle(candidate.animeTitle))) return false;
  const knownTitles = seriesTitles(known);
  return [...seriesTitles(candidate)].some(title => knownTitles.has(title));
}
