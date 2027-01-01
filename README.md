# Claude Code Diremotin

Aplikasi Claude Code pribadi di server ham Diremotin: chat ala Gemini,
tema Default / Diremotin / Coding Serius, full auth pemilik, bebas coding
dengan API key sendiri (BYOK terenkripsi server-side), workspace per sesi,
streaming SSE dari Claude Code CLI.

## Status tahap 1

- Backend Node stdlib, bind `127.0.0.1:3005` saja (belum publik).
- Auth pemilik: first-run setup username+password (scrypt), cookie httpOnly.
- BYOK: provider Keybit/Anthropic/Adaption/OpenRouter/NVIDIA/custom, key
  AES-256-GCM di `data/db.json`, master key `data/master.key` (600). Key
  tidak pernah dikirim balik ke frontend.
- Keybit (provider utama Fikham): kompatibel OpenAI & Anthropic. Base OpenAI
  `https://api.keybit.web.id/v1` (`/chat/completions`, `/models`, Bearer),
  katalog publik tanpa auth `https://api.keybit.web.id/keybit/models`
  (23 model online saat dicek 2026-12-31). Untuk Claude Code dipakai format
  Anthropic: `ANTHROPIC_BASE_URL=https://api.keybit.web.id` (root, CLI
  menambahkan `/v1/messages`), `ANTHROPIC_AUTH_TOKEN=<key kb-…>`, model
  default `kb/auto-keybit`, model kecil diarahkan ke model yang sama.
  Pilihan model lain di UI: `kb/deepseek-v4.1-flash`,
  `kb/deepseek-v4.1-flash-1214`, `kb/nemotron-3.5-lightning`,
  `kb/sensenova-6.9-flash`, `kb/muse-ember-1.1`, `kb/subq-savant-1.5`,
  `kb/qwen-3.8-27b`. Key maks 3 IP, reset lewat bot @Keybitwebid_bot.
  Coding live Keybit baru terbukti sesudah key asli diisi dan prompt tes jalan.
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

- `code.diremotin.com` live aman sejak 2026-12-31 20.03 WIB: ingress
  tunnel ham ke `127.0.0.1:3005`, Cloudflare Access application aktif
  (policy `Tasuke Code`, Allow email pemilik, 24 jam), publik tanpa login
  302 redirect Access, API lokal tanpa login pemilik 401. Kuma ham id 13
  dan myid id 13 memonitor URL ini 60 detik retry 3 menerima 302,
  heartbeat Up. Berikutnya Fikham login Access, buat akun pemilik
  first-run, isi BYOK Keybit model `kb/auto-keybit`, prompt tes Plan/Build.
- Demo client sandbox terpisah, approval card perintah destruktif,
  file explorer/terminal/git/preview, Kuma ham+myid sesudah publik live.

## Tahap 2 — UI Space 1:1 + thoughts/token (2026-12-31 malam)

- Tampilan port 1:1 dari Space `claude-code-diremotin`: sidebar sesi/proyek
  ciut, sapaan + chip saran, composer melayang (lampiran nyata ke
  `uploads/`, Plan/Build, pilihan model provider, kirim/stop), kartu
  tool/diff, approval card destruktif, drawer workspace File/Terminal/Git/
  Preview nyata, modal Pengaturan BYOK + mode izin Ask/Auto/Bypass,
  tiga tema tersimpan, panel Backend.
- Streaming parse stream-json: teks, thinking/thoughts, tool_use/
  tool_result, usage input/output/cache per jawaban + total sesi.
  Indikator token di chip header dan bubble; tombol segitiga ▾ per bubble
  membuka panel thoughts + langkah tool + rincian token + durasi/model
  (default auto-hide, klik reveal, klik lagi hide).
- stdin Claude ditutup eksplisit (`stdio ignore` = /dev/null), warning
  stdin dan penanda `unrecognized_model` difilter, error asli tetap tampil.
- Belum aktif: demo client terpisah, sandbox container per sesi,
  sisa kuota provider dari API.

## Paket 1 — UI HP + file manager + plugin (2027-01-01)

- UI HP: breakpoint drawer 1100px, sidebar sembunyi default di HP/tablet
  dibuka hamburger + overlay, header ringkas tidak kepotong, composer lega,
  target sentuh 44px, tiga tema tetap, desktop tidak regresi.
  Screenshot 390px dan 1280px overflow 0.
- File manager workspace sesi: pohon folder, buka/edit/simpan file teks,
  buat file/folder, rename/pindah, hapus dengan konfirmasi, upload,
  download, ekspor ZIP workspace, impor ZIP proyek (anti zip-slip atomik,
  batas ZIP 30 MB, 2000 entri, total 100 MB, per file 50 MB).
  Semua path terkunci workspace sesi, auth pemilik wajib.
- Menu Plugin: daftar skills `~/.claude/skills` server + buat/hapus skill
  (SKILL.md), MCP user `~/.claude.json` tambah/hapus + MCP project
  `.mcp.json` workspace dibaca, plugin Claude Code tercatat.
  Nilai env/header MCP tidak pernah ditampilkan. Plugin marketplace
  dari UI belum didukung.
- Slash commands composer + autocomplete: `/help`, `/clear`,
  `/compact` (ringkasan lokal tanpa memanggil model, token tetap tercatat),
  `/model <nama>`, `/cost`.

## Paket 2 — checkpoint, Git, terminal, sesi, usage (2027-01-01)

- Checkpoint/undo: snapshot ZIP workspace otomatis sebelum prompt Build dan
  sebelum rollback, manual juga bisa; daftar checkpoint, lihat perubahan
  per file (baru/diubah/dihapus), terima file sekarang atau tolak
  (pulihkan dari checkpoint), rollback penuh dengan konfirmasi
  (folder `.git` dipertahankan).
- Git lengkap: init, add semua, commit (add otomatis), buat/pindah
  branch, log/diff/status, push/pull hanya remote yang sudah
  terkonfigurasi — UI tidak menerima token/kredensial.
- Terminal berurutan: cwd persisten (`cd` didukung, terkunci workspace),
  riwayat perintah, stop proses, dev server background + log,
  preview port lokal terauth `/port-preview/<port>/` (port app ditolak).
- Sesi: rename, cari judul/proyek, duplikat (pesan + file workspace),
  arsip/tampilkan arsip, ekspor chat Markdown.
- Usage: token per hari/model/sesi dari usage lokal provider, peringatan
  boros di atas 100 ribu token. Sisa kuota Keybit tidak ditampilkan
  karena API resmi kuota per key belum terverifikasi.
- Lampiran: pratinjau thumbnail gambar di composer, tempel screenshot
  (paste) langsung jadi lampiran.

## Perbaikan segitiga, langkah realtime, token kumulatif (2027-01-01)

- Panel langkah/token per bubble sekarang node stabil: streaming hanya
  memperbarui isi panel, tidak mengganti node. Tombol segitiga selalu
  mengambil panel yang sedang tampil, default auto-hide, klik membuka,
  klik lagi menutup, `aria-expanded` sinkron.
- Server mengirim event SSE `step` dan menyimpan timeline di pesan:
  checkpoint sebelum Build, sesi dimulai/siap, teks interim, thinking
  block asli bila provider mengirim, tool_use beserta target, tool_result
  berhasil/gagal beserta durasi, peringatan stderr, selesai/gagal.
  Setiap langkah punya timestamp, elapsed, status, dan detail ringkas
  dengan secret umum disembunyikan.
- Bila provider seperti Keybit tidak mengirim thinking block, UI memberi
  label jujur **Langkah Claude** dan menjelaskan timeline itu langkah
  nyata, bukan pikiran internal yang dikarang.
- Usage assistant selama streaming dijumlahkan per message ID sehingga
  chip dan panel token kumulatif; usage final memakai event `result`
  provider sebagai angka akurat bila tersedia.

## Mode izin tool (1 Jan 2027)

- **Auto aman (default, direkomendasikan)**: Read/Edit/Write workspace, WebSearch, WebFetch, Bash baca-saja dan `curl`/`wget` GET publik auto-approve lewat hook `permission-hook.js` (PreToolUse). Perintah destruktif (`rm -rf`, `mkfs`, `dd`, `git push`, publish) tetap berhenti di kartu approval.
- **Ask**: tool berhenti, kartu **Setujui sekali / Selalu di sesi ini / Tolak** muncul; klik setujui melanjutkan sesi Claude (`--resume`) dengan tool persis itu diizinkan, tanpa mengulang dari nol. Approval yang tetap ditolak tidak di-loop.
- **Bypass**: semua tool jalan tanpa jeda, hanya sesudah konfirmasi eksplisit pemilik di Pengaturan.
- URL privat/metadata (localhost, 10/8, 172.16/12, 192.168/16, 169.254/16, `metadata.google.internal`) diblokir anti-SSRF di semua mode.
- Chip **🛡 Izin** di composer menunjukkan mode aktif; klik untuk ganti di Pengaturan.

## Efek UI vanilla (1 Jan 2027)

- Sepuluh pola efek diterapkan tanpa React/dependensi/biaya: gooey melt
  dekoratif di strip lampiran, voice glow + voice ring saat dikte,
  image accordion pratinjau lampiran, border beam composer sesudah
  streaming >3 detik, create menu morph, liquid metal ringan tombol
  kirim, follow-through slider banding dua gambar di tab Preview,
  thinking orbs status Langkah Claude, distortion wave lembut saat
  prompt dikirim (bukan saat approval).
- Toggle **Pengaturan → Efek UI** tersimpan lokal; `prefers-reduced-motion`
  mematikan animasi dan menyisakan status teks/warna statis.
- Dikte memakai `SpeechRecognition` browser bila tersedia dan level mic
  lokal untuk glow/ring. Browser dapat memproses audio lewat layanannya;
  aplikasi tidak menyimpan rekaman. Bila tidak didukung, UI memberi tahu
  jujur dan menyarankan keyboard suara HP.
- Tes statis: `node tests/ui-effects.test.js` (15 tes). Screenshot QC
  HP 390 dan desktop 1280 overflow 0.
