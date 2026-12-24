// 爱奇艺标题兼容层：重复副标题与综艺“第N期”标题。
import test from 'node:test';
import assert from 'node:assert';
import IqiyiSource from '../../sources/iqiyi.js';
import { prepareIqiyiFongmiEpisodes } from '../../utils/iqiyi-concat-util.js';

const iqiyi = new IqiyiSource();
const buildTitle = (epData) => iqiyi._buildEpisodeTitle(epData);
const ensureNumber = (title, animeTitle, order) => iqiyi._ensureEpisodeNumber(title, animeTitle, order);

test('iqiyi removes overlapping subtitle text', () => {
  assert.strictEqual(
    buildTitle({
      short_display_name: '第3期上 孙红雷宋亚轩绝美乔装',
      subtitle: '孙红雷宋亚轩绝美乔装 黄子韬努力变聪明'
    }),
    '第3期上 孙红雷宋亚轩绝美乔装 黄子韬努力变聪明'
  );
  assert.strictEqual(
    buildTitle({ short_display_name: '第3期上', subtitle: '第3期上 黄子韬努力变聪明' }),
    '第3期上 黄子韬努力变聪明'
  );
  assert.strictEqual(
    buildTitle({
      short_display_name: '第3期下 张一山郑业成现场结拜',
      subtitle: '第3期下 张一山郑业成现场结拜 华晨宇吞剑对抗沙溢'
    }),
    '第3期下 张一山郑业成现场结拜 华晨宇吞剑对抗沙溢'
  );
});

test('iqiyi preserves the issue number and part label of variety episodes', () => {
  const title = '第3期上(一) 孙红雷宋亚轩绝美乔装';
  for (const order of [0, 8]) {
    assert.strictEqual(ensureNumber(title, '萌探探探案第1季', order), title);
  }
});

test('iqiyi uses the full subtitle when the same issue label is followed by a colon', () => {
  for (const colon of ['：', ':']) {
    const subtitle = `第2期下${colon}金靖田嘉瑞欲策反纪凌尘？卧底追击战惊现多重反转`;
    assert.equal(buildTitle({
      short_display_name: '第2期下 金靖田嘉瑞策反纪凌尘',
      subtitle
    }), subtitle);
  }
});

test('iqiyi preserves split-specific text and different issue labels with colons', () => {
  assert.equal(buildTitle({
    short_display_name: '第2期下(一) 独有文案', subtitle: '第2期下：完整一期的文案'
  }), '第2期下(一) 独有文案 完整一期的文案');
  assert.equal(buildTitle({
    short_display_name: '第2期下 独有文案', subtitle: '第2期上：另一半的文案'
  }), '第2期下 独有文案 第2期上：另一半的文案');
});

test('iqiyi split titles remove the repeated whole-episode subtitle prefix', () => {
  const subtitle = '第4期上 言承旭打假沙溢杨迪土味F4 baby回应拍戏假吃';
  const first = buildTitle({ short_display_name: '第4期上(一) 言承旭打假沙溢杨迪土味F4', subtitle });
  const second = buildTitle({ short_display_name: '第4期上(二) 沙溢演baby像父女', subtitle });
  assert.equal(first, '第4期上(一) 言承旭打假沙溢杨迪土味F4 baby回应拍戏假吃');
  assert.equal(second, '第4期上(二) 沙溢演baby像父女 言承旭打假沙溢杨迪土味F4 baby回应拍戏假吃');
  const merged = prepareIqiyiFongmiEpisodes([first, second].map((title, index) => ({
    episodeId: index + 1, episodeTitle: `【qiyi】 ${title}`,
    url: `https://www.iqiyi.com/v_test${index + 1}.html`
  })));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].episodeTitle, '【qiyi】 第4期上 言承旭打假沙溢杨迪土味F4 baby回应拍戏假吃');
  assert.equal(buildTitle({
    short_display_name: '第03期下（一） 张一山郑业成现场结拜',
    subtitle: '第3期下 张一山郑业成现场结拜 华晨宇吞剑对抗沙溢'
  }), '第03期下（一） 张一山郑业成现场结拜 华晨宇吞剑对抗沙溢');
});

test('iqiyi keeps subtitle episode labels that do not match the base', () => {
  assert.equal(buildTitle({ short_display_name: '第4期上(一) 文案', subtitle: '第4期下 另一文案' }),
    '第4期上(一) 文案 第4期下 另一文案');
  assert.equal(buildTitle({ short_display_name: '第4期上(一) 文案', subtitle: '第5期上 另一文案' }),
    '第4期上(一) 文案 第5期上 另一文案');
});

test('iqiyi deduplicates the reported split subtitle without losing its additional text', () => {
  assert.equal(buildTitle({
    short_display_name: '第1期下(二) 娜扎孙千猛追宋小宝',
    subtitle: '第1期下(二)谢娜被怀疑伤透了心 娜扎孙千猛追宋小宝'
  }), '第1期下(二) 谢娜被怀疑伤透了心 娜扎孙千猛追宋小宝');
});

test('iqiyi keeps the main split label while deduplicating matching subtitle variants', () => {
  for (const part of ['(二)', '（二）', '(2)', '（02）']) {
    assert.equal(buildTitle({
      short_display_name: `第01期下${part} 娜扎孙千猛追宋小宝`,
      subtitle: `第1期下${part}谢娜被怀疑伤透了心 娜扎孙千猛追宋小宝`
    }), `第01期下${part} 谢娜被怀疑伤透了心 娜扎孙千猛追宋小宝`);
  }
});

test('iqiyi split subtitle dedup preserves distinct main text and unrelated labels', () => {
  assert.equal(buildTitle({
    short_display_name: '第1期下(二) 娜扎孙千猛追宋小宝',
    subtitle: '第1期下(二)谢娜被怀疑伤透了心'
  }), '第1期下(二) 娜扎孙千猛追宋小宝 谢娜被怀疑伤透了心');
  for (const label of ['第1期下(一)', '第1期上(二)', '第2期下(二)']) {
    assert.equal(buildTitle({
      short_display_name: '第1期下(二) 娜扎孙千猛追宋小宝',
      subtitle: `${label}谢娜被怀疑伤透了心 娜扎孙千猛追宋小宝`
    }), `第1期下(二) 娜扎孙千猛追宋小宝 ${label}谢娜被怀疑伤透了心 娜扎孙千猛追宋小宝`);
  }
});
