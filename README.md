# WhatsApp Auto-Reply Bot — CV. Asia Plastik

Bot balasan otomatis & katalog produk WhatsApp berbasis **Node.js (ESM) + Baileys v7** yang berjalan berdampingan dengan aplikasi WhatsApp di HP admin.

## Fitur Utama
- **Alur 2 Tahap Otomatis (Pesan Awal → Menu Interaktif):**
  1. **Tahap 1:** Saat pelanggan chat pertama kali di hari itu, bot menampilkan status *"sedang mengetik..."* (jeda natural 2–3,5 detik) lalu mengirim pesan sambutan singkat sesuai jadwal jam kerja / luar jam kerja.
  2. **Tahap 2:** Jika admin asli **belum membalas** setelah jeda `MENU_DELAY_SECONDS` (default `120` detik / 2 menit), bot otomatis mengirim **Menu Interaktif CV. Asia Plastik** (sapaan nama profil WA + 3 tombol klik `Informasi Produk`, `Lokasi & Jam Buka`, `Minta Penawaran (RFQ)`, lengkap dengan fallback angka). Jika admin membalas lebih cepat, timer menu langsung dibatalkan otomatis.
- **Katalog 15 Kategori (81 Produk + Foto):** saat pelanggan membuka `Informasi Produk` lalu mengetik angka `1`–`15`, bot langsung mengirim **seluruh foto produk** beserta spesifikasi & deskripsinya (`MAX_PHOTOS_PER_CATEGORY=0` secara default) diikuti tombol `Menu Utama`.
- **Info Resmi CV. Asia Plastik:** `Lokasi & Jam Buka` memuat 2 alamat resmi beserta 2 link Google Maps, jam operasional, telepon kantor, dan email resmi.
- **1x Sambutan per Hari & Auto-Pause Admin:** reset otomatis jam `00:00 WIB` (`Asia/Jakarta`). Begitu admin asli membalas manual dari HP/WA Web, bot otomatis diam total untuk nomor tersebut sampai besok.
- **Tahan Restart (Termasuk Timer Menu):** status harian dan jadwal jatuh tempo menu (`menuDueAt`) tersimpan di `data/daily-state.json`. Jika bot restart saat timer menu masih berjalan, sisa waktunya otomatis dipulihkan saat koneksi tersambung kembali.
- **Hanya Chat Pribadi:** otomatis mengabaikan Grup WA, Status/Broadcast, Channel, dan chat ke diri sendiri (kecuali perintah uji coba `!testbot`).

## Cara Menjalankan di Windows
1. Pastikan **Node.js `>= 20`** terpasang, lalu install dependensi:
   ```powershell
   npm install
   ```
2. Buat file `.env` (jika belum ada) sesuai daftar variabel konfigurasi di bawah (opsional — semua variabel memiliki nilai default di `src/config.js`).
3. Jalankan bot:
   ```powershell
   npm start
   ```
4. **Scan QR Code** yang muncul di terminal (atau buka file `qr.png` yang otomatis dibuat di folder proyek ini):
   - Di HP WhatsApp admin: ketuk titik tiga / Pengaturan → **Perangkat Tertaut** → **Tautkan Perangkat** → scan QR.
5. Selesai! Sesi login tersimpan di `auth_info/` sehingga berikutnya cukup jalankan `npm start` tanpa scan ulang.

## Cara Uji Coba
- **Tes Otomatis (Unit & Integrasi):**
  ```powershell
  npm test
  ```
- **Tes Mandiri Tanpa HP Kedua (`!testbot`):** buka chat **"Anda" (diri sendiri)** di HP yang tertaut lalu ketik **`!testbot`** — bot akan mengirim pesan sambutan awal lalu menampilkan menu interaktif 5 detik kemudian (kamu bisa lanjut ketuk tombol dan ketik `1`–`15`).
- **Tes Koneksi Saat Startup:** jalankan `node index.js --self-test` untuk mengirim satu pesan menu uji coba ke chat diri sendiri saat bot tersambung.

## Konfigurasi
### 1. Environment Variables (`.env`)
Edit `.env` lalu restart bot (`Ctrl + C` lalu `npm start`):
- `TIMEZONE`: zona waktu penjadwalan (default `Asia/Jakarta`).
- `WORK_DAYS`, `WORK_START`, `WORK_END`: jadwal jam operasional (default `Senin–Sabtu`, `08:00`–`16:30` WIB sesuai website resmi CV. Asia Plastik).
- `REPLY_DELAY_MIN_MS`, `REPLY_DELAY_MAX_MS`: jeda natural mengetik sebelum membalas (ms).
- `WORK_HOURS_MESSAGE` / `AFTER_HOURS_MESSAGE`: teks pesan awal saat jam kerja & di luar jam kerja (gunakan `\n` untuk baris baru).
- `IGNORE_NUMBERS`: opsional, pisahkan dengan koma (format `628xxx`) untuk nomor yang tidak ingin dibalas bot.
- `MENU_ENABLED`: `true` untuk mengaktifkan menu tombol interaktif, `false` untuk pesan teks saja.
- `MENU_DELAY_SECONDS`: jeda (detik) sebelum menu interaktif dikirim otomatis jika admin belum membalas (default `120`).
- `MAX_PHOTOS_PER_CATEGORY`: batas foto per kategori (default `0` = kirim semua foto; isi angka positif seperti `6` jika ingin membatasi).
- `FIREBASE_ENABLED`: `true` untuk mengaktifkan pencatatan seluruh chat masuk & balasan bot/admin ke Firebase Cloud Firestore (default `false`).
- `FIREBASE_SERVICE_ACCOUNT_PATH`: path file JSON kunci Firebase Admin SDK (default `./firebase-service-account.json`, sudah di-`.gitignore`).
- `FIREBASE_SERVICE_ACCOUNT_JSON`: alternatif opsional untuk mengisi langsung isi JSON Service Account lewat env var (berguna saat deploy di container/PaaS tanpa file fisik).
- `FIREBASE_CHAT_COLLECTION`: nama collection Firestore untuk menyimpan log chat (default `wa_chat_logs`).
- `FIREBASE_ADMIN_COLLECTION`: nama collection Firestore untuk menyimpan akun multi-admin Dashboard (default `admin_users`).
- `FIREBASE_THREADS_COLLECTION`: nama collection Firestore untuk menyimpan antrean Shared Live Inbox & kunci chat antar-admin (default `wa_chat_threads`).
- `API_ENABLED`: `true` untuk menjalankan REST API Admin Dashboard saat `npm start` (default `true`).
- `API_HOST`, `API_PORT`: alamat bind & port REST API Admin Dashboard (default `127.0.0.1`, port `3001`).
- `API_CORS_ORIGIN`: origin frontend yang diizinkan mengakses REST API (pisahkan dengan koma; default `http://localhost:5173`).
- `ADMIN_SESSION_SECRET`: secret penandatanganan token sesi login (min. 16 karakter; jika kosong otomatis dibuat & disimpan di `data/.session-secret`).
- `ADMIN_USERNAME`, `ADMIN_PASSWORD`: kredensial akun Super Admin awal yang otomatis dibuat jika belum ada akun admin (jika `ADMIN_PASSWORD` kosong, password acak aman otomatis dibuat dan dicetak sekali di log startup).

### 2. Penyimpanan Log Chat ke Firebase Firestore (Opsional)
1. Buka **Firebase Console** → **Project Settings** → **Service Accounts** → klik **Generate new private key** untuk mengunduh file JSON.
2. Simpan file JSON tersebut di folder proyek ini dengan nama `firebase-service-account.json` (aman, tidak akan ter-push ke GitHub).
3. Pastikan **Cloud Firestore** sudah dibuat di Firebase Console.
4. Ubah `FIREBASE_ENABLED=true` di `.env` lalu restart bot.
5. Setiap pesan masuk pelanggan, balasan bot (sambutan awal, menu otomatis, balasan menu, foto produk, konfirmasi RFQ), dan balasan manual admin akan otomatis tersimpan di collection `wa_chat_logs` dengan field: `contactKey`, `phoneNumber`, `displayName`, `direction` (`incoming`/`outgoing`), `senderRole` (`customer`/`bot`/`admin`), `messageType`, `eventType`, `text`, `waMessageId`, `dateKey`, `createdAt`, `createdAtIso`, dan `meta`.

### 3. Web Admin Dashboard (Aplikasi Terpisah di `dashboard/`)
Proyek ini menyediakan **Web Admin Dashboard (React + Vite)** terpisah yang terhubung ke REST API bot (`http://127.0.0.1:3001`) dengan 5 modul utama:
1. **Live Inbox & Kunci Chat Antar-Admin:** semua chat dari seluruh nomor WA masuk ke 1 antrean bersama. Selama terbuka, admin mana pun dapat membalas; begitu **Admin B** mengambil/membalas, chat otomatis **dikunci atomik di Firestore (`wa_chat_threads`)** sehingga **Admin A** tidak bisa ikut membalas (hanya baca), kecuali dilepas/ditransfer oleh Admin B atau diambil alih (**Takeover**) oleh **Super Admin**.
2. **Multi-Nomor & QR WA:** kelola 1 atau banyak nomor WhatsApp sekaligus (masing-masing scan QR sendiri langsung di web), ganti nomor tanpa hapus folder manual, atau tambah jalur WA baru (khusus Super Admin).
3. **Riwayat Chat & Form RFQ (Firestore):** cari/filter seluruh log chat (`wa_chat_logs`) + **Export CSV (Excel)**.
4. **Kontrol Bot & Kontak:** lihat kontak hari ini di semua jalur WA, reset/aktifkan bot lagi untuk nomor yang terkena `admin_paused`, dan ubah jadwal/jeda menu langsung dari web.
5. **Manajemen Akses Multi-Admin:** login dengan role `super_admin` & `admin`, tersimpan di Firestore collection `admin_users` (akun Super Admin awal dibuat otomatis dari `ADMIN_USERNAME` & `ADMIN_PASSWORD` di `.env`, atau password acak aman yang dicetak sekali di terminal bila `ADMIN_PASSWORD` belum diisi).

Cara menjalankan kedua server secara lokal:
```powershell
# Terminal 1 — Backend Bot + REST API (port 3001)
npm start

# Terminal 2 — Frontend Admin Dashboard (port 5173)
cd dashboard
npm install
npm run dev
```
Lalu buka **http://localhost:5173** di browser.

### 4. Menu & Katalog Produk
- **[menu.json](menu.json):** atur nama bisnis, sapaan, teks tombol (`Informasi Produk`, `Lokasi & Jam Buka`, `Minta Penawaran (RFQ)`), alamat, dan link Maps.
- **[catalog.json](catalog.json):** atur daftar 15 kategori, spesifikasi produk, dan URL foto produk.

## Cara Pindah ke VPS 24 Jam (Linux + PM2)
Gunakan [ecosystem.config.cjs](ecosystem.config.cjs) (`instances: 1` agar tidak terjadi konflik sesi WhatsApp `kode: 440`):
```bash
npm install
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
```
Untuk melihat QR code di VPS pertama kali, jalankan `pm2 logs wa-autoreply-bot`.

## Standar Kode, Skill, & Kontribusi
- Lihat [CODING_STANDARDS.md](CODING_STANDARDS.md) dan [CONTRIBUTING.md](CONTRIBUTING.md) sebelum mengubah kode atau mengirim perubahan ke repository.
- Blueprint pembuatan & pemeliharaan bot ini juga tersedia sebagai Antigravity Skill siap pakai di [.agents/skills/whatsapp-autoreply-bot/SKILL.md](.agents/skills/whatsapp-autoreply-bot/SKILL.md).
