/** Конфигурация приложения из переменных окружения и .env проекта. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ENV_FILE = resolve(ROOT_DIR, '.env');

/** Прочитать .env в process.env, не перетирая уже заданные переменные. */
function loadEnvFile(file) {
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(ENV_FILE);

export const config = {
  rootDir: ROOT_DIR,
  mediaDir: process.env.MEDIA_DIR || '/mnt/filesrv/torrent',
  dataDir: process.env.DATA_DIR || resolve(ROOT_DIR, 'server/data'),
  publicDir: resolve(ROOT_DIR, 'server/public'),
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '127.0.0.1',
  maxSegments: Math.max(1, Number(process.env.MAX_SEGMENTS) || 3),
  tmdbToken: process.env.API_TOKEN || '',
  tmdbApiKey: process.env.API_KEY || '',
};
