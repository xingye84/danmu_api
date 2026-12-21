import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDanmuResponse } from '../../utils/danmu-util.js';
import { convertDanmuToXml } from '../../utils/xml-danmu-util.js';

test('convertDanmuToXml 剥离非法控制字符', () => {
  const xml = convertDanmuToXml({
    comments: [{ p: '1.0,1,16777215,[qq]', m: 'a\u0000b\u0008c' }],
  });
  assert.equal(xml.includes('\u0000'), false);
  assert.equal(xml.includes('\u0008'), false);
  assert.match(xml, /<d p="[^"]+">abc<\/d>/);
});

test('format=xml 保留播放器兼容的八字段 XML 并剥离非法字符', async () => {
  const response = await formatDanmuResponse({
    count: 1,
    comments: [{ p: '1.2,5,255,[qq]', m: '甲\u0000乙&丙' }],
  }, 'xml');

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /xml/);
  assert.match(await response.text(), /<d p="1\.2,5,25,255,\d+,0,0,\d+">甲乙&amp;丙<\/d>/);
});
