export function upstashQueryKeys(keys, deployPlatform) {
  if (deployPlatform !== 'vercel' || process.env.REQUEST_DETAILS_ENABLED?.trim().toLowerCase() === 'true') {
    return keys;
  }
  return keys.filter(key => key !== 'reqRecords' && key !== 'pipelineTraces');
}

export async function readUpstashQueryValues(keys, deployPlatform, read) {
  const readKeys = upstashQueryKeys(keys, deployPlatform);
  const values = await read(readKeys);
  if (readKeys === keys) return values;

  // 恢复器按原键顺序读取，主动跳过的键按缺失处理。
  const valuesByKey = new Map(readKeys.map((key, index) => [key, values[index]]));
  return keys.map(key => valuesByKey.has(key) ? valuesByKey.get(key) : null);
}
