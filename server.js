// Claude Code Diremotin — UI Space 1:1, backend nyata.
// Node stdlib only. Full auth pemilik, BYOK terenkripsi server-side,
// sesi/workspace per proyek, streaming SSE stream-json Claude Code CLI
// (teks, thoughts/thinking, tool, usage token), panel workspace nyata.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');

const PORT = process.env.PORT || 3005;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
fs.mkdirSync(path.join(DATA, 'workspaces'), { recursive: true });

const DB_FILE = path.join(DATA, 'db.json');
const KEY_FILE = path.join(DATA, 'master.key');
if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(32), { mode: 0o600 });
const MASTER = fs.readFileSync(KEY_FILE);

function loadDb() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return { owner: null, byok: null, sessions: [], audit: [] }; }
}
function saveDb(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), { mode: 0o600 }); }
let db = loadDb();
for (const s of db.sessions || []) { s.messages = s.messages || []; s.project = s.project || 'workspace'; s.archived = !!s.archived; s.checkpoints = s.checkpoints || []; s.alwaysApproved = s.alwaysApproved || []; s.pendingApprovals = s.pendingApprovals || []; }

function audit(event, detail) {
  db.audit.push({ t: new Date().toISOString(), event, detail: String(detail || '').slice(0, 300) });
  if (db.audit.length > 500) db.audit = db.audit.slice(-500);
  saveDb(db);
}
function hashPassword(pw, salt) { return crypto.scryptSync(pw, salt, 64).toString('hex'); }
function encryptKey(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', MASTER, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: enc.toString('base64') };
}
function decryptKey(box) {
  const d = crypto.createDecipheriv('aes-256-gcm', MASTER, Buffer.from(box.iv, 'base64'));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8');
}

const logins = new Map();
function sessionUser(req) {
  const m = /(?:^|;\s*)ccd=([a-f0-9]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = logins.get(m[1]);
  if (!s || s.exp < Date.now()) return null;
  return s;
}

const PROVIDERS = {
  keybit: {
    label: 'Keybit',
    baseUrl: 'https://api.keybit.web.id',
    apiBaseUrl: 'https://api.keybit.web.id/v1',
    defaultModel: 'kb/deepseek-v4.1-flash',
    models: ['kb/deepseek-v4.1-flash','kb/auto-keybit','kb/qwen-3.8-27b','kb/deepseek-v4.1-flash-1214','kb/nemotron-3.5-lightning','kb/sensenova-6.9-flash','kb/muse-ember-1.1','kb/subq-savant-1.5','kb/GPT-6-ASTRA','kb/glm-5.3-flash'],
    modelLabels: {
      'kb/deepseek-v4.1-flash': '★ coding harian (tool valid)',
      'kb/auto-keybit': 'tugas berat/router (tool valid, lambat)',
      'kb/qwen-3.8-27b': 'hemat input (tool valid)',
      'kb/deepseek-v4.1-flash-1214': 'hati-hati: stop_reason end_turn',
      'kb/nemotron-3.5-lightning': 'hati-hati: stop_reason end_turn',
      'kb/sensenova-6.9-flash': 'hati-hati: stop_reason end_turn',
      'kb/muse-ember-1.1': 'hati-hati: stop_reason end_turn',
      'kb/subq-savant-1.5': '⚠ hindari tool: input kosong + stream malformed',
      'kb/GPT-6-ASTRA': 'baru: katalog ada, inferensi 404 per tes 2 Jan 22.32 WIB',
      'kb/glm-5.3-flash': 'baru: lambat, timeout client 300 dtk',
    },
    note: 'Keybit kompatibel OpenAI & Anthropic. Untuk Claude Code base URL Anthropic-nya https://api.keybit.web.id. Uji tool 1 Jan 2027: deepseek-v4.1-flash, auto-keybit, qwen-3.8-27b stop_reason tool_use valid; subq-savant-1.5 error tool input kosong dan stream malformed, hindari untuk coding. Key maks 3 IP, reset IP lewat bot @Keybitwebid_bot.',
  },
  anthropic: { label: 'Anthropic (Claude)', baseUrl: '' },
  adaption: { label: 'Adaption', baseUrl: 'https://api.adaptionlabs.ai' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api' },
  nvidia: { label: 'NVIDIA', baseUrl: '' },
  custom: { label: 'Custom (Anthropic-compatible)', baseUrl: '' },
};

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function body(req, limit = 1e6) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function claudeVersion() {
  return new Promise((resolve) => {
    const p = spawn(CLAUDE_BIN, ['--version'], { timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (c) => out += c);
    p.on('error', () => resolve(null));
    p.on('close', () => resolve(out.trim() || null));
  });
}
const { DESTRUCTIVE } = require('./permission-hook.js');
const PERM_DENIED = /requested permissions to use|haven't granted it|requires approval|permission (?:denied|not granted)|not granted it yet|tool use (?:was )?denied|user (?:rejected|denied)/i;
function approvalKey(name, input) {
  input = input || {};
  if (input.command) return { name, command: String(input.command) };
  if (input.url) return { name, url: String(input.url) };
  if (input.query) return { name, query: String(input.query) };
  return { name };
}
function alwaysKey(name, input) {
  if (name === 'Bash') return 'Bash:' + String((input || {}).command || '').trim().split(/\s+/)[0];
  return name;
}
// Baris teknis yang bukan error asli: jangan bocor ke UI.
const NOISE = /no stdin data received|claude-code:unrecognized_model/i;
function cleanNoise(text) {
  return String(text || '').split('\n').filter((l) => !NOISE.test(l)).join('\n');
}
function usageOf(u) {
  if (!u) return null;
  const input = u.input_tokens || 0, output = u.output_tokens || 0;
  const cacheRead = u.cache_read_input_tokens || 0, cacheCreate = u.cache_creation_input_tokens || 0;
  return { input, output, cacheRead, cacheCreate, total: input + output + cacheRead + cacheCreate };
}
function addUsage(a, b) {
  const out = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0 };
  for (const u of [a, b]) if (u) for (const k of Object.keys(out)) out[k] += u[k] || 0;
  return out;
}
function redactSecrets(text) {
  return String(text || '')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|kb-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[secret disembunyikan]')
    .replace(/\b(api[_-]?key|token|password|secret|authorization)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[secret disembunyikan]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [secret disembunyikan]');
}
function compactStepText(text, max = 280) {
  const clean = redactSecrets(cleanNoise(text)).replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}
function toolTarget(input) {
  if (!input || typeof input !== 'object') return '';
  const value = input.file_path || input.path || input.command || input.pattern || input.query || input.url ||
    input.description || input.prompt || input.notebook_path || input.skill || '';
  return compactStepText(value, 220);
}
function sessionTotals(s) {
  const t = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0 };
  if (s.compactedTotals) for (const k of Object.keys(t)) t[k] += s.compactedTotals[k] || 0;
  for (const m of s.messages || []) if (m.usage) for (const k of Object.keys(t)) t[k] += m.usage[k] || 0;
  return t;
}
function wsDir(id) { return path.join(DATA, 'workspaces', id); }
function safeWsPath(id, rel) {
  const root = wsDir(id);
  const fp = path.resolve(root, '.' + path.sep + String(rel || ''));
  return fp === root || fp.startsWith(root + path.sep) ? fp : null;
}
function runCmd(cmd, args, cwd, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 512 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

// ---------- ZIP (stdlib zlib): ekspor/impor workspace ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipCreate(entries) { // entries: [{name, data:Buffer}]
  const chunks = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const comp = zlib.deflateRawSync(e.data, { level: 6 });
    const useDeflate = comp.length < e.data.length;
    const stored = useDeflate ? comp : e.data;
    const method = useDeflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, stored);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(stored.length, 20);
    cen.writeUInt32LE(e.data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + stored.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}
const ZIP_MAX_ENTRIES = 2000, ZIP_MAX_TOTAL = 100 * 1024 * 1024, ZIP_MAX_FILE = 50 * 1024 * 1024;
function zipParse(buf) { // -> [{name, data}] ; throw Error pesan aman
  if (buf.length < 22) throw new Error('File ZIP tidak valid.');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('File ZIP tidak valid (EOCD tidak ditemukan).');
  const count = buf.readUInt16LE(eocd + 10);
  if (count > ZIP_MAX_ENTRIES) throw new Error(`ZIP berisi ${count} entri, batas ${ZIP_MAX_ENTRIES}.`);
  let p = buf.readUInt32LE(eocd + 16);
  const out = []; let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Struktur ZIP rusak.');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20), rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (rawSize > ZIP_MAX_FILE) throw new Error(`File ${name} terlalu besar di ZIP.`);
    total += rawSize;
    if (total > ZIP_MAX_TOTAL) throw new Error('Total isi ZIP melebihi batas 100 MB.');
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('Struktur ZIP rusak.');
    const lNameLen = buf.readUInt16LE(localOff + 26), lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) { try { data = zlib.inflateRawSync(comp, { maxOutputLength: ZIP_MAX_FILE + 1 }); } catch { throw new Error(`Gagal membuka ${name} di ZIP.`); } }
    else throw new Error(`Metode kompresi ZIP tidak didukung (${method}).`);
    if (data.length !== rawSize) throw new Error(`Ukuran ${name} di ZIP tidak cocok.`);
    out.push({ name, data });
  }
  return out;
}
function collectWorkspace(root) {
  const entries = []; let total = 0;
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const r = rel ? rel + '/' + e.name : e.name;
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walk(fp, r);
      else if (e.isFile()) {
        const st = fs.statSync(fp);
        if (st.size > ZIP_MAX_FILE) continue;
        total += st.size;
        if (total > ZIP_MAX_TOTAL || entries.length >= ZIP_MAX_ENTRIES) return;
        entries.push({ name: r, data: fs.readFileSync(fp) });
      }
    }
  };
  walk(root, '');
  return entries;
}

// ---------- Plugin / Skills / MCP (HOME Claude Code di data/home) ----------
const CLAUDE_HOME = process.env.HOME || path.join(DATA, 'home');
const SKILLS_DIR = path.join(CLAUDE_HOME, '.claude', 'skills');
const CLAUDE_JSON = path.join(CLAUDE_HOME, '.claude.json');
function readJsonFile(fp, fallback) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return fallback; }
}
function listSkills() {
  const out = [];
  try {
    for (const e of fs.readdirSync(SKILLS_DIR, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const md = path.join(SKILLS_DIR, e.name, 'SKILL.md');
      let desc = '';
      if (fs.existsSync(md)) {
        const head = fs.readFileSync(md, 'utf8').slice(0, 2000);
        const m = /^description:\s*(.+)$/m.exec(head);
        desc = m ? m[1].trim().slice(0, 200) : head.split('\n').find((l) => l.trim() && !l.startsWith('#') && l.trim() !== '---') || '';
      }
      out.push({ name: e.name, description: String(desc).slice(0, 200), hasSkillMd: fs.existsSync(md) });
    }
  } catch { /* belum ada folder skills */ }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function redactMcp(cfg) {
  if (!cfg || typeof cfg !== 'object') return {};
  return {
    type: cfg.type || (cfg.url ? 'http' : 'stdio'),
    command: cfg.command || null,
    args: Array.isArray(cfg.args) ? cfg.args.map(String).slice(0, 10) : [],
    url: cfg.url || null,
    envKeys: cfg.env && typeof cfg.env === 'object' ? Object.keys(cfg.env) : [],
    headerKeys: cfg.headers && typeof cfg.headers === 'object' ? Object.keys(cfg.headers) : [],
  };
}
function listMcp(workspaceRoot) {
  const out = [];
  const userCfg = readJsonFile(CLAUDE_JSON, {});
  for (const [name, cfg] of Object.entries(userCfg.mcpServers || {}))
    out.push({ name, scope: 'user', ...redactMcp(cfg) });
  if (workspaceRoot) {
    const proj = readJsonFile(path.join(workspaceRoot, '.mcp.json'), {});
    for (const [name, cfg] of Object.entries(proj.mcpServers || {}))
      out.push({ name, scope: 'project (.mcp.json workspace)', ...redactMcp(cfg) });
  }
  return out;
}
function listPlugins() {
  const out = [];
  const store = path.join(CLAUDE_HOME, '.claude', 'plugins', 'store');
  try {
    for (const f of fs.readdirSync(store)) {
      if (!f.endsWith('.json')) continue;
      const d = readJsonFile(path.join(store, f), {});
      out.push({ name: d.name || f.replace(/\.json$/, ''), version: d.version || null, builtin: /_builtin-/.test(f) });
    }
  } catch { /* belum ada */ }
  return out;
}


// ---------- Paket 2: checkpoint, usage, terminal state ----------
const CP_DIR = path.join(DATA, 'checkpoints');
fs.mkdirSync(CP_DIR, { recursive: true });
function createCheckpoint(sess, label) {
  fs.mkdirSync(wsDir(sess.id), { recursive: true });
  const entries = collectWorkspace(wsDir(sess.id));
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const dir = path.join(CP_DIR, sess.id); fs.mkdirSync(dir, { recursive: true });
  const zip = zipCreate(entries);
  fs.writeFileSync(path.join(dir, id + '.zip'), zip);
  const cp = { id, label: label || 'Checkpoint', t: new Date().toISOString(), files: entries.length, bytes: zip.length,
    names: entries.map(e => e.name) };
  sess.checkpoints = sess.checkpoints || [];
  sess.checkpoints.unshift(cp);
  sess.checkpoints = sess.checkpoints.slice(0, 30);
  saveDb(db); audit('checkpoint_create', sess.id + ' ' + id);
  return cp;
}
function readCheckpoint(sess, cpId) {
  const cp = (sess.checkpoints || []).find(c => c.id === cpId);
  if (!cp) return null;
  const fp = path.join(CP_DIR, sess.id, cpId + '.zip');
  if (!fs.existsSync(fp)) return null;
  return { cp, entries: zipParse(fs.readFileSync(fp)) };
}
function usageReport() {
  const byDay = {}, byModel = {}, bySession = [];
  let grand = 0;
  for (const sess of db.sessions || []) {
    const t = sessionTotals(sess); grand += t.total;
    bySession.push({ id: sess.id, title: sess.title, project: sess.project, archived: !!sess.archived, totals: t });
    for (const m of sess.messages || []) {
      if (!m.usage) continue;
      const day = String(m.t || '').slice(0, 10) || 'tanpa-tanggal';
      const model = m.model || 'tidak diketahui';
      byDay[day] = (byDay[day] || 0) + m.usage.total;
      byModel[model] = (byModel[model] || 0) + m.usage.total;
    }
    if (sess.compactedTotals && sess.compactedTotals.total) {
      byDay['sebelum-compact'] = (byDay['sebelum-compact'] || 0) + sess.compactedTotals.total;
    }
  }
  return { grand, byDay, byModel, bySession: bySession.sort((a,b)=>b.totals.total-a.totals.total),
    warning: grand >= 100000 ? 'Pemakaian total sudah di atas 100 ribu token. Sesi baru dan prompt ringkas membantu hemat.' : null,
    quotaNote: 'Sisa kuota Keybit tidak ditampilkan karena API resmi kuota per key belum terverifikasi; angka di sini dari usage lokal yang dilaporkan provider per jawaban.' };
}
const termState = new Map(); // sessionId -> {cwd, history:[], log:'', child, devChild, devLog, devCmd}
function getTerm(id) {
  if (!termState.has(id)) termState.set(id, { cwd: '', history: [], log: '', child: null, devChild: null, devLog: '', devCmd: '' });
  return termState.get(id);
}
function copyWorkspace(srcId, dstId) {
  const entries = collectWorkspace(wsDir(srcId));
  for (const e of entries) {
    const fp = safeWsPath(dstId, e.name);
    if (!fp) continue;
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, e.data);
  }
  return entries.length;
}

// ---------- Job background: tugas jalan di server, lepas dari koneksi browser ----------
// Ditinggal/close Chrome tidak membunuh Claude; buka lagi di HP/braindead = attach ulang.
// Status persisten data/jobs.json + cermin Brain tugas-jalan.md biar sesi baru tahu tugas menggantung.
const JOBS_FILE = path.join(DATA, 'jobs.json');
const BRAIN_CODE_DIR = process.env.BRAIN_CODE_DIR || '/brain/diremotin/code-brain';
const BRAIN_DEVLOG_DIR = process.env.BRAIN_DEVLOG_DIR || '/brain/devlog';
let jobs = [];
try { jobs = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8')); } catch { jobs = []; }
for (const j of jobs) if (j.status === 'running') { j.status = 'interrupted'; j.endedAt = j.updatedAt || j.startedAt; j.note = 'Server restart saat tugas jalan.'; }
const liveJobs = new Map(); // sessionId -> job (dengan child + subscribers, tidak diserialisasi)
function wib(iso) {
  try { return new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false }); }
  catch { return String(iso || '-'); }
}
function jobPublic(j, full = false) {
  if (!j) return null;
  const end = j.endedAt ? Date.parse(j.endedAt) : Date.now();
  const out = {
    id: j.id, sessionId: j.sessionId, sessionTitle: j.sessionTitle || '', status: j.status,
    prompt: j.prompt, mode: j.mode, permission: j.permission, model: j.model,
    startedAt: j.startedAt, startedWib: wib(j.startedAt), updatedAt: j.updatedAt, endedAt: j.endedAt || null,
    elapsedMs: Math.max(0, end - Date.parse(j.startedAt)), durationMs: j.durationMs || null,
    usage: j.usage || null, pendingApprovalId: j.pendingApprovalId || null, note: j.note || null,
    stepCount: (j.steps || []).length,
    lastStep: (j.steps || []).length ? j.steps[j.steps.length - 1] : null,
  };
  if (full) { out.text = j.text || ''; out.thoughts = j.thoughts || ''; out.steps = j.steps || []; out.tools = j.tools || []; }
  return out;
}
function saveJobs() {
  try {
    const clean = jobs.slice(0, 50).map((j) => ({ ...j, child: undefined, subscribers: undefined,
      text: String(j.text || '').slice(0, 200000), thoughts: String(j.thoughts || '').slice(0, 50000) }));
    fs.writeFileSync(JOBS_FILE, JSON.stringify(clean, null, 2), { mode: 0o600 });
  } catch { /* jobs.json gagal tulis tidak boleh membunuh tugas */ }
}
let brainJobsTimer = null;
function writeBrainJobs() {
  try {
    if (!fs.existsSync(BRAIN_CODE_DIR)) return;
    const lines = ['# Tugas Claude Code Diremotin — status jalan', '',
      'Diperbarui otomatis server tiap langkah besar. Sesi baru WAJIB baca file ini sebelum bilang tidak tahu tugas menggantung.',
      'Terakhir: ' + wib(new Date().toISOString()) + ' WIB', ''];
    const running = jobs.filter((j) => j.status === 'running');
    lines.push('## Sedang jalan (' + running.length + ')');
    if (!running.length) lines.push('- Tidak ada tugas jalan.');
    for (const j of running) lines.push('- [' + j.id + '] sesi ' + j.sessionId + ' "' + (j.sessionTitle || '') + '" mulai ' +
      wib(j.startedAt) + ' WIB, jalan ' + Math.round((Date.now() - Date.parse(j.startedAt)) / 1000) + ' dtk, token ' +
      (j.usage ? j.usage.total : 0) + ', mode ' + j.mode + ', prompt: ' + j.prompt);
    lines.push('', '## Terakhir selesai/gagal');
    for (const j of jobs.filter((x) => x.status !== 'running').slice(0, 10))
      lines.push('- [' + j.id + '] ' + j.status + ' sesi ' + j.sessionId + ' mulai ' + wib(j.startedAt) + ' WIB, durasi ' +
        Math.round((j.durationMs || 0) / 1000) + ' dtk, token ' + (j.usage ? j.usage.total : 0) + ', prompt: ' + j.prompt);
    fs.writeFileSync(path.join(BRAIN_CODE_DIR, 'tugas-jalan.md'), lines.join('\n') + '\n');
  } catch { /* Brain tidak termount di lokal */ }
}
function touchJob(j, force = false) {
  j.updatedAt = new Date().toISOString();
  const now = Date.now();
  if (force || !j._savedAt || now - j._savedAt > 2000) { j._savedAt = now; saveJobs(); writeBrainJobs(); }
}
function appendBrainJobLog(j) {
  try {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
    const line = '- Job ' + j.id + ' ' + j.status + ' sesi ' + j.sessionId + ' mulai ' + wib(j.startedAt) +
      ' WIB durasi ' + Math.round((j.durationMs || 0) / 1000) + ' dtk token ' + (j.usage ? j.usage.total : 0) +
      ' mode ' + j.mode + ' prompt: ' + j.prompt + '\n';
    if (fs.existsSync(BRAIN_DEVLOG_DIR)) fs.appendFileSync(path.join(BRAIN_DEVLOG_DIR, day + '.md'),
      '\n## Job background Claude Code (' + wib(j.endedAt || j.updatedAt) + ' WIB)\n' + line);
    const idx = path.join(BRAIN_CODE_DIR, 'sesi-index.md');
    if (fs.existsSync(idx)) fs.appendFileSync(idx,
      '\n- ' + day + ' job-' + j.id + ' ' + j.status + ' kata kunci: job background tugas jalan ' + j.sessionId +
      ' — ' + j.prompt + ' (durasi ' + Math.round((j.durationMs || 0) / 1000) + ' dtk, token ' +
      (j.usage ? j.usage.total : 0) + ', status di tugas-jalan.md)\n');
  } catch { /* log Brain gagal tidak membunuh tugas */ }
}
saveJobs(); writeBrainJobs();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/health') {
    return json(res, 200, {
      ok: true, app: 'claude-code-diremotin', stage: 2,
      claude: await claudeVersion(),
      ownerSetup: !!db.owner, byokSet: !!db.byok, jobsRunning: liveJobs.size,
      provider: db.byok ? db.byok.provider : null,
      providerLabel: db.byok && PROVIDERS[db.byok.provider] ? PROVIDERS[db.byok.provider].label : null,
      model: db.byok ? db.byok.model : null,
    });
  }
  if (p === '/api/status') {
    const user = sessionUser(req);
    return json(res, 200, {
      ownerSetup: !!db.owner, loggedIn: !!user,
      byokSet: !!db.byok, provider: db.byok ? db.byok.provider : null,
      providerLabel: db.byok && PROVIDERS[db.byok.provider] ? PROVIDERS[db.byok.provider].label : null,
      model: db.byok ? db.byok.model : null,
      baseUrl: db.byok ? db.byok.baseUrl : null,
      providers: PROVIDERS,
    });
  }
  if (p === '/api/setup' && req.method === 'POST') {
    if (db.owner) return json(res, 409, { error: 'Pemilik sudah dibuat. Login saja.' });
    const { username, password } = await body(req);
    if (!username || !password || password.length < 10)
      return json(res, 400, { error: 'Username wajib, password minimal 10 karakter.' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.owner = { username, salt, hash: hashPassword(password, salt) };
    saveDb(db); audit('owner_setup', username);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/login' && req.method === 'POST') {
    const { username, password } = await body(req);
    if (!db.owner || username !== db.owner.username ||
        hashPassword(password || '', db.owner.salt) !== db.owner.hash) {
      audit('login_fail', username);
      return json(res, 401, { error: 'Username atau password salah.' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    logins.set(token, { user: username, exp: Date.now() + 7 * 864e5 });
    audit('login_ok', username);
    res.writeHead(200, { 'Content-Type': 'application/json',
      'Set-Cookie': `ccd=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 86400}` });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (p === '/api/logout' && req.method === 'POST') {
    const m = /(?:^|;\s*)ccd=([a-f0-9]+)/.exec(req.headers.cookie || '');
    if (m) logins.delete(m[1]);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'ccd=; HttpOnly; Path=/; Max-Age=0' });
    return res.end(JSON.stringify({ ok: true }));
  }

  const mPort = /^\/port-preview\/(\d{2,5})(\/.*)?$/.exec(p);
  if (mPort) {
    if (!sessionUser(req)) return json(res, 401, { error: 'Login pemilik dulu.' });
    const port = Number(mPort[1]);
    if (port < 1024 || port === Number(PORT)) { res.writeHead(400); return res.end('Port tidak diizinkan.'); }
    const targetPath = mPort[2] || '/';
    const proxyReq = http.request({ host: '127.0.0.1', port, path: targetPath + (url.search || ''), method: req.method, timeout: 10000 }, (pr) => {
      res.writeHead(pr.statusCode || 502, pr.headers); pr.pipe(res);
    });
    proxyReq.on('error', () => { if (!res.headersSent) { res.writeHead(502, {'Content-Type':'text/plain; charset=utf-8'}); } res.end('Dev server di port ' + port + ' tidak merespons. Jalankan dulu dari tab Terminal.'); });
    req.pipe(proxyReq);
    return;
  }
  // Preview file workspace (auth pemilik, path dibatasi root sesi)
  const mPrev = /^\/preview\/([a-f0-9]+)\/(.*)$/.exec(p);
  if (mPrev) {
    if (!sessionUser(req)) return json(res, 401, { error: 'Login pemilik dulu.' });
    const fp = safeWsPath(mPrev[1], decodeURIComponent(mPrev[2] || 'index.html'));
    if (!fp || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); return res.end('404'); }
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };
    res.writeHead(200, { 'Content-Type': types[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(fp));
  }

  if (p.startsWith('/api/')) {
    if (!sessionUser(req)) return json(res, 401, { error: 'Login pemilik dulu.' });

    if (p === '/api/byok' && req.method === 'POST') {
      const { provider, apiKey, model, baseUrl } = await body(req);
      if (!PROVIDERS[provider]) return json(res, 400, { error: 'Provider tidak dikenal.' });
      // Ganti model saja boleh tanpa key baru bila provider sama.
      if ((!apiKey || apiKey.length < 8) && !(db.byok && db.byok.provider === provider))
        return json(res, 400, { error: 'API key kosong.' });
      let cleanBase = (baseUrl || PROVIDERS[provider].baseUrl || '').trim().replace(/\/+$/, '');
      if (provider === 'keybit') cleanBase = cleanBase.replace(/\/v1$/, '') || PROVIDERS.keybit.baseUrl;
      db.byok = {
        provider,
        model: (model || '').trim() || PROVIDERS[provider].defaultModel || '',
        baseUrl: cleanBase,
        key: apiKey && apiKey.length >= 8 ? encryptKey(apiKey.trim()) : db.byok.key,
        savedAt: new Date().toISOString(),
      };
      saveDb(db); audit('byok_saved', provider);
      return json(res, 200, { ok: true, provider, model: db.byok.model });
    }
    if (p === '/api/byok' && req.method === 'DELETE') {
      db.byok = null; saveDb(db); audit('byok_deleted', '');
      return json(res, 200, { ok: true });
    }

    if (p === '/api/sessions' && req.method === 'GET') {
      return json(res, 200, { sessions: db.sessions.map((s) => ({
        id: s.id, title: s.title, project: s.project || 'workspace', createdAt: s.createdAt, archived: !!s.archived,
        totals: sessionTotals(s), messageCount: (s.messages || []).length,
        job: jobPublic(jobs.find((j) => j.sessionId === s.id) || null),
      })) });
    }
    if (p === '/api/sessions' && req.method === 'POST') {
      const { title, project } = await body(req);
      const id = crypto.randomBytes(6).toString('hex');
      fs.mkdirSync(wsDir(id), { recursive: true });
      const s = { id, title: title || 'Sesi baru', project: project || 'workspace',
        createdAt: new Date().toISOString(), messages: [] };
      db.sessions.unshift(s); saveDb(db); audit('session_create', id);
      return json(res, 200, { session: { id: s.id, title: s.title, project: s.project, createdAt: s.createdAt, totals: sessionTotals(s) } });
    }
    const mSess = /^\/api\/sessions\/([a-f0-9]+)$/.exec(p);
    if (mSess && req.method === 'GET') {
      const s = db.sessions.find((x) => x.id === mSess[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      return json(res, 200, { session: { id: s.id, title: s.title, project: s.project, createdAt: s.createdAt, archived: !!s.archived, totals: sessionTotals(s) }, messages: s.messages, job: jobPublic(jobs.find((j) => j.sessionId === s.id) || null, true) });
    }
    if (mSess && req.method === 'DELETE') {
      db.sessions = db.sessions.filter((x) => x.id !== mSess[1]);
      saveDb(db); audit('session_delete', mSess[1]);
      return json(res, 200, { ok: true });
    }

    if (mSess && req.method === 'PATCH') {
      const s = db.sessions.find((x) => x.id === mSess[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      const { title, project, archived } = await body(req);
      if (title !== undefined) { if (!String(title).trim()) return json(res, 400, { error: 'Judul kosong.' }); s.title = String(title).trim().slice(0,120); }
      if (project !== undefined) s.project = String(project).trim().slice(0,80) || 'workspace';
      if (archived !== undefined) s.archived = !!archived;
      saveDb(db); audit('session_update', s.id);
      return json(res, 200, { ok: true, session: { id:s.id, title:s.title, project:s.project, archived:!!s.archived } });
    }
    const mDup = /^\/api\/sessions\/([a-f0-9]+)\/(duplicate|export-md)$/.exec(p);
    if (mDup) {
      const s = db.sessions.find((x) => x.id === mDup[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      if (mDup[2] === 'duplicate' && req.method === 'POST') {
        const id = crypto.randomBytes(6).toString('hex');
        fs.mkdirSync(wsDir(id), { recursive: true });
        const n = copyWorkspace(s.id, id);
        const copy = { id, title: s.title + ' (salinan)', project: s.project, createdAt: new Date().toISOString(),
          archived: false, checkpoints: [], messages: JSON.parse(JSON.stringify(s.messages || [])),
          compactedTotals: s.compactedTotals || null };
        db.sessions.unshift(copy); saveDb(db); audit('session_duplicate', s.id + ' -> ' + id);
        return json(res, 200, { ok: true, session: { id, title: copy.title, project: copy.project }, files: n });
      }
      if (mDup[2] === 'export-md' && req.method === 'GET') {
        const t = sessionTotals(s);
        let md = `# ${s.title}\n\nProyek: ${s.project} · Dibuat: ${s.createdAt} · Token total: ${t.total} (input ${t.input}, output ${t.output}, cache baca ${t.cacheRead}, cache buat ${t.cacheCreate})\n`;
        for (const m of s.messages || []) {
          md += `\n## ${m.role === 'user' ? 'Fikham' : 'Claude Code'}${m.t ? ' · ' + m.t : ''}\n\n${m.text || ''}\n`;
          if (m.attachments && m.attachments.length) md += `\nLampiran: ${m.attachments.join(', ')}\n`;
          if (m.thoughts) md += `\n<details><summary>Thoughts asli provider</summary>\n\n${m.thoughts}\n\n</details>\n`;
          if (m.steps && m.steps.length) md += `\n<details><summary>Langkah Claude</summary>\n\n${m.steps.map(x=>`- ${x.t || ''} · ${x.title || x.kind}${x.detail ? ' — ' + x.detail : ''}`).join('\n')}\n\n</details>\n`;
          else if (m.tools && m.tools.length) md += `\nLangkah tool: ${m.tools.map(x=>x.name).join(', ')}\n`;
          if (m.usage) md += `\nToken: ${m.usage.total} (input ${m.usage.input}, output ${m.usage.output}) · Model: ${m.model || '-'}\n`;
        }
        audit('session_export_md', s.id);
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="chat-${s.id}.md"`, 'Cache-Control': 'no-store' });
        return res.end(md);
      }
    }
    if (p === '/api/usage' && req.method === 'GET') return json(res, 200, usageReport());

    // Checkpoint / undo
    const mCp = /^\/api\/sessions\/([a-f0-9]+)\/checkpoints(?:\/([a-z0-9]+)(?:\/(rollback|files|reject-file))?)?$/.exec(p);
    if (mCp) {
      const s = db.sessions.find((x) => x.id === mCp[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      fs.mkdirSync(wsDir(s.id), { recursive: true });
      if (!mCp[2] && req.method === 'GET')
        return json(res, 200, { checkpoints: (s.checkpoints || []).map(c => ({ id:c.id, label:c.label, t:c.t, files:c.files, bytes:c.bytes })) });
      if (!mCp[2] && req.method === 'POST') {
        const { label } = await body(req);
        const cp = createCheckpoint(s, label || 'Checkpoint manual');
        return json(res, 200, { ok: true, checkpoint: { id:cp.id, label:cp.label, t:cp.t, files:cp.files, bytes:cp.bytes } });
      }
      if (mCp[2] && !mCp[3] && req.method === 'DELETE') {
        s.checkpoints = (s.checkpoints || []).filter(c => c.id !== mCp[2]);
        try { fs.rmSync(path.join(CP_DIR, s.id, mCp[2] + '.zip')); } catch {}
        saveDb(db); audit('checkpoint_delete', s.id + ' ' + mCp[2]);
        return json(res, 200, { ok: true });
      }
      const got = readCheckpoint(s, mCp[2]);
      if (!got) return json(res, 404, { error: 'Checkpoint tidak ditemukan.' });
      if (mCp[3] === 'files' && req.method === 'GET') {
        const before = new Map(got.entries.map(e => [e.name, e.data]));
        const now = new Map(collectWorkspace(wsDir(s.id)).map(e => [e.name, e.data]));
        const changed = [];
        for (const [name, data] of now) {
          if (!before.has(name)) changed.push({ path: name, change: 'baru' });
          else if (!before.get(name).equals(data)) changed.push({ path: name, change: 'diubah' });
        }
        for (const name of before.keys()) if (!now.has(name)) changed.push({ path: name, change: 'dihapus' });
        return json(res, 200, { checkpoint: { id: got.cp.id, label: got.cp.label, t: got.cp.t }, changed });
      }
      if (mCp[3] === 'reject-file' && req.method === 'POST') {
        const { path: rel } = await body(req);
        const fp = safeWsPath(s.id, rel || '');
        if (!fp || fp === wsDir(s.id)) return json(res, 400, { error: 'Path tidak valid.' });
        const orig = got.entries.find(e => e.name === rel);
        if (orig) { fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, orig.data); }
        else if (fs.existsSync(fp)) fs.rmSync(fp, { recursive: true, force: true });
        audit('checkpoint_reject_file', s.id + ' ' + rel);
        return json(res, 200, { ok: true, path: rel, restored: !!orig });
      }
      if (mCp[3] === 'rollback' && req.method === 'POST') {
        const { confirm } = await body(req);
        if (!confirm) return json(res, 400, { error: 'Rollback butuh konfirmasi eksplisit.' });
        createCheckpoint(s, 'Otomatis sebelum rollback ke ' + got.cp.label);
        const root = wsDir(s.id);
        for (const e of fs.readdirSync(root)) {
          if (e === '.git') continue;
          fs.rmSync(path.join(root, e), { recursive: true, force: true });
        }
        for (const e of got.entries) {
          const fp = safeWsPath(s.id, e.name);
          if (!fp) continue;
          fs.mkdirSync(path.dirname(fp), { recursive: true });
          fs.writeFileSync(fp, e.data);
        }
        audit('checkpoint_rollback', s.id + ' ' + mCp[2]);
        return json(res, 200, { ok: true, files: got.entries.length });
      }
    }

    // Slash /clear & /compact (nyata, tanpa bakar kuota model)
    const mSlash = /^\/api\/sessions\/([a-f0-9]+)\/(clear|compact)$/.exec(p);
    if (mSlash && req.method === 'POST') {
      const s = db.sessions.find((x) => x.id === mSlash[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      if (mSlash[2] === 'clear') {
        const n = (s.messages || []).length;
        s.messages = []; s.compactedTotals = null;
        saveDb(db); audit('session_clear', `${s.id} msgs=${n}`);
        return json(res, 200, { ok: true, cleared: n, totals: sessionTotals(s) });
      }
      const totals = sessionTotals(s);
      const lines = (s.messages || []).slice(-30).map((m) =>
        `${m.role === 'user' ? 'User' : 'Claude'}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 240)}`);
      s.compactedTotals = totals;
      s.messages = [{
        role: 'assistant',
        text: `Ringkasan compact lokal (tanpa memanggil model): ${(s.messages || []).length} pesan sebelumnya diringkas. Total token terpakai sebelum compact tetap tercatat di chip sesi.\n\n` + lines.join('\n'),
        thoughts: '', steps: [], tools: [], usage: null, model: db.byok ? db.byok.model : null,
        t: new Date().toISOString(), compacted: true,
      }];
      saveDb(db); audit('session_compact', s.id);
      return json(res, 200, { ok: true, totals: sessionTotals(s) });
    }

    // Plugin / Skills / MCP
    if (p === '/api/plugins' && req.method === 'GET') {
      const sid = url.searchParams.get('session') || '';
      const s = db.sessions.find((x) => x.id === sid);
      return json(res, 200, {
        skills: listSkills(), mcp: listMcp(s ? wsDir(s.id) : null), plugins: listPlugins(),
        note: 'Skill dibuat di ~/.claude/skills server (HOME Claude Code). MCP user di ~/.claude.json, MCP project dibaca dari .mcp.json workspace. Nilai env/header MCP tidak pernah ditampilkan.',
      });
    }
    if (p === '/api/plugins/skill' && req.method === 'POST') {
      const { name, description, content } = await body(req, 2e5);
      const slug = String(name || '').trim().toLowerCase().replace(/[^a-z0-9\-_]/g, '-').replace(/^-+|-+$/g, '');
      if (!slug || slug.length > 64) return json(res, 400, { error: 'Nama skill wajib (huruf kecil, angka, strip).' });
      if (!description || !content) return json(res, 400, { error: 'Deskripsi dan isi skill wajib.' });
      const dir = path.join(SKILLS_DIR, slug);
      if (fs.existsSync(path.join(dir, 'SKILL.md'))) return json(res, 409, { error: 'Skill itu sudah ada. Hapus dulu bila mau mengganti.' });
      fs.mkdirSync(dir, { recursive: true });
      const md = `---\nname: ${slug}\ndescription: ${String(description).replace(/\n/g, ' ').slice(0, 300)}\n---\n\n${String(content).slice(0, 50000)}\n`;
      fs.writeFileSync(path.join(dir, 'SKILL.md'), md);
      audit('skill_create', slug);
      return json(res, 200, { ok: true, skill: slug });
    }
    const mSkillDel = /^\/api\/plugins\/skill\/([a-z0-9\-_]+)$/.exec(p);
    if (mSkillDel && req.method === 'DELETE') {
      const dir = path.join(SKILLS_DIR, mSkillDel[1]);
      if (!fs.existsSync(dir)) return json(res, 404, { error: 'Skill tidak ditemukan.' });
      fs.rmSync(dir, { recursive: true, force: true });
      audit('skill_delete', mSkillDel[1]);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/plugins/mcp' && req.method === 'POST') {
      const { name, command, url: mcpUrl, args } = await body(req);
      const cleanName = String(name || '').trim().replace(/[^\w\-]/g, '');
      if (!cleanName) return json(res, 400, { error: 'Nama MCP wajib.' });
      if (!command && !mcpUrl) return json(res, 400, { error: 'Isi command (stdio) atau URL (http).' });
      if (mcpUrl && !/^https?:\/\//.test(mcpUrl)) return json(res, 400, { error: 'URL MCP harus http/https.' });
      const cfg = readJsonFile(CLAUDE_JSON, {});
      cfg.mcpServers = cfg.mcpServers || {};
      if (cfg.mcpServers[cleanName]) return json(res, 409, { error: 'MCP itu sudah ada. Hapus dulu bila mau mengganti.' });
      cfg.mcpServers[cleanName] = mcpUrl
        ? { type: 'http', url: String(mcpUrl).slice(0, 500) }
        : { command: String(command).slice(0, 300), args: String(args || '').split(/\s+/).filter(Boolean).slice(0, 20) };
      fs.mkdirSync(path.dirname(CLAUDE_JSON), { recursive: true });
      fs.writeFileSync(CLAUDE_JSON, JSON.stringify(cfg, null, 2), { mode: 0o600 });
      audit('mcp_add', cleanName);
      return json(res, 200, { ok: true, mcp: cleanName });
    }
    const mMcpDel = /^\/api\/plugins\/mcp\/([\w\-]+)$/.exec(p);
    if (mMcpDel && req.method === 'DELETE') {
      const cfg = readJsonFile(CLAUDE_JSON, {});
      if (!cfg.mcpServers || !cfg.mcpServers[mMcpDel[1]])
        return json(res, 404, { error: 'MCP user tidak ditemukan (MCP project di .mcp.json dihapus lewat file manager).' });
      delete cfg.mcpServers[mMcpDel[1]];
      fs.writeFileSync(CLAUDE_JSON, JSON.stringify(cfg, null, 2), { mode: 0o600 });
      audit('mcp_delete', mMcpDel[1]);
      return json(res, 200, { ok: true });
    }

    const mWs = /^\/api\/sessions\/([a-f0-9]+)\/(files|file|git|terminal|upload|fs|download|export|import)$/.exec(p);
    if (mWs) {
      const s = db.sessions.find((x) => x.id === mWs[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      fs.mkdirSync(wsDir(s.id), { recursive: true });
      if (mWs[2] === 'files' && req.method === 'GET') {
        const out = [];
        const walk = (dir, rel, depth) => {
          if (depth > 6 || out.length > 1000) return;
          for (const e of fs.readdirSync(dir, { withFileTypes: true })
              .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))) {
            if (e.name === '.git' || e.name === 'node_modules') continue;
            const r = rel ? rel + '/' + e.name : e.name;
            if (e.isDirectory()) { out.push({ name: r, path: r, dir: true, depth }); walk(path.join(dir, e.name), r, depth + 1); }
            else out.push({ name: e.name, path: r, dir: false, depth, size: fs.statSync(path.join(dir, e.name)).size });
          }
        };
        walk(wsDir(s.id), '', 0);
        return json(res, 200, { files: out });
      }
      if (mWs[2] === 'file' && req.method === 'GET') {
        const fp = safeWsPath(s.id, url.searchParams.get('path') || '');
        if (!fp || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return json(res, 404, { error: 'File tidak ada.' });
        const buf = fs.readFileSync(fp);
        const binary = buf.subarray(0, 8192).includes(0);
        return json(res, 200, { path: url.searchParams.get('path'), binary, size: buf.length,
          text: binary ? '' : buf.toString('utf8').slice(0, 200000) });
      }
      if (mWs[2] === 'file' && req.method === 'POST') {
        const { path: rel, text } = await body(req, 4e6);
        const fp = safeWsPath(s.id, rel || '');
        if (!fp || fp === wsDir(s.id)) return json(res, 400, { error: 'Path tidak valid.' });
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, String(text ?? ''));
        audit('file_save', `${s.id} ${rel}`);
        return json(res, 200, { ok: true, path: rel, size: fs.statSync(fp).size });
      }
      if (mWs[2] === 'fs' && req.method === 'POST') {
        const { action, path: rel, to } = await body(req);
        const fp = safeWsPath(s.id, rel || '');
        if (!fp || fp === wsDir(s.id)) return json(res, 400, { error: 'Path tidak valid / di luar workspace.' });
        try {
          if (action === 'mkdir') { fs.mkdirSync(fp, { recursive: true }); }
          else if (action === 'create') {
            if (fs.existsSync(fp)) return json(res, 409, { error: 'File sudah ada.' });
            fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, '');
          } else if (action === 'rename') {
            const dest = safeWsPath(s.id, to || '');
            if (!dest || dest === wsDir(s.id)) return json(res, 400, { error: 'Path tujuan tidak valid / di luar workspace.' });
            if (!fs.existsSync(fp)) return json(res, 404, { error: 'Sumber tidak ada.' });
            if (fs.existsSync(dest)) return json(res, 409, { error: 'Tujuan sudah ada.' });
            fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(fp, dest);
          } else if (action === 'delete') {
            if (!fs.existsSync(fp)) return json(res, 404, { error: 'Path tidak ada.' });
            fs.rmSync(fp, { recursive: true, force: true });
          } else return json(res, 400, { error: 'Aksi tidak dikenal.' });
        } catch (e) { return json(res, 400, { error: e.message }); }
        audit('fs_' + action, `${s.id} ${rel}${to ? ' -> ' + to : ''}`);
        return json(res, 200, { ok: true });
      }
      if (mWs[2] === 'download' && req.method === 'GET') {
        const fp = safeWsPath(s.id, url.searchParams.get('path') || '');
        if (!fp || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return json(res, 404, { error: 'File tidak ada.' });
        res.writeHead(200, { 'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${path.basename(fp).replace(/"/g, '')}"`,
          'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(fp));
      }
      if (mWs[2] === 'export' && req.method === 'GET') {
        const entries = collectWorkspace(wsDir(s.id));
        const zip = zipCreate(entries);
        audit('workspace_export', `${s.id} files=${entries.length} bytes=${zip.length}`);
        res.writeHead(200, { 'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="workspace-${s.project || s.id}.zip"`,
          'Cache-Control': 'no-store' });
        return res.end(zip);
      }
      if (mWs[2] === 'import' && req.method === 'POST') {
        const { dataBase64 } = await body(req, 40e6);
        if (!dataBase64) return json(res, 400, { error: 'Data ZIP kosong.' });
        const buf = Buffer.from(dataBase64, 'base64');
        if (buf.length > 30 * 1024 * 1024) return json(res, 400, { error: 'ZIP melebihi batas 30 MB.' });
        let entries;
        try { entries = zipParse(buf); } catch (e) { return json(res, 400, { error: e.message }); }
        // Validasi semua path dulu (anti zip-slip) sebelum menulis apa pun.
        const targets = [];
        for (const e of entries) {
          const clean = e.name.replace(/\\/g, '/').replace(/^\.\//, '');
          if (!clean || clean.startsWith('/') || clean.split('/').includes('..'))
            return json(res, 400, { error: `Path ZIP tidak aman: ${e.name}` });
          const fp = safeWsPath(s.id, clean);
          if (!fp || fp === wsDir(s.id)) return json(res, 400, { error: `Path ZIP di luar workspace: ${e.name}` });
          targets.push({ fp, data: e.data, name: clean });
        }
        for (const t of targets) {
          fs.mkdirSync(path.dirname(t.fp), { recursive: true });
          fs.writeFileSync(t.fp, t.data);
        }
        audit('workspace_import', `${s.id} files=${targets.length}`);
        return json(res, 200, { ok: true, files: targets.length, names: targets.map((t) => t.name).slice(0, 50) });
      }
      if (mWs[2] === 'git' && req.method === 'GET') {
        const st = await runCmd('git', ['status', '--short', '--branch'], wsDir(s.id));
        const log = await runCmd('git', ['log', '--oneline', '-10'], wsDir(s.id));
        const diff = await runCmd('git', ['diff', '--stat'], wsDir(s.id));
        const branches = await runCmd('git', ['branch', '--format=%(refname:short)'], wsDir(s.id));
        const remotes = await runCmd('git', ['remote', '-v'], wsDir(s.id));
        const isRepo = st.code === 0;
        return json(res, 200, { isRepo, status: isRepo ? st.stdout : 'Workspace sesi ini belum repo git.',
          log: log.stdout, diffStat: diff.stdout,
          branches: isRepo ? branches.stdout.split('\n').filter(Boolean) : [],
          remotes: remotes.stdout.split('\n').filter(l => l.includes('(fetch)')).map(l => l.split(/\s+/)[0]) });
      }
      if (mWs[2] === 'git' && req.method === 'POST') {
        const { action, message, branch } = await body(req);
        const cwd = wsDir(s.id);
        const cleanBranch = String(branch || '').trim();
        if (['branch','checkout'].includes(action) && !/^[A-Za-z0-9._\/\-]+$/.test(cleanBranch))
          return json(res, 400, { error: 'Nama branch tidak valid.' });
        let r;
        if (action === 'init') r = await runCmd('git', ['init'], cwd);
        else if (action === 'add') r = await runCmd('git', ['add', '-A'], cwd);
        else if (action === 'commit') {
          if (!String(message || '').trim()) return json(res, 400, { error: 'Pesan commit wajib.' });
          await runCmd('git', ['add', '-A'], cwd);
          r = await runCmd('git', ['-c','user.name=Fikham','-c','user.email=taufikilhamID@gmail.com','commit','-m',String(message).slice(0,200)], cwd, 30000);
        }
        else if (action === 'branch') r = await runCmd('git', ['checkout', '-b', cleanBranch], cwd);
        else if (action === 'checkout') r = await runCmd('git', ['checkout', cleanBranch], cwd);
        else if (action === 'push' || action === 'pull') {
          const remotes = await runCmd('git', ['remote'], cwd);
          const names = remotes.stdout.split('\n').filter(Boolean);
          if (!names.length) return json(res, 400, { error: 'Belum ada remote git terkonfigurasi. Tambahkan remote dulu lewat terminal/chat dengan kredensial aman; UI tidak menerima token.' });
          const cur = await runCmd('git', ['branch', '--show-current'], cwd);
          const br = cur.stdout.trim() || 'main';
          r = await runCmd('git', [action, names[0], br], cwd, 60000);
        }
        else return json(res, 400, { error: 'Aksi git tidak dikenal.' });
        audit('git_' + action, s.id);
        return json(res, 200, { ok: r.code === 0, code: r.code, stdout: cleanNoise(r.stdout).slice(0,8000), stderr: cleanNoise(r.stderr).slice(0,4000) });
      }
      if (mWs[2] === 'terminal' && req.method === 'GET') {
        const t = getTerm(s.id);
        return json(res, 200, { cwd: t.cwd || '.', history: t.history.slice(-50), log: t.log.slice(-20000),
          running: !!t.child, devRunning: !!t.devChild, devCmd: t.devCmd, devLog: t.devLog.slice(-20000) });
      }
      if (mWs[2] === 'terminal' && req.method === 'POST') {
        const { command, action } = await body(req);
        const t = getTerm(s.id);
        if (action === 'stop') {
          if (t.child) t.child.kill('SIGTERM');
          if (t.devChild) t.devChild.kill('SIGTERM');
          t.log += '\n[proses dihentikan]\n'; t.devLog += '\n[dev server dihentikan]\n';
          return json(res, 200, { ok: true });
        }
        if (!command) return json(res, 400, { error: 'Perintah kosong.' });
        if (DESTRUCTIVE.test(command)) return json(res, 403, { error: 'Perintah destruktif ditolak di terminal.' });
        audit('terminal', command.slice(0, 120));
        t.history.push(command); t.history = t.history.slice(-100);
        if (action === 'dev') {
          if (t.devChild) return json(res, 409, { error: 'Dev server masih jalan. Stop dulu.' });
          const cwdAbs = safeWsPath(s.id, t.cwd || '.') || wsDir(s.id);
          t.devCmd = command; t.devLog = '$ ' + command + '\n';
          const child = spawn('/bin/sh', ['-c', command], { cwd: cwdAbs, stdio: ['ignore','pipe','pipe'] });
          t.devChild = child;
          child.stdout.on('data', c => { t.devLog = (t.devLog + cleanNoise(String(c))).slice(-30000); });
          child.stderr.on('data', c => { t.devLog = (t.devLog + cleanNoise(String(c))).slice(-30000); });
          child.on('close', code => { t.devLog += `\n[dev exit ${code}]\n`; if (t.devChild === child) t.devChild = null; });
          return json(res, 200, { ok: true, devRunning: true, note: 'Dev server jalan di background. Lihat log di tab Terminal, preview lewat /port-preview/<port>/ sesudah login.' });
        }
        const cdMatch = /^\s*cd\s+(.+?)\s*$/.exec(command);
        if (cdMatch) {
          const target = cdMatch[1].replace(/^['"]|['"]$/g, '');
          const next = target === '/' || target === '~' ? '' : path.posix.normalize(path.posix.join(t.cwd || '.', target));
          const abs = safeWsPath(s.id, next === '.' ? '' : next);
          if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory())
            return json(res, 400, { error: 'Folder tujuan tidak ada / di luar workspace.' });
          t.cwd = next === '.' ? '' : next;
          t.log += '$ ' + command + '\n' + (t.cwd || '.') + '\n';
          return json(res, 200, { code: 0, stdout: (t.cwd || '.') + '\n', stderr: '', cwd: t.cwd || '.' });
        }
        const cwdAbs = safeWsPath(s.id, t.cwd || '.') || wsDir(s.id);
        const r = await new Promise((resolve) => {
          const child = spawn('/bin/sh', ['-c', command], { cwd: cwdAbs, stdio: ['ignore','pipe','pipe'] });
          t.child = child;
          let out = '', err = '';
          const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
          child.stdout.on('data', c => out += c);
          child.stderr.on('data', c => err += c);
          child.on('close', code => { clearTimeout(timer); if (t.child === child) t.child = null;
            resolve({ code: code ?? 1, stdout: out, stderr: err }); });
          child.on('error', e => { clearTimeout(timer); if (t.child === child) t.child = null;
            resolve({ code: 1, stdout: out, stderr: err + e.message }); });
        });
        t.log = (t.log + '$ ' + command + '\n' + cleanNoise(r.stdout) + cleanNoise(r.stderr) + `[exit ${r.code}]\n`).slice(-30000);
        return json(res, 200, { code: r.code, stdout: cleanNoise(r.stdout).slice(0, 20000), stderr: cleanNoise(r.stderr).slice(0, 5000), cwd: t.cwd || '.' });
      }
      if (mWs[2] === 'upload' && req.method === 'POST') {
        const { name, dataBase64, dir: relDir } = await body(req, 16e6);
        const safe = path.basename(String(name || 'lampiran')).replace(/[^\w.\- ]/g, '_');
        if (!dataBase64) return json(res, 400, { error: 'Data lampiran kosong.' });
        const rel = relDir && relDir !== '.' ? String(relDir).replace(/\/+$/, '') : (relDir === '.' ? '' : 'uploads');
        const dir = safeWsPath(s.id, rel);
        if (!dir) return json(res, 400, { error: 'Folder tujuan di luar workspace.' });
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, safe), Buffer.from(dataBase64, 'base64'));
        audit('upload', (rel ? rel + '/' : '') + safe);
        return json(res, 200, { ok: true, path: (rel ? rel + '/' : '') + safe });
      }
    }

    const mJob = /^\/api\/sessions\/([a-f0-9]+)\/job(?:\/(stream|stop))?$/.exec(p);
    if (p === '/api/jobs' && req.method === 'GET')
      return json(res, 200, { jobs: jobs.slice(0, 20).map((j) => jobPublic(j)), running: liveJobs.size });
    if (mJob) {
      const s = db.sessions.find((x) => x.id === mJob[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      const job = jobs.find((j) => j.sessionId === s.id) || null;
      if (!mJob[2] && req.method === 'GET') return json(res, 200, { job: jobPublic(job, true) });
      if (mJob[2] === 'stop' && req.method === 'POST') {
        const live = liveJobs.get(s.id);
        if (!live) return json(res, 200, { ok: true, stopped: false, note: 'Tidak ada tugas jalan di sesi ini.' });
        live.stopRequested = true; touchJob(live, true);
        if (live.child) live.child.kill('SIGTERM');
        audit('job_stop', s.id + ' ' + live.id);
        return json(res, 200, { ok: true, stopped: true, job: jobPublic(live) });
      }
      if (mJob[2] === 'stream' && req.method === 'GET') {
        if (!job) return json(res, 404, { error: 'Belum ada job di sesi ini.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        const sendOne = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
        sendOne('job_snapshot', { job: jobPublic(job, true) });
        const live = liveJobs.get(s.id);
        if (!live || live.id !== job.id) {
          sendOne('done', { code: job.status === 'done' ? 0 : 1, usage: job.usage, durationMs: job.durationMs,
            model: job.model, thoughts: job.thoughts || '', steps: job.steps || [], tools: job.tools || [], job: jobPublic(job) });
          return res.end();
        }
        live.subscribers.add(res);
        req.on('close', () => live.subscribers.delete(res)); // tutup browser TIDAK membunuh job
        return;
      }
    }

    const runPrompt = (s, opts) => {
      const { prompt, mode, permission, approved, attachments, approvedTools, approvalDepth, resumeId, displayPrompt } = opts;
      const perm = ['ask', 'auto', 'bypass'].includes(permission) ? permission : 'auto';
      const existing = liveJobs.get(s.id);
      if (existing) { // perangkat kedua / buka lagi: attach ke job yang sama, jangan dobel jalan
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`event: job_snapshot\ndata: ${JSON.stringify({ job: jobPublic(existing, true) })}\n\n`);
        existing.subscribers.add(res);
        req.on('close', () => existing.subscribers.delete(res));
        return;
      }
      const job = {
        id: crypto.randomBytes(6).toString('hex'), sessionId: s.id, sessionTitle: s.title || '',
        status: 'running', prompt: compactStepText(displayPrompt || prompt, 240), mode, permission: perm,
        model: db.byok ? db.byok.model : null, startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(), endedAt: null, durationMs: null, usage: null,
        text: '', thoughts: '', steps: [], tools: [], pendingApprovalId: null, note: null,
        subscribers: new Set(), child: null, stopRequested: false,
      };
      jobs.unshift(job); jobs = jobs.slice(0, 50); liveJobs.set(s.id, job); touchJob(job, true);

      const started = Date.now();
      let checkpoint = null, checkpointError = null;
      if (mode === 'build') {
        try { checkpoint = createCheckpoint(s, 'Otomatis sebelum Build: ' + prompt.slice(0, 60)); }
        catch (e) { checkpointError = e; }
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      job.subscribers.add(res);
      req.on('close', () => job.subscribers.delete(res)); // ditinggal/close = lepas penonton, job tetap jalan di server
      const send = (event, data) => {
        if ((event === 'usage' || event === 'result' || event === 'done') && data && data.usage) job.usage = data.usage;
        const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const sub of job.subscribers) if (!sub.writableEnded) sub.write(payload);
        touchJob(job);
      };
      send('job_snapshot', { job: jobPublic(job, true) });
      const steps = job.steps;
      let stepSeq = 0;
      const addStep = (kind, title, detail = '', status = 'info', durationMs = null) => {
        const now = Date.now();
        const step = {
          id: 'step-' + (++stepSeq), kind, title,
          detail: compactStepText(detail, 360), status,
          t: new Date(now).toISOString(), elapsedMs: now - started,
          ...(durationMs === null ? {} : { durationMs }),
        };
        steps.push(step);
        if (steps.length > 300) steps.splice(0, steps.length - 300);
        send('step', step);
        return step;
      };
      if (mode === 'build') {
        if (checkpoint) addStep('checkpoint', 'Checkpoint dibuat sebelum Build',
          `${checkpoint.label} · ${checkpoint.files} file · ${checkpoint.bytes} byte`, 'success');
        else addStep('checkpoint', 'Checkpoint otomatis gagal dibuat',
          checkpointError ? checkpointError.message : 'Penyebab tidak diketahui', 'error');
      }
      addStep('session_start', 'Sesi Claude dimulai',
        `Mode ${mode === 'plan' ? 'Plan' : 'Build'} · izin ${perm.toUpperCase()} · model ${db.byok.model || 'default provider'}`, 'running');
      if (displayPrompt !== null) s.messages.push({ role: 'user', text: displayPrompt || prompt, attachments: attachments || [], t: new Date().toISOString() });
      saveDb(db); audit('prompt', s.id);

      const env = { ...process.env, HOME: process.env.HOME || '/home/fik' };
      const key = decryptKey(db.byok.key);
      if (db.byok.provider === 'anthropic') env.ANTHROPIC_API_KEY = key;
      else { env.ANTHROPIC_AUTH_TOKEN = key; if (db.byok.baseUrl) env.ANTHROPIC_BASE_URL = db.byok.baseUrl; }
      if (db.byok.provider !== 'anthropic' && db.byok.model) {
        env.ANTHROPIC_MODEL = db.byok.model;
        env.ANTHROPIC_SMALL_FAST_MODEL = db.byok.model;
      }
      let fullPrompt = prompt;
      if (attachments && attachments.length)
        fullPrompt += '\n\nLampiran ada di workspace: ' + attachments.join(', ');
      env.API_TIMEOUT_MS = '300000'; // saran grup Keybit: GLM/Astra lambat, timeout client 300 dtk
      env.CCD_PERMISSION = perm;
      env.CCD_APPROVED_TOOLS = JSON.stringify(approvedTools || []);
      env.CCD_ALWAYS_TOOLS = JSON.stringify(s.alwaysApproved || []);
      const hookCmd = `node ${JSON.stringify(path.join(__dirname, 'permission-hook.js'))}`;
      const settings = { hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: hookCmd, timeout: 10 }] }] } };
      const args = ['-p', fullPrompt, '--output-format', 'stream-json', '--verbose',
        '--settings', JSON.stringify(settings)];
      // Kamar otak di luar cwd workspace: tanpa --add-dir Claude Code native
      // menolak /brain ("perlu persetujuan pemilik") walau mount + Bypass sehat.
      // Hanya diremotin + devlog yang dimount; private/family fisik tidak ada.
      for (const dir of ['/brain/diremotin', '/brain/devlog'])
        if (fs.existsSync(dir)) args.push('--add-dir', dir);
      if (resumeId) args.push('--resume', resumeId);
      if (db.byok.model) args.push('--model', db.byok.model);
      const permMode = mode === 'plan' ? 'plan'
        : perm === 'bypass' ? 'bypassPermissions'
        : perm === 'ask' ? 'default' : 'acceptEdits';
      args.push('--permission-mode', permMode);
      if (perm === 'auto' && mode !== 'plan')
        args.push('--allowedTools', 'Read,Edit,Write,Glob,Grep,TodoWrite,WebSearch,WebFetch');
      if (approved && approvedTools && approvedTools.length)
        args.push('--allowedTools', [...new Set(approvedTools.map((t) => t.name))].join(','));
      fs.mkdirSync(wsDir(s.id), { recursive: true });
      // stdin ditutup eksplisit (/dev/null): tanpa warning 3 detik.
      const child = spawn(CLAUDE_BIN, args, {
        cwd: wsDir(s.id), env, timeout: 15 * 60 * 1000, stdio: ['ignore', 'pipe', 'pipe'],
      });
      job.child = child;
      let buf = '', full = '', thoughts = '', usage = null, resultUsage = null, cost = null;
      let claudeSessionId = resumeId || null; const deniedTools = [];
      let usageSeq = 0, sawResult = false, resultFailed = false;
      const usageByMessage = new Map();
      const tools = [];
      const toolStartedAt = new Map();
      const handleLine = (line) => {
        if (!line.trim() || NOISE.test(line)) return;
        let ev;
        try { ev = JSON.parse(line); } catch {
          const t = cleanNoise(line);
          if (t.trim()) { addStep('raw', 'Output Claude', t, 'info'); send('raw', { line: t.slice(0, 500) }); }
          return;
        }
        if (ev.type === 'assistant' && ev.message) {
          if (ev.message.usage) {
            const key = ev.message.id || ev.uuid || ('usage-' + (++usageSeq));
            usageByMessage.set(key, usageOf(ev.message.usage));
            usage = null;
            for (const u of usageByMessage.values()) usage = addUsage(usage, u);
            send('usage', { usage, model: ev.message.model || db.byok.model, cumulative: true });
          }
          for (const block of ev.message.content || []) {
            if (block.type === 'text') {
              const t = cleanNoise(block.text); full += t; job.text = full;
              if (t.trim()) { addStep('text', 'Teks Claude', t, 'info'); send('text', { text: t }); }
            } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
              const t = block.thinking || block.text || '';
              if (t) {
                thoughts += t; job.thoughts = thoughts;
                addStep('thinking', 'Thinking block asli diterima dari provider', t, 'info');
                send('thought', { text: t });
              }
            } else if (block.type === 'tool_use') {
              const tool = { name: block.name, input: block.input, id: block.id };
              tools.push(tool); job.tools = tools; toolStartedAt.set(block.id, Date.now());
              addStep('tool_use', 'Tool dipakai: ' + (block.name || 'Tool'), toolTarget(block.input), 'running');
              send('tool', tool);
            }
          }
        } else if (ev.type === 'user' && ev.message) {
          for (const block of ev.message.content || []) {
            if (block.type === 'tool_result') {
              const txt = Array.isArray(block.content)
                ? block.content.map((c) => c.text || '').join('\n') : String(block.content || '');
              const clean = cleanNoise(txt).slice(0, 4000);
              const tool = tools.find((t) => t.id === block.tool_use_id);
              if (tool) { tool.result = clean; tool.isError = !!block.is_error; }
              if (PERM_DENIED.test(clean)) {
                const name = tool ? tool.name : ((/use\s+(\w+)/.exec(clean) || [])[1] || 'Tool');
                const input = tool ? tool.input : {};
                if (!deniedTools.some((d) => JSON.stringify(d) === JSON.stringify(approvalKey(name, input))))
                  deniedTools.push(approvalKey(name, input));
              }
              const toolDuration = toolStartedAt.has(block.tool_use_id)
                ? Date.now() - toolStartedAt.get(block.tool_use_id) : null;
              addStep('tool_result',
                (block.is_error ? 'Tool gagal: ' : 'Tool selesai: ') + (tool ? tool.name : 'Tool'),
                clean || (block.is_error ? 'Tool mengembalikan error tanpa detail.' : 'Tool selesai tanpa output teks.'),
                block.is_error ? 'error' : 'success', toolDuration);
              send('tool_result', { id: block.tool_use_id, text: clean, isError: !!block.is_error });
            }
          }
        } else if (ev.type === 'result') {
          sawResult = true;
          resultFailed = !!ev.is_error || /error|fail/i.test(String(ev.subtype || ''));
          if (ev.usage) resultUsage = usageOf(ev.usage);
          cost = ev.total_cost_usd ?? null;
          const durationMs = ev.duration_ms || (Date.now() - started);
          addStep(resultFailed ? 'failed' : 'done',
            resultFailed ? 'Claude selesai dengan error' : 'Claude selesai',
            ev.result || ev.subtype || 'Hasil akhir diterima dari Claude Code.',
            resultFailed ? 'error' : 'success', durationMs);
          send('result', { subtype: ev.subtype, cost, usage: resultUsage || usage, durationMs });
        } else if (ev.type === 'system' && ev.subtype === 'init') {
          addStep('session_ready', 'Claude Code siap',
            `Model ${ev.model || db.byok.model || 'default provider'}${ev.cwd ? ' · workspace ' + ev.cwd : ''}`, 'success');
          claudeSessionId = ev.session_id || claudeSessionId;
          send('init', { model: ev.model || db.byok.model, sessionId: ev.session_id });
        } else if (ev.type === 'system' && ev.subtype) {
          addStep('system', 'Event sistem: ' + ev.subtype, ev.message || ev.detail || '', 'info');
        }
      };
      child.stdout.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { handleLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
      });
      child.stderr.on('data', (c) => {
        const t = cleanNoise(String(c));
        if (t.trim()) {
          addStep('stderr', 'Peringatan dari Claude Code', t, 'error');
          send('stderr', { text: t.slice(0, 1000) });
        }
      });
      let closed = false;
      const finish = (code, errorMessage = null) => {
        if (closed) return; closed = true;
        if (buf.trim()) handleLine(buf);
        const durationMs = Date.now() - started;
        if (errorMessage) {
          addStep('failed', 'Claude gagal dijalankan', errorMessage, 'error', durationMs);
          send('error', { error: errorMessage });
        } else if (!sawResult) {
          const failed = job.stopRequested || code !== 0;
          addStep(failed ? 'failed' : 'done',
            job.stopRequested ? 'Claude dihentikan' : failed ? 'Claude gagal' : 'Claude selesai',
            job.stopRequested ? 'Proses dihentikan lewat tombol Stop sebelum hasil akhir diterima.'
              : `Proses Claude Code berakhir dengan kode ${code === null ? 'tidak diketahui' : code}.`,
            failed ? 'error' : 'success', durationMs);
        }
        const finalUsage = resultUsage || usage;
        let pending = null;
        if (deniedTools.length && !(approvalDepth > 0) && perm !== 'bypass') {
          pending = {
            id: crypto.randomBytes(6).toString('hex'), prompt, mode, permission: perm,
            tools: deniedTools, resumeId: claudeSessionId, t: new Date().toISOString(), status: 'pending',
          };
          s.pendingApprovals = (s.pendingApprovals || []).filter((x) => x.status === 'pending').slice(-4);
          s.pendingApprovals.push(pending);
          addStep('approval', 'Perlu persetujuanmu untuk tool',
            deniedTools.map((t) => t.name + (t.command ? ': ' + t.command : t.url ? ': ' + t.url : t.query ? ': ' + t.query : '')).join(' · '), 'error');
          if (!full.trim()) full = 'Claude berhenti karena tool butuh izinmu. Pilih Setujui sekali, Selalu di sesi ini, atau Tolak pada kartu approval di bawah.';
          send('approval_required', { pendingId: pending.id, tools: deniedTools, permission: perm });
        } else if (deniedTools.length && approvalDepth > 0) {
          full += '\n\nTool tetap ditolak sesudah approval, tidak diulang lagi biar token tidak kebakar loop. Cek mode izin di Pengaturan (Auto aman direkomendasikan).';
        }
        const meta = {
          role: 'assistant', text: full, thoughts, steps, tools,
          usage: finalUsage, cost, model: db.byok.model, permission: perm, pendingApprovalId: pending ? pending.id : null,
          durationMs, t: new Date().toISOString(),
        };
        s.messages.push(meta);
        saveDb(db); audit('prompt_done', `${s.id} exit=${code} tokens=${finalUsage ? finalUsage.total : '?'}`);
        job.status = pending ? 'waiting_approval' : job.stopRequested ? 'stopped'
          : (errorMessage || resultFailed || (!sawResult && code !== 0)) ? 'failed' : 'done';
        job.endedAt = new Date().toISOString(); job.durationMs = durationMs;
        job.usage = finalUsage; job.text = full; job.thoughts = thoughts;
        job.pendingApprovalId = pending ? pending.id : null; job.child = null;
        liveJobs.delete(s.id); touchJob(job, true); appendBrainJobLog(job);
        send('done', { code, usage: finalUsage, totals: sessionTotals(s), durationMs: meta.durationMs,
          model: meta.model, thoughts, steps, tools, job: jobPublic(job) });
        for (const sub of job.subscribers) if (!sub.writableEnded) sub.end();
        job.subscribers.clear();
      };
      child.on('error', (e) => finish(null, e.message));
      child.on('close', (code) => finish(code));
      // req close ditangani di atas: hanya lepas subscriber, job background tetap jalan.
    };
    const mPrompt = /^\/api\/sessions\/([a-f0-9]+)\/prompt$/.exec(p);
    if (mPrompt && req.method === 'POST') {
      const s = db.sessions.find((x) => x.id === mPrompt[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      const { prompt, mode, permission, approved, attachments } = await body(req);
      if (!prompt) return json(res, 400, { error: 'Prompt kosong.' });
      if (!db.byok) return json(res, 503, { error: 'API key belum diisi. Isi BYOK di Pengaturan dulu, jangan tempel key di chat.' });
      if (DESTRUCTIVE.test(prompt) && !approved && permission !== 'bypass')
        return json(res, 403, { error: 'approval_required', detail: 'Prompt mengandung perintah destruktif. Setujui lewat approval card untuk menjalankan.' });
      return runPrompt(s, { prompt, mode, permission, approved, attachments,
        approvedTools: approved ? [{ name: 'Bash' }] : [], approvalDepth: 0 });
    }
    const mApproval = /^\/api\/sessions\/([a-f0-9]+)\/approval$/.exec(p);
    if (mApproval && req.method === 'POST') {
      const s = db.sessions.find((x) => x.id === mApproval[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      const { pendingId, action } = await body(req);
      const pending = (s.pendingApprovals || []).find((x) => x.id === pendingId && x.status === 'pending');
      if (!pending) return json(res, 404, { error: 'Approval tidak ditemukan / sudah diputuskan.' });
      if (!db.byok) return json(res, 503, { error: 'API key belum diisi.' });
      if (action === 'reject') {
        pending.status = 'rejected'; saveDb(db); audit('approval_reject', s.id);
        return json(res, 200, { ok: true, rejected: true });
      }
      if (!['once', 'always'].includes(action)) return json(res, 400, { error: 'Aksi approval tidak dikenal.' });
      pending.status = action === 'always' ? 'approved_always' : 'approved_once';
      if (action === 'always') {
        s.alwaysApproved = s.alwaysApproved || [];
        for (const t of pending.tools) {
          const k = alwaysKey(t.name, t);
          if (!s.alwaysApproved.includes(k)) s.alwaysApproved.push(k);
        }
      }
      saveDb(db); audit('approval_' + action, s.id + ' ' + pending.tools.map((t) => t.name).join(','));
      const toolList = pending.tools.map((t) => t.name + (t.command ? ' `' + t.command + '`' : t.url ? ' ' + t.url : t.query ? ' "' + t.query + '"' : '')).join(', ');
      const cont = 'Pemilik sudah menyetujui tool berikut: ' + toolList +
        '. Lanjutkan tugas sebelumnya dari titik berhenti, jangan ulangi langkah yang sudah selesai, dan selesaikan jawabannya.';
      return runPrompt(s, {
        prompt: pending.resumeId ? cont : pending.prompt + '\n\n' + cont,
        displayPrompt: null, mode: pending.mode, permission: pending.permission,
        approved: true, attachments: [], approvedTools: pending.tools,
        approvalDepth: 1, resumeId: pending.resumeId,
      });
    }
    return json(res, 404, { error: 'Endpoint tidak ada.' });
  }

  const file = p === '/' ? 'index.html' : p.slice(1);
  const fp = path.join(__dirname, 'public', path.basename(file));
  if (fs.existsSync(fp)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(fp));
  }
  res.writeHead(404); res.end('404');
});

if (require.main === module)
  server.listen(PORT, '0.0.0.0', () => console.log(`claude-code-diremotin listen ${PORT}`));
module.exports = { cleanNoise, usageOf, addUsage, compactStepText, toolTarget, NOISE, zipCreate, zipParse, crc32, PERM_DENIED, approvalKey, alwaysKey };
