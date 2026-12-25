const LIST_PERIOD_TITLE = /^【youku】\s*第[1-9]\d*期 \d{4}-\d{2}-\d{2} [上中下][：:](.+)$/;
const EXPLICIT_ORDINAL = /第\s*[零〇一二三四五六七八九十百千万两\d]+\s*[期集话]|\b(?:S\d{1,2}\s*E|E(?:P|pisode)?\.?\s*)\d+/i;

export function hasYoukuGeneratedPeriod({ anime, episode }) {
  if (anime.source !== "youku" || !(/【综艺】/.test(anime.animeTitle) || anime.type === "综艺")) return false;

  // 优酷格式化时会在日期后保留原始标题，平台自带的期号也会保留在其中。
  const subtitle = episode.episodeTitle?.match(LIST_PERIOD_TITLE)?.[1];
  return Boolean(subtitle && !EXPLICIT_ORDINAL.test(subtitle));
}
