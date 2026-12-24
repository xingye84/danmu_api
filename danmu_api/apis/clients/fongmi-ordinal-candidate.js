import { getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from "../../utils/common-util.js";
import { isIqiyiFongmiPartCompatible } from "../../utils/iqiyi-concat-util.js";

const TITLE_SEASON = /第\s*[零〇一二三四五六七八九十百千万\d]+\s*[季部]|(?<![a-z\d])(?:season|s|part)\s*\d{1,2}(?![a-z\d]|\.\d{1,2}(?![a-z\d]))/i;
const SEASON_EPISODE = /s(\d{1,2})[\s._-]*e(\d{1,4})(?!\d)/i;
const NUMBERED_EPISODE = /(?<![a-z\d])(\d{1,2})x(\d{1,4})(?![a-z\d])/gi;
const LABELED_ASPECT_RATIO = /(?:\b(?:ar|aspect[\s._-]+ratio)\b|宽高比)[\s:=._-]*\d{1,2}\s*[x×:]\s*\d{1,2}(?![a-z\d])/gi;
const COMMON_ASPECT_RATIO = /^(?:16x9|4x3|21x9|9x16)$/i;

function readExplicitTitleSeason(title) {
  const marker = String(title || "").match(TITLE_SEASON)?.[0];
  const season = getExplicitSeasonNumber(marker);
  return season !== null && season >= 0 && season <= 50 ? season : null;
}

export function findFongmiCandidateSeason(anime) {
  const { season } = extractSeasonNumberFromAnimeTitle(anime.animeTitle);
  if (season !== null) return season;

  const aliases = Array.isArray(anime.aliases) ? anime.aliases : [];
  return aliases.map(readExplicitTitleSeason).find(aliasSeason => aliasSeason !== null) ?? null;
}

export function resolveFongmiTitleSeason(title, episode) {
  const season = readExplicitTitleSeason(title);
  if (season === null) return null;

  const rawEpisode = String(episode || "").replace(LABELED_ASPECT_RATIO, " ");
  // 已有明确季号标记时，不能把 16x9 等媒体元数据当成分集。
  let episodeWithSeason = rawEpisode;
  if (SEASON_EPISODE.test(rawEpisode)) {
    episodeWithSeason = rawEpisode.replace(SEASON_EPISODE,
      (_match, fileSeason, issue) => `S${Number(fileSeason) === season ? fileSeason : season}E${issue}`);
  } else {
    const numbers = [...rawEpisode.matchAll(NUMBERED_EPISODE)];
    const numberedEpisode = numbers.find(([token]) => !COMMON_ASPECT_RATIO.test(token))
      ?? (TITLE_SEASON.test(rawEpisode) ? null : numbers[0]);
    if (numberedEpisode) {
      const [token, , issue] = numberedEpisode;
      const index = numberedEpisode.index;
      episodeWithSeason = `${rawEpisode.slice(0, index)}S${season}E${issue}${rawEpisode.slice(index + token.length)}`;
    }
  }
  const matchEpisode = episodeWithSeason.replace(new RegExp(TITLE_SEASON.source, "gi"),
    match => getExplicitSeasonNumber(match) === season ? match : `第${season}季`);

  return {
    season,
    episode: matchEpisode,
    matches(anime) {
      const candidateSeason = findFongmiCandidateSeason(anime);
      return candidateSeason === season || (candidateSeason === null && season !== 0);
    }
  };
}

export function extractFongmiOrdinalSeason(episode) {
  // 只向公共解析器传季号标记，排除“第N期”以及 DTS5.1、AVS3 等元数据中的 S。
  const seasonText = String(episode || "");
  const explicitSeason = seasonText.match(/S\d{1,2}\s*E\d{1,4}(?!\d)|第\s*[零〇一二三四五六七八九十百千万\d]+\s*[季部]|(?:^|[^A-Za-z0-9])(?:S(?:eason)?|Part)\s*\d+/i);
  const numberedSeason = seasonText.match(/(?:^|[^A-Za-z0-9])(\d{1,2})x\d{1,4}(?=$|[^A-Za-z0-9])/i);
  return getExplicitSeasonNumber(explicitSeason?.[0]) ?? (numberedSeason ? Number(numberedSeason[1]) : null);
}

// 日期、期数和标题产生的本地选择统一检查，未确认的候选仍交给 AI。
export function canSelectFongmiOrdinalCandidate(episode, candidate) {
  const targetSeason = extractFongmiOrdinalSeason(episode);
  const candidateSeason = extractSeasonNumberFromAnimeTitle(candidate?.anime?.animeTitle || "").season;
  if (targetSeason >= 1 && targetSeason <= 50 && candidateSeason !== null && targetSeason !== candidateSeason) return false;

  return candidate?.anime?.source !== "iqiyi" || isIqiyiFongmiPartCompatible(candidate.episode, episode);
}
