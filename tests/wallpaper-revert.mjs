/* 回归用例：整包覆盖时壁纸按 wallpaperAt 取新的一份，不被旧壁纸盖回。
   跑法：node tests/wallpaper-revert.mjs
   1.5.4 起同步只剩整包覆盖，旧的「保护窗 + pullMerge」合并层已删除；
   这里保留对 keepNewerWallpaper 这一条核心规则的覆盖。 */
const results = [];
const ok = (name, cond, extra = '') => {
  results.push(!!cond);
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? `  ${extra}` : ''}`);
};

globalThis.chrome = {
  runtime: { getManifest: () => ({ version: '1.5.4' }), getURL: (p) => p }
};
const { keepNewerWallpaper } = await import('../js/core/sync.js');

const mine = {
  theme: 'dark',
  wallpaper: { type: 'online', value: 'new.jpg', wallpaperAt: 2000 }
};
const theirs = {
  theme: 'light',
  wallpaper: { type: 'online', value: 'old.jpg', wallpaperAt: 1000 }
};

let got = keepNewerWallpaper(theirs, mine);
ok('远端旧壁纸不覆盖本机新壁纸', got.wallpaper.value === 'new.jpg');
ok('其它字段仍取远端', got.theme === 'light');

got = keepNewerWallpaper(mine, theirs);
ok('远端更新壁纸时正常接受', got.wallpaper.value === 'new.jpg');

const noStamp = { theme: 'auto', wallpaper: { type: 'color', value: '#fff' } };
got = keepNewerWallpaper(noStamp, mine);
ok('远端没有 wallpaperAt 时视为较旧', got.wallpaper.value === 'new.jpg');

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exit(pass === results.length ? 0 : 1);
