/* 回归：天气/壁纸缓存时间戳刷新不得触发整页重绘（图标闪 + 缓存膨胀）。
   验证 normSig 抹平了 weather.fetchedAt / wallpaper.online.fetchedAt，
   且 renderAll 幂等守卫用的是抹平后的签名。
   跑法：node tests/icon-flicker.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const appSrc = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');

console.log('[1] normSig 抹平天气抓取时间戳');
ok('normSig 处理 weather.fetchedAt', /c\.settings\?\.weather\)\s*c\.settings\.weather\.fetchedAt\s*=\s*0/.test(appSrc));
ok('normSig 处理 wallpaper.online.fetchedAt', /c\.settings\?\.wallpaper\?\.online\)\s*c\.settings\.wallpaper\.online\.fetchedAt\s*=\s*0/.test(appSrc));

console.log('\n[2] renderAll 守卫用 normSig 而非原始 JSON');
const renderBody = appSrc.slice(appSrc.indexOf('export function renderAll'), appSrc.indexOf('export function renderAll') + 400);
ok('renderAll 签名基于 normSig', /normSig\(state\.data\)/.test(renderBody));
ok('renderAll 不再直接 stringify state.data', !/JSON\.stringify\(\[state\.data,/.test(renderBody));

console.log('\n[3] 行为验证：只变天气时间戳 → 签名不变');
// 复刻 normSig 逻辑（与源码保持一致）
const normSig = (data) => {
  const c = JSON.parse(JSON.stringify(data));
  if (c.settings?.wallpaper?.online) c.settings.wallpaper.online.fetchedAt = 0;
  if (c.settings?.weather) c.settings.weather.fetchedAt = 0;
  return JSON.stringify(c);
};
const base = {
  groups: [{ id: 'g', name: 'A', sites: [] }],
  settings: {
    weather: { fetchedAt: 1000, city: '北京', temp: 20 },
    wallpaper: { type: 'online', online: { fetchedAt: 500, url: 'x' } }
  },
  activeGroupId: 'g', editMode: false
};
const sigA = normSig(base);
const changed = JSON.parse(JSON.stringify(base));
changed.settings.weather.fetchedAt = 2000;      // 5 分钟后重抓
changed.settings.weather.temp = 21;             // 温度真的变了 → 应该重绘天气卡片
changed.settings.wallpaper.online.fetchedAt = 999;
const sigB = normSig(changed);
// 时间戳抹平后，只有 temp 变化会让签名不同；单独只变时间戳必须相同
const onlyTs = JSON.parse(JSON.stringify(base));
onlyTs.settings.weather.fetchedAt = 7777;
onlyTs.settings.wallpaper.online.fetchedAt = 8888;
ok('只变时间戳 → 签名相同（不重绘）', normSig(onlyTs) === sigA);
ok('真实数据变化 → 签名不同（要重绘）', sigB !== sigA);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
