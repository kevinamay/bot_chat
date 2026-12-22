# Panduan Kontribusi — `wa-autoreply-bot`

Terima kasih telah berkontribusi pada **CV. Asia Plastik WhatsApp Auto-Reply Bot** (`wa-autoreply-bot`). Ikuti panduan ini agar perubahan tetap rapi, aman, dan mudah di-review.

## 1. Persiapan Lingkungan Lokal
1. Pastikan **Node.js `>= 20`** terpasang (`node -v`).
2. Install dependensi:
   ```bash
   npm install
   ```
3. Buat file `.env` jika perlu menimpa nilai default dari `src/config.js` (lihat daftar variabel di [README.md](README.md)).
4. Jalankan suite tes untuk memastikan setup bersih:
   ```bash
   npm test
   ```

## 2. Alur Perubahan Kode
1. Baca [CODING_STANDARDS.md](CODING_STANDARDS.md) terlebih dahulu sebelum mengubah kode.
2. Buat perubahan yang fokus pada satu tujuan per commit (hindari mencampur refactor besar dengan fitur baru dalam satu commit).
3. Jika mengubah konfigurasi di `.env` atau `src/config.js`, perbarui juga dokumentasinya di [README.md](README.md).
4. Jika mengubah menu atau produk CV. Asia Plastik:
   - Edit [menu.json](menu.json) untuk sapaan, tombol, alamat, dan kontak CS.
   - Edit [catalog.json](catalog.json) untuk daftar 15 kategori, spesifikasi, dan URL foto produk.
   - Pastikan nama/urutan kategori di `menu.json` sinkron dengan `catalog.json`.

## 3. Pengujian Sebelum Commit & Push
- Jalankan seluruh tes otomatis:
  ```bash
  npm test
  ```
- Untuk uji coba langsung di WhatsApp tanpa nomor kedua, jalankan bot (`npm start`) lalu kirim perintah `!testbot` ke chat **"Anda" (diri sendiri)** di HP yang tertaut.
- Untuk memicu satu pesan tes saat koneksi terbuka:
  ```bash
  node index.js --self-test
  ```

## 4. Keamanan & Checklist Sebelum Push
Pastikan **semua** poin berikut terpenuhi sebelum menjalankan `git push`:
- [ ] `npm test` lulus 100% tanpa error atau warning tak terduga.
- [ ] `git status` bersih dari file sensitif: `auth_info/`, `.env`, `data/`, `qr.png`, `node_modules/`, dan `*.log` **tidak ikut ter-stage**.
- [ ] Tidak ada nomor WhatsApp pribadi atau data pelanggan asli di dalam kode maupun file `tests/`.
- [ ] Pesan commit jelas dan deskriptif (contoh: `Fix restart recovery for delayed interactive menu timer`).
- [ ] Perubahan sudah mengikuti [CODING_STANDARDS.md](CODING_STANDARDS.md).

## 5. Menjalankan di Produksi (VPS / PM2)
Untuk deployment 24 jam, gunakan [ecosystem.config.cjs](ecosystem.config.cjs) dengan `instances: 1` (jangan jalankan lebih dari satu instance untuk akun WhatsApp yang sama karena akan memicu konflik koneksi `kode: 440`):
```bash
pm2 start ecosystem.config.cjs
pm2 save
```
