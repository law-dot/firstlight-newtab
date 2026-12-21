/* 回归：1.6.4 纯文字开关。
   验证：它是一个独立 bool，开 → 不取图标、只用首字；关 → 照常取图标；
   且与 siteMode（只看名字 / 名字 + 简介）正交，不影响卡片形态。
   跑法：node tests/text-only-mode.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const created = [];
let historyCalls = 0;

function el(tag = 'div') {
  created.push(tag);
  return {
    tagName: tag.toUpperCase(),
    textContent: '', className: '', value: '', alt: '', src: '',
    style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    closest: () => null,
    append(...nodes) { this.children.push(...nodes); },
    remove() {},
    addEventListener() {}
  };
}

globalThis.document = {
  activeElement: null,
  body: el('body'),
  createElement: el,
  querySelector: () => null,
  getElementById: () => el(),
  addEventListener() {}
};
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#7c6cf6' });
globalThis.chrome = {
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test${p}` },
  history: {
    getVisits() { historyCalls += 1; return Promise.resolve([]); },
    search() { historyCalls += 1; return Promise.resolve([]); }
  }
};

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const { FIELD_BY_PATH, isSnapshotKey, sectionKey, normalizeSettings } = await import('../js/core/schema.js');
const { state, textOnlyIcons } = await import('../js/core/state.js');
const { makeDefault } = await import('../js/core/store.js');
const { installIcon } = await import('../js/core/utils.js');

console.log('[1] 独立开关的定义');
const modeField = FIELD_BY_PATH.get('siteMode');
const toggleField = FIELD_BY_PATH.get('siteTextOnly');
ok('siteMode 仍与纯文字正交（三档形态，无 text 档）', JSON.stringify(modeField?.values) === JSON.stringify(['standard', 'detail', 'circle']), JSON.stringify(modeField?.values));
ok('siteTextOnly 是独立 bool 字段', toggleField?.type === 'bool' && toggleField?.category === 'toggle');
ok('默认关闭', toggleField?.default === false);
ok('开关控件是 #textOnlyToggle（checked）', toggleField?.ui?.id === '#textOnlyToggle' && toggleField?.ui?.control === 'checked');
const newtab = src('newtab.html');
ok('设置面板有独立开关', /<input id="textOnlyToggle" type="checkbox">/.test(newtab));
ok('卡片形态是 standard/detail/circle 三档，没有 text 档', !/data-val="text"/.test(newtab) && (newtab.match(/id="siteSeg"[\s\S]{0,240}?<\/div>/) || [''])[0].split('data-val=').length === 4 && /data-val="circle"/.test(newtab));
ok('整份设置仍进快照', isSnapshotKey(sectionKey('settings')));
ok('老备份缺字段时默认关闭', normalizeSettings({ siteMode: 'detail' }).siteTextOnly === false);

console.log('\n[2] 与卡片形态正交');
state.data = makeDefault();
for (const mode of ['standard', 'detail']) {
  state.data.settings.siteMode = mode;
  state.data.settings.siteTextOnly = false;
  ok(`${mode} + 开关关 → 取图标`, textOnlyIcons() === false);
  state.data.settings.siteTextOnly = true;
  ok(`${mode} + 开关开 → 不取图标`, textOnlyIcons() === true);
}
state.data.settings.siteMode = 'detail';
state.data.settings.siteTextOnly = false;
const sidebar = src('js/features/sidebar.js');
ok('applySiteMode 只管 site-detail，不改图标来源', /classList\.toggle\('site-detail', mode === 'detail'\)/.test(sidebar) && !/site-text/.test(sidebar));

console.log('\n[3] installIcon 行为');
const site = { title: '百度网盘', url: 'https://pan.baidu.com/s/abc', icon: 'https://example.com/icon.png' };
created.length = 0;
historyCalls = 0;
const icoText = el();
state.data.settings.siteTextOnly = true;
await installIcon(icoText, site, { textOnly: textOnlyIcons() });
ok('开关开：直接落首字', icoText.textContent === '百', icoText.textContent);
ok('开关开：不建 img 元素', !created.includes('img'), created.join(','));
ok('开关开：不查浏览器图标库', historyCalls === 0, String(historyCalls));
ok('开关开：自定义 icon 也忽略', !icoText.children.length);

created.length = 0;
historyCalls = 0;
const icoNormal = el();
state.data.settings.siteTextOnly = false;
// 1.6.9：关掉开关走高清探测，首字立即落位；不再查浏览器图标库
await installIcon(icoNormal, { ...site, icon: '' }, { textOnly: textOnlyIcons() });
ok('开关关：立即落首字（取不到高清时的最终态）', icoNormal.textContent === '百', icoNormal.textContent);
await new Promise((r) => setTimeout(r, 20));
ok('开关关：会建 img 探测高清', created.includes('img'), created.join(','));
ok('开关关：不再查浏览器图标库', historyCalls === 0, String(historyCalls));

console.log('\n[4] 各入口都接上开关');
const dock = src('js/features/dock.js');
const search = src('js/features/search.js');
const popup = src('js/popup.js');
const store = src('js/core/store.js');
const settings = src('js/features/settings.js');
ok('卡片图标走 textOnlyIcons()', /installIcon\(ico, site, \{ textOnly: textOnlyIcons\(\) \}\)/.test(sidebar));
ok('Dock 图标走同一开关', /installIcon\(ico, site, \{ textOnly: textOnlyIcons\(\) \}\)/.test(dock));
ok('搜索建议跳过 favicon', /item\.favicon && !textOnlyIcons\(\)/.test(search));
ok('弹窗读取本机开关', /loadTextOnlyIcons\(\)/.test(popup) && /siteTextOnly === true/.test(store));
ok('设置里单独绑了开关', /#textOnlyToggle'\)\.addEventListener\('change'/.test(settings));
ok('切换开关重画卡片与 Dock', /siteTextOnly = !!e\.target\.checked[\s\S]{0,200}?renderGrid\(\);[\s\S]{0,80}?renderDock\(\);/.test(settings));
ok('卡片形态切换不再碰纯文字', !/mode === 'text'/.test(settings) && !/siteMode === 'text'/.test(store));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
