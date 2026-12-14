# WhatsApp Auto-Reply Bot

Bot balasan otomatis WhatsApp berbasis **Node.js + Baileys** yang tetap bisa dipakai berbarengan dengan aplikasi WhatsApp di HP kamu.

## Fitur Utama
- **1x balasan per hari** per nomor pengirim (reset otomatis jam `00:00 WIB`).
- **Auto-pause saat admin membalas:** begitu kamu/admin membalas manual dari HP, bot otomatis diam untuk nomor itu sampai besok.
- **Tahan restart:** status harian tersimpan di `data/daily-state.json`, jadi kalau laptop/bot di-restart di hari yang sama, tidak akan mengirim balasan dobel.
- **2 pesan otomatis sesuai jadwal (`Asia/Jakarta` / WIB):**
  - Jam kerja (default: **Senin–Sabtu, 08:00–17:00 WIB**)
  - Di luar jam kerja & hari Minggu
- **Jeda natural 2–3.5 detik** dengan status *"sedang mengetik..."* sebelum mengirim pesan.
- **Hanya chat pribadi:** otomatis mengabaikan Grup WA, Status/Broadcast, Channel, dan chat ke diri sendiri.

## Cara Menjalankan di Windows
1. Buka terminal (PowerShell / CMD) di folder proyek ini.
2. Jalankan:
   ```powershell
   npm start
   ```
3. **Scan QR Code** yang muncul di terminal (atau buka file `qr.png` yang otomatis dibuat di folder proyek ini):
   - Buka WhatsApp di HP → ketuk titik tiga / Pengaturan → **Perangkat Tertaut** → **Tautkan Perangkat** → scan QR.
4. Selesai! Setelah terhubung, sesi login tersimpan di folder `auth_info/` sehingga berikutnya cukup jalankan `npm start` tanpa scan ulang.

## Cara Mengubah Pesan atau Jam Kerja
Edit file `.env` (pakai Notepad/VS Code), lalu restart bot (`Ctrl + C` lalu `npm start`).
- `WORK_HOURS_MESSAGE`: pesan saat jam kerja (gunakan `\n` untuk baris baru).
- `AFTER_HOURS_MESSAGE`: pesan di luar jam kerja & hari Minggu.
- `WORK_DAYS`, `WORK_START`, `WORK_END`: jadwal operasional.
- `IGNORE_NUMBERS`: opsional, pisahkan dengan koma (misal `6281234567890,6289876543210`) jika ada nomor yang tidak mau dibalas bot.

## Cara Pindah ke VPS 24 Jam (Linux + PM2)
```bash
npm install
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
```
Untuk melihat QR code di VPS pertama kali, jalankan `pm2 logs wa-autoreply-bot`.
