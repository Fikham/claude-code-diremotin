const fs = require('fs');
const assert = require('assert');
const html = fs.readFileSync(__dirname + '/../public/index.html', 'utf8');

const checks = {
  'tool cards di dalam region Langkah': /class="meta-region"[\s\S]*class="tool-cards"[\s\S]*metaPanel\(m,true\)/.test(html),
  'region hidden benar-benar display none': /\.meta-region\[hidden\]\{display:none!important\}/.test(html),
  'default selesai tertutup, streaming terbuka': /manualMetaPanels\.has\(index\)\?manualMetaPanels\.get\(index\):!!streamingNow/.test(html),
  'toggle segitiga simpan preferensi manual': /manualMetaPanels\.set\(index,open\);setMetaOpen\(wrap,open\)/.test(html),
  'aria-expanded sinkron toggle': /function setMetaOpen[\s\S]*setAttribute\('aria-expanded',String\(open\)\)/.test(html),
  'auto-hide selesai bila tanpa preferensi manual': /if\(manual===undefined\)\{setMetaOpen\(bubble,on\)/.test(html),
  'selesai scroll jawaban akhir': /if\(!on\)requestAnimationFrame\(\(\)=>\{const sc=\$\('chatScroll'\);if\(sc\)sc\.scrollTop=sc\.scrollHeight;\}\)/.test(html),
  'preferensi manual sesi sama dipertahankan': /activeId!==metaSessionId/.test(html) && /metaSessionId=activeId/.test(html),
  'header HP token chip shrink truncate': /#tokenChip\{font-size:11px;flex:1 1 auto;min-width:0;max-width:124px;overflow:hidden;text-overflow:ellipsis/.test(html),
  'header HP spacer mati ikon kanan muat': /\.topbar \.spacer\{display:none\}/.test(html),
  'assistant head HP token shrink': /\.assistant-head \.token-chip\{flex:1 1 auto;max-width:132px/.test(html),
};
for (const [name, ok] of Object.entries(checks)) {
  assert(ok, 'gagal: ' + name);
  console.log('PASS', name);
}
console.log(Object.keys(checks).length + ' tes meta/header lulus');
