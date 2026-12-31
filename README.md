# Claude Code Diremotin

Aplikasi Claude Code pribadi di server ham Diremotin: chat ala Gemini,
tema Default / Diremotin / Coding Serius, full auth pemilik, bebas coding
dengan API key sendiri (BYOK terenkripsi server-side), workspace per sesi,
streaming SSE dari Claude Code CLI.

## Status tahap 1

- Backend Node stdlib, bind `127.0.0.1:3005` saja (belum publik).
- Auth pemilik: first-run setup username+password (scrypt), cookie httpOnly.
- BYOK: provider Anthropic/Adaption/OpenRouter/NVIDIA/custom, key AES-256-GCM
  di `data/db.json`, master key `data/master.key` (600). Key tidak pernah
  dikirim balik ke frontend.
- Sesi: workspace folder per sesi di `data/workspaces/<id>`, prompt menjalankan
  `claude -p --output-format stream-json`, mode Plan/Build (acceptEdits),
  prompt destruktif ditolak tanpa approval eksplisit.
- Coding live baru terbukti sesudah API key pemilik diisi dan prompt tes jalan.

## Jalankan di ham

```bash
cd ~/apps/claude-code-diremotin
mkdir -p data/home
docker compose up -d
curl -s http://127.0.0.1:3005/health
```

## Berikutnya

- Ingress `code.diremotin.com` lewat tunnel ham + Cloudflare Access
  (hanya email pemilik), sesudah auth gate terbukti.
- Demo client sandbox terpisah, approval card perintah destruktif,
  file explorer/terminal/git/preview, Kuma ham+myid sesudah publik live.
