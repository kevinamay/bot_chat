import fs from 'node:fs';
import path from 'node:path';

/**
 * Membaca file JSON dengan nilai fallback aman bila file belum ada atau rusak.
 */
export function readJsonFile(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Menulis data JSON secara atomik (tulis ke file .tmp lalu rename) agar file tidak korup saat crash/restart.
 */
export function writeJsonAtomic(filePath, data) {
  if (!filePath) return;
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}
