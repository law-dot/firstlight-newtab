/* 数据字典自检：schema.js 是「字段定义只写一处」的落点。
   跑法：node tests/schema.mjs
   覆盖：字段完整性 / 默认值 / normalizeSettings 校验与旧版迁移 /
         存储键与快照边界 / UI 控件 id 确实存在于 newtab.html。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SNAPSHOT, DATA_SECTIONS, SIMPLE_SECTIONS, SECTIONS, LOCAL_KEYS,
  SETTINGS_FIELDS, FIELD_BY_PATH, ITEM_FIELDS,
  sectionKey, groupKey, idFromGroupKey, isSnapshotKey,
  settingsDefaults, normalizeSettings, getByPath, setByPath
} from '../js/core/schema.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

console.log('[1] 字典自身完整');
ok('字段数覆盖 DATA.md（42 项，1.6.0 +壁纸 dataURL）', SETTINGS_FIELDS.length === 42, String(SETTINGS_FIELDS.length));
ok('路径唯一', FIELD_BY_PATH.size === SETTINGS_FIELDS.length);
ok('每项都有中文名 / 归属 / 类型', SETTINGS_FIELDS.every((f) =>
  f.path && f.label && ['input', 'toggle', 'state', 'cache'].includes(f.category) && f.type));
ok('枚举默认一定合法', SETTINGS_FIELDS.filter((f) => f.type === 'enum')
  .every((f) => Array.isArray(f.values) && f.values.includes(f.default)));
ok('数值默认落在范围内', SETTINGS_FIELDS.filter((f) => f.type === 'number')
  .every((f) => f.default >= f.min && f.default <= f.max));
ok('ui 控件声明合法', SETTINGS_FIELDS.filter((f) => f.ui)
  .every((f) => /^#[-\w]+$/.test(f.ui.id) && ['value', 'checked', 'segment'].includes(f.ui.control)));
ok('四类归属都有字段', ['input', 'toggle', 'state', 'cache'].every((c) =>
  SETTINGS_FIELDS.some((f) => f.category === c)));
ok('运行缓存与用户设置分开标记',
  FIELD_BY_PATH.get('weather').category === 'cache' &&
  FIELD_BY_PATH.get('wallpaper.online').category === 'cache' &&
  FIELD_BY_PATH.get('weatherCity').category === 'input');

console.log('[2] 默认值从字典派生');
const d = settingsDefaults();
ok('天气城市默认空', d.weatherCity === '');
ok('壁纸模糊默认 12', d.wallpaper.blur === 12);
ok('番茄钟默认 25/5/15/4', d.pomodoro.work === 25 && d.pomodoro.shortBreak === 5 &&
  d.pomodoro.longBreak === 15 && d.pomodoro.longBreakEvery === 4);
ok('默认动效常开', d.fxMode === 'always');
ok('运行缓存不预留空键', !('online' in d.wallpaper));
ok('默认对象每次独立（改一份不影响另一份）', (() => {
  const a = settingsDefaults(), b = settingsDefaults();
  a.pomodoro.work = 99;
  a.dockBlocked.push('x');
  return b.pomodoro.work === 25 && b.dockBlocked.length === 0;
})());

console.log('[3] normalizeSettings：校验 + 兼容旧版');
const n1 = normalizeSettings({
  theme: '外星主题', fxMode: 'sometimes', onlineInterval: '10', idleMinutes: '0.5',
  dockMode: 'on', showTodo: false, wallpaper: { type: 'bing', bing: { url: 'x' }, blur: '999', dim: 0.5 },
  pomodoro: { work: 999, shortBreak: -5, autoNext: 0 },
  weatherCity: '上海', weather: { code: 'sunny', fetchedAt: 1 },
  futureField: '保留'
});
ok('非法枚举回落到字典默认值', n1.theme === 'auto' && n1.fxMode === 'always');
ok('数字型下拉把字符串还原为数字', n1.onlineInterval === 10 && n1.idleMinutes === 0.5);
ok('旧 Dock on → manual', n1.dockMode === 'manual');
ok('旧 showTodo → todoMode', n1.todoMode === 'hidden' && !('showTodo' in n1));
ok('旧 bing 壁纸 → online', n1.wallpaper.type === 'online' && n1.wallpaper.online.url === 'x' && !('bing' in n1.wallpaper));
ok('blur 截断到 0–40', n1.wallpaper.blur === 40);
ok('旧 dim 丢弃', !('dim' in n1.wallpaper));
ok('番茄钟按字段范围夹取', n1.pomodoro.work === 180 && n1.pomodoro.shortBreak === 1);
ok('布尔强制转换', n1.pomodoro.autoNext === false);
ok('用户填写项与缓存都保留', n1.weatherCity === '上海' && n1.weather.code === 'sunny' && n1.futureField === '保留');
ok('dockBlocked 非数组归零', normalizeSettings({ dockBlocked: 'x' }).dockBlocked.length === 0);
ok('空输入也能得到完整设置', normalizeSettings(null).engine === 'baidu');

console.log('[4] 路径工具');
const o = {};
setByPath(o, 'pomodoro.work', 30);
ok('setByPath 建中间对象', o.pomodoro.work === 30);
ok('getByPath 读深层字段', getByPath({ pomodoro: { work: 30 } }, 'pomodoro.work') === 30);
ok('缺路径不抛错', getByPath({}, 'wallpaper.online.url') === undefined);

console.log('[5] 存储键与快照边界');
ok('快照协议与 DATA.md 一致（ver 3 整段化）', SNAPSHOT.app === 'firstlight' && SNAPSHOT.kind === 'snapshot' &&
  SNAPSHOT.file === 'fl-snapshot.json' && SNAPSHOT.ver === 3);
ok('9 段整段记录（groups 进 SIMPLE_SECTIONS）', DATA_SECTIONS.length === 9);
ok('9 段顺序不变', SIMPLE_SECTIONS.join(',') === 'settings,groups,todos,dock,events,feeds,calfeeds,reading,stats');
ok('逻辑段顺序不变', SECTIONS.join(',') === 'settings,groups,todos,dock,events,feeds,calfeeds,reading,stats');
ok('sectionKey 从字典派生', sectionKey('settings') === 'monk.settings.v1' && sectionKey('groups') === 'monk.groups.v1');
ok('groupKey / idFromGroupKey 对称（迁移用）', idFromGroupKey(groupKey('abc')) === 'abc');
ok('9 类整段键都进快照', DATA_SECTIONS.every((s) => isSnapshotKey(s.key)));
ok('老分片键不再进快照', !isSnapshotKey('monk.groupidx.v1') && !isSnapshotKey('monk.group.abc.v1') && !isSnapshotKey('monk.sitetombs.v1'));
ok('本机键一律不进快照', LOCAL_KEYS.every((k) => !isSnapshotKey(k.key)));
ok('其它本机瞬态键也不进快照', !isSnapshotKey('monk.feedcache.v1') && !isSnapshotKey('monk.pendingadds.v1'));
ok('其它段条目清单齐全', Object.keys(ITEM_FIELDS).length === 9);
ok('自定义壁纸 dataURL 登记在字典里', FIELD_BY_PATH.get('wallpaper.data')?.category === 'input' &&
  settingsDefaults().wallpaper.data === '');

console.log('[6] UI 控件 id 与 newtab.html 对齐');
const html = fs.readFileSync(new URL('../newtab.html', import.meta.url), 'utf8');
const ids = new Set(Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]));
const uiFields = SETTINGS_FIELDS.filter((f) => f.ui);
ok('有 UI 声明的字段数', uiFields.length === 20, String(uiFields.length));
ok('全部控件 id 真实存在', uiFields.every((f) => ids.has(f.ui.id.slice(1))),
  uiFields.filter((f) => !ids.has(f.ui.id.slice(1))).map((f) => f.path).join(','));
ok('分段控件确实有按钮', uiFields.filter((f) => f.ui.control === 'segment')
  .every((f) => new RegExp(`id="${f.ui.id.slice(1)}"[\\s\\S]{0,200}?<button`).test(html)));
ok('分段按钮的 data-val 覆盖字典默认值', uiFields.filter((f) => f.ui.control === 'segment')
  .every((f) => new RegExp(`id="${f.ui.id.slice(1)}"[\\s\\S]{0,400}?data-val="${f.default}"`).test(html)),
  uiFields.filter((f) => f.ui.control === 'segment' &&
    !new RegExp(`id="${f.ui.id.slice(1)}"[\\s\\S]{0,400}?data-val="${f.default}"`).test(html))
    .map((f) => f.path).join(','));

assert.equal(fail, 0, `${fail} 项未通过`);
console.log(`\n结果：${pass}/${pass + fail} 通过`);
