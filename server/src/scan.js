/** CLI-проверка сканера: npm run scan */
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from './config.js';
import { scanMedia } from './scanner.js';

const overridesPath = resolve(config.rootDir, 'server/overrides.json');
const overrides = existsSync(overridesPath)
  ? JSON.parse(await readFile(overridesPath, 'utf8'))
  : {};

const lib = await scanMedia(config.mediaDir, { overrides });

const episodeCount = lib.shows.reduce(
  (n, s) => n + Object.values(s.seasons).reduce((m, eps) => m + eps.length, 0),
  0,
);

console.log(`Фильмов: ${lib.movies.length}`);
console.log(`Сериалов: ${lib.shows.length}, эпизодов: ${episodeCount}`);
console.log(`Проблем: ${lib.issues.length}`);
if (lib.issues.length) {
  for (const issue of lib.issues) console.log(`  ! ${issue.file}: ${issue.reason}`);
}

console.log('\nСериалы:');
for (const show of lib.shows) {
  const seasons = Object.entries(show.seasons)
    .map(([s, eps]) => `S${s}:${eps.length}`)
    .join(' ');
  const flag = show.needsAttention ? ' [внимание]' : '';
  console.log(`  ${show.title}${show.year ? ` (${show.year})` : ''} — ${seasons}${flag}`);
}

console.log('\nФильмы:');
for (const movie of lib.movies) {
  console.log(`  ${movie.title}${movie.year ? ` (${movie.year})` : ''}${movie.part ? ` [${movie.part}]` : ''}`);
}
