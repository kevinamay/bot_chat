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
console.log(`Aturan         : 1x per hari (reset 00:00) + Auto-pause saat admin balas`);
console.log('======================================================\n');

const sendSelfTestOnConnect = process.argv.includes('--self-test');

startBot(config, { sendSelfTestOnConnect }).catch((err) => {
  console.error('Gagal menjalankan bot:', err);
  process.exit(1);
});
