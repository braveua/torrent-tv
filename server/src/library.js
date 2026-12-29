/**
 * Библиотека: скан + обогащение метаданными TMDB + кэш постеров.
 */
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { scanMedia } from './scanner.js';
import { imageUrl } from './tmdb.js';

/** Ограничить параллельность асинхронных задач. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export function normKey(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

export function metaKey(type, title, year) {
  return `${type}:${normKey(title)}${year ? `:${year}` : ''}`;
}

function imageExt(remotePath) {
  const m = String(remotePath).match(/\.(png|webp)$/i);
  return m ? m[0].toLowerCase() : '.jpg';
}

async function downloadImage(remotePath, size, fileName, postersDir, log) {
  if (!remotePath) return null;
  const dest = join(postersDir, fileName);
  try {
    const st = await fs.stat(dest);
    if (st.size > 0) return `/posters/${fileName}`;
  } catch {
    // файла ещё нет
  }
  try {
    const res = await fetch(imageUrl(remotePath, size), {
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return null;
    await fs.writeFile(dest, buf);
    return `/posters/${fileName}`;
  } catch (err) {
    log?.(`Не удалось скачать изображение ${remotePath}: ${err.message}`);
    return null;
  }
}

async function fetchMovieMeta(tmdb, title, year, postersDir, log) {
  const found = await tmdb.search('movie', title, year);
  if (!found) {
    log?.(`TMDB: фильм не найден — "${title}" (${year ?? '—'})`);
    return { type: 'movie', notFound: true, query: title, year };
  }
  const d = await tmdb.details('movie', found.id);
  const poster = await downloadImage(
    d.poster_path,
    'w342',
    `movie-${d.id}-poster${imageExt(d.poster_path ?? '.jpg')}`,
    postersDir,
    log,
  );
  const backdrop = await downloadImage(
    d.backdrop_path,
    'w1280',
    `movie-${d.id}-backdrop${imageExt(d.backdrop_path ?? '.jpg')}`,
    postersDir,
    log,
  );
  return {
    type: 'movie',
    tmdbId: d.id,
    title: d.title || found.title || title,
    originalTitle: d.original_title || null,
    year: d.release_date ? Number(d.release_date.slice(0, 4)) : (year ?? null),
    overview: d.overview || '',
    rating: d.vote_average ? Number(d.vote_average.toFixed(1)) : null,
    genres: (d.genres ?? []).map((g) => g.name),
    runtime: d.runtime ?? null,
    poster,
    backdrop,
  };
}

async function fetchShowBase(tmdb, title, year, postersDir, log) {
  const found = await tmdb.search('tv', title, year);
  if (!found) {
    log?.(`TMDB: сериал не найден — "${title}" (${year ?? '—'})`);
    return { type: 'tv', notFound: true, query: title, year };
  }
  const d = await tmdb.details('tv', found.id);
  const poster = await downloadImage(
    d.poster_path,
    'w342',
    `tv-${d.id}-poster${imageExt(d.poster_path ?? '.jpg')}`,
    postersDir,
    log,
  );
  const backdrop = await downloadImage(
    d.backdrop_path,
    'w1280',
    `tv-${d.id}-backdrop${imageExt(d.backdrop_path ?? '.jpg')}`,
    postersDir,
    log,
  );
  return {
    type: 'tv',
    tmdbId: d.id,
    title: d.name || found.name || title,
    originalTitle: d.original_name || null,
    year: d.first_air_date ? Number(d.first_air_date.slice(0, 4)) : (year ?? null),
    overview: d.overview || '',
    rating: d.vote_average ? Number(d.vote_average.toFixed(1)) : null,
    genres: (d.genres ?? []).map((g) => g.name),
    seasonsCount: d.number_of_seasons ?? null,
    poster,
    backdrop,
    seasons: {},
  };
}

async function ensureSeasons(tmdb, rec, localSeasons, postersDir, log) {
  rec.seasons ??= {};
  for (const seasonNumber of Object.keys(localSeasons)) {
    if (rec.seasons[seasonNumber] !== undefined) continue;
    try {
      const sd = await tmdb.season(rec.tmdbId, Number(seasonNumber));
      const episodes = {};
      await mapLimit(sd.episodes ?? [], 5, async (ep) => {
        let still = null;
        if (ep.still_path) {
          const n = String(seasonNumber).padStart(2, '0');
          const e = String(ep.episode_number).padStart(2, '0');
          still = await downloadImage(
            ep.still_path,
            'w300',
            `tv-${rec.tmdbId}-s${n}e${e}${imageExt(ep.still_path)}`,
            postersDir,
            log,
          );
        }
        episodes[ep.episode_number] = {
          name: ep.name || null,
          overview: ep.overview || '',
          still,
        };
      });
      rec.seasons[seasonNumber] = episodes;
    } catch (err) {
      log?.(`TMDB: сезон ${seasonNumber} «${rec.title}» — ${err.message}`);
      rec.seasons[seasonNumber] = {};
    }
  }
}

function applyMovieMeta(movie, meta) {
  if (!meta || meta.notFound) return { ...movie, metaMissing: true };
  return {
    ...movie,
    localTitle: movie.title,
    title: meta.title || movie.title,
    originalTitle: meta.originalTitle,
    year: meta.year ?? movie.year,
    poster: meta.poster,
    backdrop: meta.backdrop,
    overview: meta.overview,
    rating: meta.rating,
    genres: meta.genres,
    runtime: meta.runtime,
    tmdbId: meta.tmdbId,
    metaMissing: false,
  };
}

function applyShowMeta(show, rec) {
  const seasons = {};
  for (const [seasonNumber, eps] of Object.entries(show.seasons)) {
    seasons[seasonNumber] = eps.map((ep) => {
      const m = rec?.seasons?.[seasonNumber]?.[ep.episode];
      return {
        ...ep,
        title: m?.name || ep.titleLocal || `Серия ${ep.episode}`,
        overview: m?.overview || '',
        still: m?.still || null,
      };
    });
  }
  if (!rec || rec.notFound) {
    return { ...show, seasons, metaMissing: true };
  }
  return {
    ...show,
    localTitle: show.title,
    title: rec.title || show.title,
    originalTitle: rec.originalTitle,
    year: rec.year ?? show.year,
    poster: rec.poster,
    backdrop: rec.backdrop,
    overview: rec.overview,
    rating: rec.rating,
    genres: rec.genres,
    tmdbId: rec.tmdbId,
    seasonsCount: rec.seasonsCount,
    seasons,
    metaMissing: false,
  };
}

/**
 * Полный цикл скана и обогащения.
 * @returns {Promise<object>} библиотека для library.json
 */
export async function scanAndEnrich({ mediaDir, overrides, cache, postersDir, tmdb, log = console.log }) {
  const raw = await scanMedia(mediaDir, { overrides });
  await fs.mkdir(postersDir, { recursive: true });

  const movies = await mapLimit(raw.movies, 4, async (movie) => {
    const key = metaKey('movie', movie.title, movie.year);
    let meta = cache[key];
    if (!meta) {
      try {
        meta = await fetchMovieMeta(tmdb, movie.title, movie.year, postersDir, log);
        cache[key] = meta;
      } catch (err) {
        log(`TMDB: ошибка фильма "${movie.title}": ${err.message}`);
        meta = null;
      }
    }
    return applyMovieMeta(movie, meta);
  });

  const shows = await mapLimit(raw.shows, 4, async (show) => {
    const key = metaKey('tv', show.title, show.year);
    let rec = cache[key];
    try {
      if (!rec) {
        rec = await fetchShowBase(tmdb, show.title, show.year, postersDir, log);
        cache[key] = rec;
      }
      if (rec && !rec.notFound) {
        await ensureSeasons(tmdb, rec, show.seasons, postersDir, log);
      }
    } catch (err) {
      log(`TMDB: ошибка сериала "${show.title}": ${err.message}`);
      rec = cache[key] ?? null;
    }
    return applyShowMeta(show, rec);
  });

  // Одинаковые фильмы в разных релизах объединяем в одну карточку (файлы
  // сохраняем списком). Многочастные фильмы (part) не объединяем.
  const mergedByKey = new Map();
  const dedupedMovies = [];
  for (const movie of movies) {
    const files = movie.files ?? [{
      id: movie.id,
      file: movie.file,
      size: movie.size,
      part: movie.part ?? null,
    }];
    const mergeKey = !movie.part
      ? (movie.tmdbId
        ? `tmdb:${movie.tmdbId}`
        : `local:${normKey(movie.localTitle ?? movie.title)}:${movie.year ?? ''}`)
      : null;
    if (mergeKey && mergedByKey.has(mergeKey)) {
      mergedByKey.get(mergeKey).files.push(...files);
      continue;
    }
    const entry = { ...movie, files };
    if (mergeKey) mergedByKey.set(mergeKey, entry);
    dedupedMovies.push(entry);
  }

  dedupedMovies.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  shows.sort((a, b) => a.title.localeCompare(b.title, 'ru'));

  const episodeCount = shows.reduce(
    (n, s) => n + Object.values(s.seasons).reduce((m, eps) => m + eps.length, 0),
    0,
  );

  return {
    scannedAt: raw.scannedAt,
    enrichedAt: new Date().toISOString(),
    root: raw.root,
    counts: {
      movies: dedupedMovies.length,
      shows: shows.length,
      episodes: episodeCount,
      metaMissing: [
        ...dedupedMovies.filter((m) => m.metaMissing).map((m) => `movie: ${m.localTitle ?? m.title}`),
        ...shows.filter((s) => s.metaMissing).map((s) => `tv: ${s.localTitle ?? s.title}`),
      ].length,
    },
    movies: dedupedMovies,
    shows,
    issues: raw.issues,
  };
}

/** Атомарно записать JSON. */
export async function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}

export async function readJson(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}
