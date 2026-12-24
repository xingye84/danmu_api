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

test('Lite format=xml 保留八字段 XML、时间精度并剥离非法字符', async () => {
  const response = await formatDanmuResponse({
    count: 1,
    comments: [{ p: '1.23456,5,255,[qq]', m: '甲\u0000乙&丙' }],
  }, 'xml', { danAnyMode: 'lite' });

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /xml/);
  assert.match(await response.text(), /<d p="1\.23456,5,25,255,1751533608,0,0,\d+">甲乙&amp;丙<\/d>/);
});
