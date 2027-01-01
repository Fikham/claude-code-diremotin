const fs = require('fs');
const assert = require('assert');
const html = fs.readFileSync(__dirname + '/../public/index.html', 'utf8');

const checks = {
  'gooey melt': /fx-gooey/.test(html) && /id="fx-goo"/.test(html),
  'voice glow': /composer\.fx-listening/.test(html) && /--voice-level/.test(html),
  'image accordion': /attach-accordion/.test(html) && /data-expand/.test(html),
  'border beam': /fx-beam/.test(html) && /setTimeout\([\s\S]*3000\)/.test(html),
  'create menu': /fx-create/.test(html) && /#newForm/.test(html),
  'liquid metal': /\.send-btn::after/.test(html),
  'voice ring': /voice-btn\.fx-listening::after/.test(html),
  'follow-through slider': /compareRange/.test(html) && /compare-lag/.test(html),
  'thinking orbs': /thinking-orbs/.test(html) && /data-state="waiting"/.test(html),
  'distortion waves': /fx-distortion/.test(html) && /fxWave/.test(html),
  'toggle pengaturan': /id="fxToggle"/.test(html) && /ccd-fx/.test(html),
  'reduced motion': /prefers-reduced-motion:reduce/.test(html),
  'voice jujur': /SpeechRecognition/.test(html) && /tidak menyimpan rekaman/.test(html),
  'tanpa React': !/react|ReactDOM/i.test(html),
};
for (const [name, ok] of Object.entries(checks)) {
  assert(ok, 'gagal: ' + name);
  console.log('PASS', name);
}
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
new Function(script.replace(/refresh\(\)\.catch[\s\S]*$/, ''));
console.log('PASS sintaks script frontend');
console.log(Object.keys(checks).length + 1 + ' tes UI effects lulus');
