# Coding Standards — `wa-autoreply-bot`

Dokumen ini menetapkan standar penulisan kode yang berlaku untuk seluruh perubahan di repository `wa-autoreply-bot` (CV. Asia Plastik WhatsApp Auto-Reply Bot).

## 1. Runtime & Modul
- **Node.js ESM (`"type": "module"`):** gunakan `import` / `export` di seluruh file `.js`. Gunakan ekstensi `.cjs` hanya untuk konfigurasi yang membutuhkan CommonJS (seperti `ecosystem.config.cjs`).
- **Node Built-in Prefix:** impor modul bawaan Node.js dengan prefix `node:` (mis. `import fs from 'node:fs'`, `import path from 'node:path'`).
- **Minimum Node.js:** targetkan Node.js `>= 20` (sesuai kebutuhan `@whiskeysockets/baileys` v7).

## 2. Pemisahan Tanggung Jawab (Module Boundaries)
Setiap modul di `src/` harus memiliki satu tanggung jawab utama:
- `src/config.js`: pembacaan, validasi, dan normalisasi environment variable (`.env`) serta pemuatan file JSON konfigurasi (`menu.json`, `catalog.json`). Tidak boleh ada `process.env` tersebar langsung di modul lain.
- `src/schedule.js`: seluruh perhitungan tanggal, jam kerja, dan zona waktu (`Intl.DateTimeFormat` berdasarkan `config.timezone`, bukan waktu lokal OS).
- `src/filter.js`: fungsi murni (*pure functions*) untuk validasi JID, normalisasi kontak (`@s.whatsapp.net` & `@lid`), deteksi *self-chat*, *stale message*, dan filter pesan nyata vs event protokol.
- `src/file-utils.js`: helper bersama pembacaan JSON aman dan penulisan atomik (`writeJsonAtomic` via `.tmp` → `rename`).
- `src/http-errors.js`: hierarki class error HTTP bertipe (`HttpError`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `LockConflictError`) tanpa pemetaan berbasis regex.
- `src/state.js`: persistensi status harian (`data/daily-state.json`) menggunakan `writeJsonAtomic` dan reset harian otomatis jam `00:00`.
- `src/constants.js`: konstanta terpusat untuk status kontak (`CONTACT_STATUS`), stage menu (`MENU_STAGE`), ID opsi menu (`MENU_OPTION_ID`), dan kredensial bootstrap default (`DEFAULT_BOOTSTRAP_ADMIN`).
- `src/menu.js`: seluruh pembuatan payload interaktif (`interactive.nativeFlow`), pengiriman dengan fallback teks (`sendWithFallback`), dan pencocokan klik tombol/teks menu.
- `src/catalog.js`: pemuatan data katalog produk (`catalog.json`), pencarian kategori, pemformatan teks produk, dan unduh gambar dengan timeout eksplisit.
- `src/firebase-logger.js`: penyimpanan & query log chat ke Firebase Cloud Firestore secara *non-blocking* dan *fault-tolerant* (jatuh kembali ke *no-op logger* bila nonaktif atau file kredensial belum ada).
- `src/admin-auth.js`: hashing password (`scrypt`), token sesi bertanda tangan HMAC-SHA256, dan penyimpanan akun multi-admin (`admin_users` di Firestore dengan fallback JSON lokal).
- `src/inbox-store.js`: penyimpanan thread Shared Live Inbox (`wa_chat_threads`) dan penguncian atomik antar-admin (`claim`, `release`, `transfer`, `takeover`) berbasis Firestore transaction.
- `src/wa-manager.js`: manajemen multi-nomor WhatsApp (sesi `auth_info/` & `auth_info_accounts/<id>/`, QR per nomor, kirim balasan dari Dashboard, dan kontrol kontak lintas nomor).
- `src/api-server.js` & `src/routes/`: REST API HTTP native (`node:http`) yang dipisah per domain (`admin-routes.js`, `inbox-routes.js`, `bot-routes.js`) untuk Web Admin Dashboard terpisah.
- `src/message-handler.js`: orkestrasi alur pesan masuk/keluar, timer menu tertunda, katalog foto, pencatatan log chat, dan self-test; injeksikan dependensi waktu/jaringan (`deps`) agar dapat diuji tanpa koneksi WhatsApp asli.
- `src/bot.js`: komposisi startup bot (`wa-manager`, `inbox-store`, `firebase-logger`, `admin-auth`, dan `api-server`) beserta graceful shutdown.
- `dashboard/`: aplikasi frontend React + Vite terpisah untuk Admin Dashboard (dijalankan mandiri di port `5173`, berkomunikasi dengan API bot di port `3001`).

## 3. Aturan Keamanan & Anti-Ban WhatsApp
- **Larangan Data Sensitif di Git:** dilarang keras meng-commit `auth_info/`, `.env`, `data/`, `qr.png`, `firebase-service-account.json` (kunci Firebase Admin SDK), atau nomor telepon pribadi/pelanggan sungguhan (termasuk di file `tests/` — selalu gunakan nomor dummy seperti `6281111111111`).
- **Prioritas Mutlak `admin_paused`:** begitu admin asli membalas manual (`fromMe = true` dan bukan echo pesan bot), status `admin_paused` **tidak boleh tertimpa** oleh balasan bot yang sedang berjalan, timer tertunda harus langsung dibatalkan, dan bot wajib diam total untuk kontak tersebut sampai `00:00`.
- **Anti-Echo & Anti-Loop:** setiap pesan yang dikirim bot (`sock.sendMessage`) wajib dicatat ID-nya melalui `rememberBotMessage` agar echo `fromMe = true` tidak salah terdeteksi sebagai balasan admin.
- **Anti-Spam & Rate Limiting:** selalu beri jeda natural sebelum membalas dan jeda antar pengiriman media (foto produk), serta batasi jumlah foto per kategori melalui konfigurasi.
- **Hanya Chat Pribadi:** selalu abaikan grup (`@g.us`), status/broadcast (`@broadcast`), dan channel (`@newsletter`).

## 4. Konsistensi Data, Penamaan, & Error Handling
- **Single Source of Truth:** jadwal operasional, teks menu, daftar kategori, dan ID opsi tidak boleh saling bertentangan antara `src/config.js`, `menu.json`, `catalog.json`, dan kode. Hindari duplikasi *magic string* lintas file.
- **Fallback Aman:** pengiriman pesan interaktif (`interactive.nativeFlow`) wajib memiliki fallback ke pesan teks bernomor bila gagal, dan kegagalan unduh satu foto produk tidak boleh menghentikan alur atau menjatuhkan proses bot.
- **Network Safety:** setiap `fetch()` eksternal wajib memakai `AbortController` dengan timeout eksplisit.
- **Penamaan & Gaya:**
  - `camelCase` untuk fungsi dan variabel, `PascalCase` untuk class, `UPPER_SNAKE_CASE` untuk konstanta dan env var.
  - Gunakan 2 spasi indentasi, tanda kutip tunggal (`'`), dan titik koma (`;`).
  - Tulis komentar singkat dalam Bahasa Indonesia untuk menjelaskan *alasan* (*why*) aturan bisnis, bukan mengulang kode.

## 5. Pengujian (Testing)
- Setiap perubahan logika bisnis di `src/` wajib disertai unit/integration test di `tests/*.test.js` menggunakan `node:test` dan `node:assert/strict`.
- Tes wajib berjalan cepat, deterministik, dan **offline** (tanpa menyentuh server WhatsApp atau jaringan eksternal) serta membersihkan folder sementara (`os.tmpdir()`) di blok `finally`.
- Seluruh suite `npm test` wajib lulus 100% sebelum commit/push.
