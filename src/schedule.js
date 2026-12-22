const WEEKDAY_MAP = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const WEEK_ORDER_MON_FIRST = [1, 2, 3, 4, 5, 6, 0];

function timezoneShortLabel(timeZone) {
  if (timeZone === 'Asia/Jakarta') return 'WIB';
  if (timeZone === 'Asia/Makassar') return 'WITA';
  if (timeZone === 'Asia/Jayapura') return 'WIT';
  return timeZone || 'WIB';
}

function formatDaySetId(daySet) {
  const ordered = WEEK_ORDER_MON_FIRST.filter((d) => daySet.has(d));
  if (ordered.length === 0) return '-';
  if (ordered.length === 7) return 'Setiap Hari';

  // Cek apakah hari-hari yang dipilih berurutan dalam urutan Senin..Minggu
  const firstIdx = WEEK_ORDER_MON_FIRST.indexOf(ordered[0]);
  const isContiguous = ordered.every(
    (d, i) => WEEK_ORDER_MON_FIRST[firstIdx + i] === d
  );
  if (isContiguous && ordered.length >= 2) {
    return `${DAY_NAMES_ID[ordered[0]]}–${DAY_NAMES_ID[ordered[ordered.length - 1]]}`;
  }
  return ordered.map((d) => DAY_NAMES_ID[d]).join(', ');
}

/**
 * Memformat jadwal operasional bot dari config menjadi teks Bahasa Indonesia yang konsisten
 * (mis. "Senin–Sabtu, 08.00–16.30 WIB") agar menu.json otomatis sinkron saat jadwal diubah dari Dashboard.
 */
export function formatWorkSchedule(config) {
  const workDaysSet = config?.workDays instanceof Set ? config.workDays : new Set([1, 2, 3, 4, 5, 6]);
  const workDaysLabel = formatDaySetId(workDaysSet);
  const workDaysSpaced = workDaysLabel.replace('–', ' – ');
  const startDot = String(config?.workStart || '08:00').replace(':', '.');
  const endDot = String(config?.workEnd || '16:30').replace(':', '.');
  const tz = timezoneShortLabel(config?.timezone);
  const workHoursLabel = `${startDot}–${endDot} ${tz}`;
  const workHoursSpaced = `${startDot} – ${endDot} ${tz}`;

  const closedDays = WEEK_ORDER_MON_FIRST.filter((d) => !workDaysSet.has(d));
  const closedDaysLine =
    closedDays.length > 0
      ? `${closedDays.map((d) => DAY_NAMES_ID[d]).join(', ')} / Tanggal Merah: Tutup`
      : 'Tanggal Merah: Tutup';

  return {
    workDaysLabel,
    workDaysSpaced,
    workHoursLabel,
    workHoursSpaced,
    fullSchedule: `${workDaysLabel}, ${workHoursLabel}`,
    closedDaysLine,
  };
}

/**
 * Mengambil komponen tanggal & waktu sesuai timezone (misal Asia/Jakarta)
 * agar selalu konsisten baik di laptop Windows maupun VPS UTC.
 */
export function getZonedParts(date = new Date(), timeZone = 'Asia/Jakarta') {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }

  const hour = Number.parseInt(parts.hour, 10) % 24;
  const minute = Number.parseInt(parts.minute, 10);
  const second = Number.parseInt(parts.second, 10);
  const dayOfWeek = WEEKDAY_MAP[parts.weekday];

  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    dayOfWeek,
    hour,
    minute,
    second,
    totalMinutes: hour * 60 + minute,
    formattedTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`,
  };
}

/**
 * Mengecek apakah waktu saat ini termasuk jam kerja.
 */
export function isWithinWorkHours(config, date = new Date()) {
  const parts = getZonedParts(date, config.timezone);
  if (!config.workDays.has(parts.dayOfWeek)) {
    return false;
  }
  return (
    parts.totalMinutes >= config.workStartMinutes &&
    parts.totalMinutes < config.workEndMinutes
  );
}

/**
 * Memilih pesan otomatis berdasarkan jadwal jam kerja vs di luar jam kerja.
 */
export function getReplyForNow(config, date = new Date()) {
  const inWorkHours = isWithinWorkHours(config, date);
  return {
    inWorkHours,
    mode: inWorkHours ? 'JAM_KERJA' : 'LUAR_JAM_KERJA',
    text: inWorkHours ? config.workHoursMessage : config.afterHoursMessage,
  };
}
