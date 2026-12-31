// Claude Code Diremotin — fondasi tahap 1
// Node stdlib only. Full auth pemilik (first-run setup), BYOK terenkripsi
// server-side, sesi/workspace per proyek, streaming SSE ke Claude Code CLI.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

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

function audit(event, detail) {
  db.audit.push({ t: new Date().toISOString(), event, detail: String(detail || '').slice(0, 300) });
  if (db.audit.length > 500) db.audit = db.audit.slice(-500);
  saveDb(db);
}
function hashPassword(pw, salt) {
  return crypto.scryptSync(pw, salt, 64).toString('hex');
}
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

// sesi login in-memory, cookie httpOnly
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
    // Claude Code memakai format Anthropic Messages: ANTHROPIC_BASE_URL
    // adalah root, CLI menambahkan /v1/messages sendiri. Base OpenAI-nya
    // https://api.keybit.web.id/v1 (chat/completions + models).
    baseUrl: 'https://api.keybit.web.id',
    apiBaseUrl: 'https://api.keybit.web.id/v1',
    defaultModel: 'kb/auto-keybit',
    models: [
      'kb/auto-keybit',
      'kb/deepseek-v4.1-flash',
      'kb/deepseek-v4.1-flash-1214',
      'kb/nemotron-3.5-lightning',
      'kb/sensenova-6.9-flash',
      'kb/muse-ember-1.1',
      'kb/subq-savant-1.5',
      'kb/qwen-3.8-27b',
    ],
    note: 'Keybit kompatibel OpenAI & Anthropic. Untuk Claude Code base URL Anthropic-nya https://api.keybit.web.id, model default kb/auto-keybit (tool call bisa, katalog publik 23 model). Key format kb-…, maks 3 IP, reset IP lewat bot @Keybitwebid_bot.',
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
function body(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function claudeVersion() {
  return new Promise((resolve) => {
    const p = spawn(CLAUDE_BIN, ['--version'], { timeout: 10000 });
    let out = '';
    p.stdout.on('data', (c) => out += c);
    p.on('error', () => resolve(null));
    p.on('close', () => resolve(out.trim() || null));
  });
}

const DESTRUCTIVE = /\b(rm\s+-rf|mkfs|dd\s+if=|shutdown|reboot|drop\s+table|truncate|format\s+[a-z]:)/i;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/health') {
    return json(res, 200, {
      ok: true, app: 'claude-code-diremotin', stage: 1,
      claude: await claudeVersion(),
      ownerSetup: !!db.owner, byokSet: !!db.byok,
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
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': `ccd=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 86400}`,
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (p === '/api/logout' && req.method === 'POST') {
    const m = /(?:^|;\s*)ccd=([a-f0-9]+)/.exec(req.headers.cookie || '');
    if (m) logins.delete(m[1]);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'ccd=; HttpOnly; Path=/; Max-Age=0' });
    return res.end(JSON.stringify({ ok: true }));
  }

  // semua /api lain wajib login pemilik
  if (p.startsWith('/api/')) {
    if (!sessionUser(req)) return json(res, 401, { error: 'Login pemilik dulu.' });

    if (p === '/api/byok' && req.method === 'POST') {
      const { provider, apiKey, model, baseUrl } = await body(req);
      if (!PROVIDERS[provider]) return json(res, 400, { error: 'Provider tidak dikenal.' });
      if (!apiKey || apiKey.length < 8) return json(res, 400, { error: 'API key kosong.' });
      let cleanBase = (baseUrl || PROVIDERS[provider].baseUrl || '').trim().replace(/\/+$/, '');
      // Keybit: user sering menempel base OpenAI .../v1; Claude Code butuh
      // root Anthropic, jadi /v1 di ujung dibuang khusus provider ini.
      if (provider === 'keybit') cleanBase = cleanBase.replace(/\/v1$/, '') || PROVIDERS.keybit.baseUrl;
      db.byok = {
        provider,
        model: (model || '').trim() || PROVIDERS[provider].defaultModel || '',
        baseUrl: cleanBase,
        key: encryptKey(apiKey.trim()), savedAt: new Date().toISOString(),
      };
      saveDb(db); audit('byok_saved', provider);
      return json(res, 200, { ok: true, provider, model: db.byok.model });
    }
    if (p === '/api/byok' && req.method === 'DELETE') {
      db.byok = null; saveDb(db); audit('byok_deleted', '');
      return json(res, 200, { ok: true });
    }

    if (p === '/api/sessions' && req.method === 'GET') {
      return json(res, 200, { sessions: db.sessions.map(({ messages, ...s }) => s) });
    }
    if (p === '/api/sessions' && req.method === 'POST') {
      const { title } = await body(req);
      const id = crypto.randomBytes(6).toString('hex');
      const ws = path.join(DATA, 'workspaces', id);
      fs.mkdirSync(ws, { recursive: true });
      const s = { id, title: title || 'Sesi baru', createdAt: new Date().toISOString(), messages: [] };
      db.sessions.unshift(s); saveDb(db); audit('session_create', id);
      return json(res, 200, { session: s });
    }

    const mPrompt = /^\/api\/sessions\/([a-f0-9]+)\/prompt$/.exec(p);
    if (mPrompt && req.method === 'POST') {
      const s = db.sessions.find((x) => x.id === mPrompt[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      const { prompt, mode } = await body(req);
      if (!prompt) return json(res, 400, { error: 'Prompt kosong.' });
      if (!db.byok) return json(res, 503, { error: 'API key belum diisi. Isi BYOK di Pengaturan dulu, jangan tempel key di chat.' });
      if (DESTRUCTIVE.test(prompt) && mode !== 'bypass-approved')
        return json(res, 403, { error: 'Prompt mengandung perintah destruktif. Butuh approval eksplisit mode bypass-approved.' });

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      s.messages.push({ role: 'user', text: prompt, t: new Date().toISOString() });
      saveDb(db); audit('prompt', s.id);

      const env = { ...process.env, HOME: process.env.HOME || '/home/fik' };
      const key = decryptKey(db.byok.key);
      if (db.byok.provider === 'anthropic') env.ANTHROPIC_API_KEY = key;
      else { env.ANTHROPIC_AUTH_TOKEN = key; if (db.byok.baseUrl) env.ANTHROPIC_BASE_URL = db.byok.baseUrl; }
      // Gateway non-Anthropic tidak kenal model kecil bawaan Claude Code,
      // arahkan model utama + kecil ke model pilihan pemilik.
      if (db.byok.provider !== 'anthropic' && db.byok.model) {
        env.ANTHROPIC_MODEL = db.byok.model;
        env.ANTHROPIC_SMALL_FAST_MODEL = db.byok.model;
      }
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
      if (db.byok.model) args.push('--model', db.byok.model);
      args.push('--permission-mode', mode === 'plan' ? 'plan' : 'acceptEdits');
      const child = spawn(CLAUDE_BIN, args, {
        cwd: path.join(DATA, 'workspaces', s.id), env, timeout: 15 * 60 * 1000,
      });
      let buf = '', full = '';
      child.stdout.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line);
            if (ev.type === 'assistant' && ev.message) {
              for (const block of ev.message.content || []) {
                if (block.type === 'text') { full += block.text; send('text', { text: block.text }); }
                if (block.type === 'tool_use') send('tool', { name: block.name, input: block.input });
              }
            } else if (ev.type === 'result') send('result', { subtype: ev.subtype, cost: ev.total_cost_usd });
          } catch { send('raw', { line: line.slice(0, 500) }); }
        }
      });
      child.stderr.on('data', (c) => send('stderr', { text: String(c).slice(0, 500) }));
      child.on('error', (e) => { send('error', { error: e.message }); res.end(); });
      child.on('close', (code) => {
        s.messages.push({ role: 'assistant', text: full, t: new Date().toISOString() });
        saveDb(db); audit('prompt_done', `${s.id} exit=${code}`);
        send('done', { code }); res.end();
      });
      req.on('close', () => child.kill('SIGTERM'));
      return;
    }
    return json(res, 404, { error: 'Endpoint tidak ada.' });
  }

  // frontend statis
  const file = p === '/' ? 'index.html' : p.slice(1);
  const fp = path.join(__dirname, 'public', path.basename(file));
  if (fs.existsSync(fp)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(fp));
  }
  res.writeHead(404); res.end('404');
});

server.listen(PORT, '0.0.0.0', () => console.log(`claude-code-diremotin listen ${PORT}`));
