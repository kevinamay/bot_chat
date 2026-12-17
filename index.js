import { loadConfig } from './src/config.js';
import { getReplyForNow, getZonedParts } from './src/schedule.js';
import { startBot } from './src/bot.js';

const config = loadConfig();
const now = new Date();
const zoned = getZonedParts(now, config.timezone);
const currentMode = getReplyForNow(config, now);

console.log('======================================================');
console.log('  WHATSAPP AUTO-REPLY BOT');
console.log('======================================================');
console.log(`Waktu sekarang : ${zoned.dateKey} ${zoned.formattedTime} (${config.timezone})`);
console.log(`Jam kerja      : Senin-Sabtu, ${config.workStart} - ${config.workEnd}`);
console.log(`Status saat ini: ${currentMode.mode}`);
console.log(
  `Aturan         : Pesan awal dulu -> Menu interaktif otomatis setelah ${config.menuDelaySeconds} detik jika admin belum balas`
);
console.log('======================================================\n');

const sendSelfTestOnConnect = process.argv.includes('--self-test');

startBot(config, { sendSelfTestOnConnect }).catch((err) => {
  console.error('Gagal menjalankan bot:', err);
  process.exit(1);
});
