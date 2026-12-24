import assert from 'node:assert/strict';
import test from 'node:test';
import { Globals } from '../../configs/globals.js';
import { getTraceRecords } from '../../utils/pipeline-trace.js';
import { updateRedisCaches } from '../../utils/redis-util.js';
import { handleRequestWithTrace } from '../../worker.js';

test('Vercel keeps request records and details in memory and skips their Upstash transfers by default', async t => {
  const original = process.env.REQUEST_DETAILS_ENABLED;
  delete process.env.REQUEST_DETAILS_ENABLED;
  t.after(() => {
    if (original === undefined) delete process.env.REQUEST_DETAILS_ENABLED;
    else process.env.REQUEST_DETAILS_ENABLED = original;
  });

  const oldId = 'old-request';
  const stored = new Map([
    ['reqRecords', JSON.stringify([{ requestId: oldId, timestamp: new Date().toISOString() }])],
    ['pipelineTraces', JSON.stringify([{ id: oldId, steps: [] }])],
  ]);
  const commands = [];
  const redisUrl = 'https://upstash.example.test';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === redisUrl + '/ping') return Response.json({ result: 'PONG' });
    assert.equal(url, redisUrl + '/pipeline');
    return Response.json(JSON.parse(options.body).map(([command, key, value]) => {
      commands.push([command, key]);
      if (command === 'GET') return { result: stored.get(key) ?? null };
      assert.equal(command, 'SET');
      stored.set(key, value);
      return { result: 'OK' };
    }));
  });

  const env = {
    LOG_LEVEL: 'error',
    TOKEN: 'test-token',
    UPSTASH_REDIS_REST_URL: redisUrl,
    UPSTASH_REDIS_REST_TOKEN: 'test',
  };
  const request = path => handleRequestWithTrace(
    new Request('https://danmu.example.test/test-token' + path), env, 'vercel', '127.0.0.1',
  );

  const response = await request('/api/v2/search/anime?keyword=');
  assert.equal(response.status, 200);
  assert.equal(Globals.queryCacheWritable.upstash, true);
  assert.ok(commands.some(([command, key]) => command === 'GET' && key === 'animes'));
  assert.ok(commands.some(([command, key]) => command === 'SET' && key === 'todayReqNum'));
  assert.equal(await updateRedisCaches({ keys: ['reqRecords', 'pipelineTraces'], force: true }), true);
  assert.ok(commands.every(([, key]) => key !== 'reqRecords' && key !== 'pipelineTraces'));

  assert.deepEqual(JSON.parse(stored.get('reqRecords')).map(record => record.requestId), [oldId]);
  assert.deepEqual(JSON.parse(stored.get('pipelineTraces')).map(trace => trace.id), [oldId]);
  assert.equal(Globals.reqRecords.length, 1);
  assert.equal(Globals.reqRecords[0].statusCode, 200);
  const newId = Globals.reqRecords[0].requestId;
  assert.ok(newId);
  assert.deepEqual(getTraceRecords().map(trace => trace.id), [newId]);

  const list = await request('/api/reqrecords');
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).records.map(record => record.requestId), [newId]);
  assert.equal((await request('/api/interface-detail/' + newId)).status, 200);
  assert.equal((await request('/api/interface-detail/' + oldId)).status, 404);

  process.env.REQUEST_DETAILS_ENABLED = 'true';
  assert.equal(await updateRedisCaches({ keys: ['reqRecords', 'pipelineTraces'] }), true);
  assert.ok(JSON.parse(stored.get('reqRecords')).some(record => record.requestId === newId));
  assert.deepEqual(JSON.parse(stored.get('pipelineTraces')).map(trace => trace.id), [newId]);
});
