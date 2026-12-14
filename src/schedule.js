const WEEKDAY_MAP = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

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
