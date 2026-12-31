// Claude Code Diremotin — UI Space 1:1, backend nyata.
// Node stdlib only. Full auth pemilik, BYOK terenkripsi server-side,
// sesi/workspace per proyek, streaming SSE stream-json Claude Code CLI
// (teks, thoughts/thinking, tool, usage token), panel workspace nyata.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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
for (const s of db.sessions || []) { s.messages = s.messages || []; s.project = s.project || 'workspace'; }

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
    defaultModel: 'kb/auto-keybit',
    models: ['kb/auto-keybit','kb/deepseek-v4.1-flash','kb/deepseek-v4.1-flash-1214','kb/nemotron-3.5-lightning','kb/sensenova-6.9-flash','kb/muse-ember-1.1','kb/subq-savant-1.5','kb/qwen-3.8-27b'],
    note: 'Keybit kompatibel OpenAI & Anthropic. Untuk Claude Code base URL Anthropic-nya https://api.keybit.web.id, model default kb/auto-keybit (tool call bisa). Key maks 3 IP, reset IP lewat bot @Keybitwebid_bot.',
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
const DESTRUCTIVE = /\b(rm\s+-rf|mkfs|dd\s+if=|shutdown|reboot|drop\s+table|truncate|format\s+[a-z]:)/i;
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
function sessionTotals(s) {
  const t = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, total: 0 };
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/health') {
    return json(res, 200, {
      ok: true, app: 'claude-code-diremotin', stage: 2,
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
        id: s.id, title: s.title, project: s.project || 'workspace', createdAt: s.createdAt,
        totals: sessionTotals(s), messageCount: (s.messages || []).length,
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
      return json(res, 200, { session: { id: s.id, title: s.title, project: s.project, createdAt: s.createdAt, totals: sessionTotals(s) }, messages: s.messages });
    }
    if (mSess && req.method === 'DELETE') {
      db.sessions = db.sessions.filter((x) => x.id !== mSess[1]);
      saveDb(db); audit('session_delete', mSess[1]);
      return json(res, 200, { ok: true });
    }

    const mWs = /^\/api\/sessions\/([a-f0-9]+)\/(files|file|git|terminal|upload)$/.exec(p);
    if (mWs) {
      const s = db.sessions.find((x) => x.id === mWs[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      fs.mkdirSync(wsDir(s.id), { recursive: true });
      if (mWs[2] === 'files' && req.method === 'GET') {
        const out = [];
        const walk = (dir, rel, depth) => {
          if (depth > 4 || out.length > 300) return;
          for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (e.name === '.git' || e.name === 'node_modules') continue;
            const r = rel ? rel + '/' + e.name : e.name;
            if (e.isDirectory()) { out.push({ name: r + '/', dir: true }); walk(path.join(dir, e.name), r, depth + 1); }
            else out.push({ name: r, size: fs.statSync(path.join(dir, e.name)).size });
          }
        };
        walk(wsDir(s.id), '', 0);
        return json(res, 200, { files: out });
      }
      if (mWs[2] === 'file' && req.method === 'GET') {
        const fp = safeWsPath(s.id, url.searchParams.get('path') || '');
        if (!fp || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return json(res, 404, { error: 'File tidak ada.' });
        return json(res, 200, { path: url.searchParams.get('path'), text: fs.readFileSync(fp, 'utf8').slice(0, 100000) });
      }
      if (mWs[2] === 'git' && req.method === 'GET') {
        const st = await runCmd('git', ['status', '--short', '--branch'], wsDir(s.id));
        const log = await runCmd('git', ['log', '--oneline', '-5'], wsDir(s.id));
        const diff = await runCmd('git', ['diff', '--stat'], wsDir(s.id));
        const isRepo = st.code === 0;
        return json(res, 200, { isRepo, status: isRepo ? st.stdout : 'Workspace sesi ini belum repo git.', log: log.stdout, diffStat: diff.stdout });
      }
      if (mWs[2] === 'terminal' && req.method === 'POST') {
        const { command } = await body(req);
        if (!command) return json(res, 400, { error: 'Perintah kosong.' });
        if (DESTRUCTIVE.test(command)) return json(res, 403, { error: 'Perintah destruktif ditolak di terminal mini.' });
        audit('terminal', command.slice(0, 120));
        const r = await runCmd('/bin/sh', ['-c', command], wsDir(s.id), 30000);
        return json(res, 200, { code: r.code, stdout: cleanNoise(r.stdout).slice(0, 20000), stderr: cleanNoise(r.stderr).slice(0, 5000) });
      }
      if (mWs[2] === 'upload' && req.method === 'POST') {
        const { name, dataBase64 } = await body(req, 8e6);
        const safe = path.basename(String(name || 'lampiran')).replace(/[^\w.\- ]/g, '_');
        if (!dataBase64) return json(res, 400, { error: 'Data lampiran kosong.' });
        const dir = path.join(wsDir(s.id), 'uploads');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, safe), Buffer.from(dataBase64, 'base64'));
        audit('upload', safe);
        return json(res, 200, { ok: true, path: 'uploads/' + safe });
      }
    }

    const mPrompt = /^\/api\/sessions\/([a-f0-9]+)\/prompt$/.exec(p);
    if (mPrompt && req.method === 'POST') {
      const s = db.sessions.find((x) => x.id === mPrompt[1]);
      if (!s) return json(res, 404, { error: 'Sesi tidak ditemukan.' });
      const { prompt, mode, permission, approved, attachments } = await body(req);
      if (!prompt) return json(res, 400, { error: 'Prompt kosong.' });
      if (!db.byok) return json(res, 503, { error: 'API key belum diisi. Isi BYOK di Pengaturan dulu, jangan tempel key di chat.' });
      if (DESTRUCTIVE.test(prompt) && !approved && permission !== 'bypass')
        return json(res, 403, { error: 'approval_required', detail: 'Prompt mengandung perintah destruktif. Setujui lewat approval card untuk menjalankan.' });

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      s.messages.push({ role: 'user', text: prompt, attachments: attachments || [], t: new Date().toISOString() });
      saveDb(db); audit('prompt', s.id);
      const started = Date.now();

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
      const args = ['-p', fullPrompt, '--output-format', 'stream-json', '--verbose'];
      if (db.byok.model) args.push('--model', db.byok.model);
      const permMode = mode === 'plan' ? 'plan'
        : permission === 'bypass' || approved ? 'bypassPermissions' : 'acceptEdits';
      args.push('--permission-mode', permMode);
      fs.mkdirSync(wsDir(s.id), { recursive: true });
      // stdin ditutup eksplisit (/dev/null): tanpa warning 3 detik.
      const child = spawn(CLAUDE_BIN, args, {
        cwd: wsDir(s.id), env, timeout: 15 * 60 * 1000, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let buf = '', full = '', thoughts = '', usage = null, resultUsage = null, cost = null;
      const tools = [];
      const handleLine = (line) => {
        if (!line.trim() || NOISE.test(line)) return;
        let ev;
        try { ev = JSON.parse(line); } catch { const t = cleanNoise(line); if (t.trim()) send('raw', { line: t.slice(0, 500) }); return; }
        if (ev.type === 'assistant' && ev.message) {
          if (ev.message.usage) { usage = usageOf(ev.message.usage); send('usage', { usage, model: ev.message.model || db.byok.model }); }
          for (const block of ev.message.content || []) {
            if (block.type === 'text') { const t = cleanNoise(block.text); full += t; if (t) send('text', { text: t }); }
            else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
              const t = block.thinking || block.text || '';
              if (t) { thoughts += t; send('thought', { text: t }); }
            } else if (block.type === 'tool_use') {
              const tool = { name: block.name, input: block.input, id: block.id };
              tools.push(tool); send('tool', tool);
            }
          }
        } else if (ev.type === 'user' && ev.message) {
          for (const block of ev.message.content || []) {
            if (block.type === 'tool_result') {
              const txt = Array.isArray(block.content)
                ? block.content.map((c) => c.text || '').join('\n') : String(block.content || '');
              const tool = tools.find((t) => t.id === block.tool_use_id);
              if (tool) tool.result = cleanNoise(txt).slice(0, 4000);
              send('tool_result', { id: block.tool_use_id, text: cleanNoise(txt).slice(0, 4000), isError: !!block.is_error });
            }
          }
        } else if (ev.type === 'result') {
          if (ev.usage) resultUsage = usageOf(ev.usage);
          cost = ev.total_cost_usd ?? null;
          send('result', { subtype: ev.subtype, cost, usage: resultUsage, durationMs: ev.duration_ms || (Date.now() - started) });
        } else if (ev.type === 'system' && ev.subtype === 'init') {
          send('init', { model: ev.model || db.byok.model, sessionId: ev.session_id });
        }
      };
      child.stdout.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { handleLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
      });
      child.stderr.on('data', (c) => {
        const t = cleanNoise(String(c));
        if (t.trim()) send('stderr', { text: t.slice(0, 1000) });
      });
      let closed = false;
      child.on('error', (e) => { send('error', { error: e.message }); if (!res.writableEnded) res.end(); });
      child.on('close', (code) => {
        if (closed) return; closed = true;
        if (buf.trim()) handleLine(buf);
        const finalUsage = resultUsage || usage;
        const meta = {
          role: 'assistant', text: full, thoughts, tools,
          usage: finalUsage, cost, model: db.byok.model,
          durationMs: Date.now() - started, t: new Date().toISOString(),
        };
        s.messages.push(meta);
        saveDb(db); audit('prompt_done', `${s.id} exit=${code} tokens=${finalUsage ? finalUsage.total : '?'}`);
        send('done', { code, usage: finalUsage, totals: sessionTotals(s), durationMs: meta.durationMs, model: meta.model, thoughts, tools });
        if (!res.writableEnded) res.end();
      });
      req.on('close', () => { if (!closed) child.kill('SIGTERM'); });
      return;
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
module.exports = { cleanNoise, usageOf, NOISE };
