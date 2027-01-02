// PreToolUse hook Claude Code Diremotin: keputusan izin per tool.
// Mode dari env CCD_PERMISSION (ask|auto|bypass), persetujuan spesifik
// CCD_APPROVED_TOOLS (JSON [{name,command?,url?,query?}]) dan
// CCD_ALWAYS_TOOLS (JSON [nama tool / "Bash:curl"]).
'use strict';

const DESTRUCTIVE = /\b(rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|mkfs|dd\s+if=|shutdown|reboot|drop\s+table|truncate\s+table|format\s+[a-z]:|git\s+push|npm\s+publish|yarn\s+publish|pnpm\s+publish|docker\s+push|kubectl\s+delete|chmod\s+-R\s+777)/i;

function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === 'metadata.google.internal' || h === 'metadata.google') return true;
  if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') && h.includes(':') || h.startsWith('fd') && h.includes(':')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  // Hostname numerik desimal/oktal tunggal (mis. 2130706433 = 127.0.0.1)
  if (/^\d+$/.test(h)) return true;
  return false;
}
function urlsIn(text) {
  return String(text || '').match(/https?:\/\/[^\s'"`<>|;]+/gi) || [];
}
function hasPrivateUrl(text) {
  for (const u of urlsIn(text)) {
    try { if (isPrivateHost(new URL(u.replace(/[),.]+$/, '')).hostname)) return u; }
    catch { return u; }
  }
  return null;
}
function isCurlGet(command) {
  const c = String(command || '').trim();
  if (!/^(curl|wget)\b/.test(c)) return false;
  if (/[;&|`$><\n]/.test(c.replace(/https?:\/\/[^\s]+/g, ''))) {
    // Izinkan redirect output sederhana ke file relatif workspace.
    if (!/^(curl|wget)\b[^;&|`$\n]*\s>\s*[\w.\/-]+$/.test(c)) return false;
  }
  // Tolak flag kirim data / ubah method / upload / config / header auth.
  if (/\s(-d|--data|--data-raw|--data-binary|--data-urlencode|-F|--form|-T|--upload-file|-X|--request|--config|-K|--netrc|--user|-u|--oauth2-bearer|--aws-sigv4)\b/.test(c)) return false;
  if (/\s-H\s+['"]?(authorization|cookie|x-api-key)/i.test(c)) return false;
  if (!/https?:\/\//.test(c)) return false;
  return true;
}
const SAFE_BASH = /^(ls|pwd|cat|head|tail|wc|file|stat|echo|printf|date|whoami|hostname|uname|which|git\s+(status|diff|log|branch|show|remote\s+-v)|node\s+--version|npm\s+--version|python3?\s+--version|grep|rg|find)\b/;
function safeBash(command) {
  const c = String(command || '').trim();
  if (isCurlGet(c)) return true;
  if (/[;&|`$><\n]/.test(c)) return false;
  if (/^find\b/.test(c) && /-(delete|exec|execdir)\b/.test(c)) return false;
  if (/^(cat|head|tail|grep|rg|ls|stat|file)\b/.test(c) && /(\/etc\/|\/root\/|~\/\.ssh|\.env\b|master\.key|db\.json)/.test(c)) return false;
  return SAFE_BASH.test(c);
}
function matchesApproved(name, input, approved) {
  for (const a of approved || []) {
    if (!a || a.name !== name) continue;
    if (a.command && String(input.command || '') === a.command) return true;
    if (a.url && String(input.url || '') === a.url) return true;
    if (a.query && String(input.query || '') === a.query) return true;
    if (!a.command && !a.url && !a.query) return true;
  }
  return false;
}
function matchesAlways(name, input, always) {
  for (const a of always || []) {
    if (a === name) return true;
    if (name === 'Bash' && a.startsWith('Bash:')) {
      const prog = String(input.command || '').trim().split(/\s+/)[0];
      if (prog === a.slice(5)) return true;
    }
  }
  return false;
}
// return {decision:'allow'|'deny'|'ask', reason}
function classify(name, input, opts = {}) {
  input = input || {};
  const permission = opts.permission || 'auto';
  const target = input.command || input.url || input.query || input.file_path || input.path || '';
  const priv = hasPrivateUrl(target) || (input.url && isPrivateHost(safeHost(input.url)));
  if (priv) return { decision: 'deny', reason: 'URL privat/metadata diblokir anti-SSRF: ' + priv };
  if (matchesApproved(name, input, opts.approved) || matchesAlways(name, input, opts.always))
    return { decision: 'allow', reason: 'Sudah disetujui pemilik.' };
  // Kamar otak: baca/tulis diremotin + devlog selalu boleh tanpa approval
  // berulang (semua mode izin). Zona lain /brain tidak dimount; tetap tolak
  // eksplisit biar tidak ada jalan ke private/family/secret.
  const brainPath = String(input.file_path || input.path || '');
  if (/^\/brain\/(private|family)(\/|$)/.test(brainPath) || /\/\.env\b|master\.key/.test(brainPath)
    || (name === 'Bash' && /\/brain\/(private|family)(\/|\s|$)/.test(String(input.command || ''))))
    return { decision: 'deny', reason: 'Zona Brain terlarang: private/family/secret tidak boleh diakses.' };
  if (['Read', 'Edit', 'Write', 'Glob', 'Grep', 'NotebookRead'].includes(name)
    && /^\/brain\/(diremotin|devlog)(\/|$)/.test(brainPath))
    return { decision: 'allow', reason: 'Kamar otak Diremotin/devlog: akses tetap pemilik, tanpa approval berulang.' };
  if (name === 'Bash' && safeBash(input.command)
    && /\/brain\/(diremotin|devlog)(\/|\s|$)/.test(String(input.command || ''))
    && !/\/brain\/(private|family)/.test(String(input.command || '')))
    return { decision: 'allow', reason: 'Kamar otak Diremotin/devlog: Bash baca-saja tanpa approval berulang.' };
  const destructive = name === 'Bash' && DESTRUCTIVE.test(String(input.command || ''));
  if (permission === 'bypass')
    return { decision: 'allow', reason: 'Mode Bypass dipilih eksplisit pemilik (SSRF tetap diblokir).' };
  if (destructive)
    return { decision: 'ask', reason: 'Perintah destruktif/publish perlu approval eksplisit pemilik.' };
  if (permission === 'ask')
    return { decision: 'ask', reason: 'Mode Ask: tool perlu persetujuan pemilik.' };
  // auto aman
  if (['Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite', 'WebSearch', 'WebFetch', 'NotebookRead'].includes(name))
    return { decision: 'allow', reason: 'Auto aman: tool baca/edit workspace/web publik.' };
  if (name === 'Bash' && safeBash(input.command))
    return { decision: 'allow', reason: 'Auto aman: Bash baca-saja / curl GET publik.' };
  return { decision: 'ask', reason: 'Di luar daftar Auto aman, perlu persetujuan pemilik.' };
}
function safeHost(url) { try { return new URL(url).hostname; } catch { return ''; } }

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => raw += c);
  process.stdin.on('end', () => {
    let ev = {};
    try { ev = JSON.parse(raw || '{}'); } catch {}
    const parse = (v) => { try { return JSON.parse(v || '[]'); } catch { return []; } };
    const r = classify(ev.tool_name, ev.tool_input, {
      permission: process.env.CCD_PERMISSION || 'auto',
      approved: parse(process.env.CCD_APPROVED_TOOLS),
      always: parse(process.env.CCD_ALWAYS_TOOLS),
    });
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: r.decision,
        permissionDecisionReason: r.reason,
      },
    }));
  });
}
module.exports = { classify, isPrivateHost, hasPrivateUrl, isCurlGet, safeBash, DESTRUCTIVE };
