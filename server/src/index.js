/** HTTP-сервер: API каталога + статика SPA + постеры. */
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from './config.js';
import { readJson, scanAndEnrich, writeJsonAtomic } from './library.js';
import { TmdbClient } from './tmdb.js';

const DATA_DIR = config.dataDir;
const POSTERS_DIR = join(DATA_DIR, 'posters');
const PUBLIC_DIR = config.publicDir;
const LIBRARY_FILE = join(DATA_DIR, 'library.json');
const CACHE_FILE = join(DATA_DIR, 'tmdb-cache.json');
const OVERRIDES_FILE = resolve(config.rootDir, 'server/overrides.json');
const INDEX_HTML = join(PUBLIC_DIR, 'index.html');

const state = {
  library: null,
  scanning: false,
  scanPromise: null,
};

function movieCard(m) {
  return {
    id: m.id,
    kind: 'movie',
    title: m.title,
    localTitle: m.localTitle ?? m.title,
    originalTitle: m.originalTitle ?? null,
    year: m.year ?? null,
    poster: m.poster ?? null,
    rating: m.rating ?? null,
    genres: m.genres ?? [],
    part: m.part ?? null,
    metaMissing: Boolean(m.metaMissing),
    size: m.size,
    filesCount: m.files?.length ?? 1,
  };
}

function showCard(s) {
  const seasonNumbers = Object.keys(s.seasons).map(Number).sort((a, b) => a - b);
  const episodeCount = Object.values(s.seasons).reduce((n, eps) => n + eps.length, 0);
  return {
    key: s.key,
    kind: 'show',
    title: s.title,
    localTitle: s.localTitle ?? s.title,
    originalTitle: s.originalTitle ?? null,
    year: s.year ?? null,
    poster: s.poster ?? null,
    rating: s.rating ?? null,
    genres: s.genres ?? [],
    seasons: seasonNumbers,
    episodeCount,
    needsAttention: Boolean(s.needsAttention),
    metaMissing: Boolean(s.metaMissing),
  };
}

async function runScan() {
  if (state.scanPromise) return state.scanPromise;
  state.scanning = true;
  const promise = (async () => {
    await mkdir(POSTERS_DIR, { recursive: true });
    const overrides = await readJson(OVERRIDES_FILE, { paths: {} });
    const cache = await readJson(CACHE_FILE, {});
    const tmdb = new TmdbClient({
      token: config.tmdbToken,
      apiKey: config.tmdbApiKey,
    });
    const library = await scanAndEnrich({
      mediaDir: config.mediaDir,
      overrides,
      cache,
      postersDir: POSTERS_DIR,
      tmdb,
      log: (msg) => console.log(`[scan] ${msg}`),
    });
    await writeJsonAtomic(CACHE_FILE, cache);
    await writeJsonAtomic(LIBRARY_FILE, library);
    state.library = library;
    return {
      ok: true,
      scannedAt: library.scannedAt,
      counts: library.counts,
      issues: library.issues,
    };
  })();
  state.scanPromise = promise;
  try {
    return await promise;
  } finally {
    state.scanning = false;
    state.scanPromise = null;
  }
}

async function main() {
  await mkdir(POSTERS_DIR, { recursive: true });
  await mkdir(PUBLIC_DIR, { recursive: true });

  if (!state.library) {
    state.library = await readJson(LIBRARY_FILE, null);
  }

  const app = Fastify({ logger: false });

  await app.register(fastifyStatic, {
    root: PUBLIC_DIR,
    index: ['index.html'],
    wildcard: false,
  });

  await app.register(fastifyStatic, {
    root: POSTERS_DIR,
    prefix: '/posters/',
    decorateReply: false,
    maxAge: '7d',
  });

  app.get('/api/status', async () => ({
    scanning: state.scanning,
    scannedAt: state.library?.scannedAt ?? null,
    enrichedAt: state.library?.enrichedAt ?? null,
    counts: state.library?.counts ?? null,
  }));

  app.get('/api/library', async (req, reply) => {
    if (!state.library) {
      return reply.code(503).send({ scanning: state.scanning, error: 'Библиотека ещё не просканирована' });
    }
    const lib = state.library;
    return {
      scannedAt: lib.scannedAt,
      enrichedAt: lib.enrichedAt,
      counts: lib.counts,
      issues: lib.issues,
      movies: lib.movies.map(movieCard),
      shows: lib.shows.map(showCard),
    };
  });

  app.get('/api/movies/:id', async (req, reply) => {
    const movie = state.library?.movies.find((m) => m.id === req.params.id);
    if (!movie) return reply.code(404).send({ error: 'Фильм не найден' });
    return {
      ...movieCard(movie),
      file: movie.file,
      files: movie.files,
      backdrop: movie.backdrop,
      overview: movie.overview,
      runtime: movie.runtime,
    };
  });

  app.get('/api/shows/:key', async (req, reply) => {
    const show = state.library?.shows.find((s) => s.key === req.params.key);
    if (!show) return reply.code(404).send({ error: 'Сериал не найден' });
    return {
      ...showCard(show),
      backdrop: show.backdrop,
      overview: show.overview,
      seasonsData: show.seasons,
    };
  });

  app.post('/api/scan', async (req, reply) => {
    try {
      return await runScan();
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: err.message });
    }
  });

  app.setNotFoundHandler(async (req, reply) => {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && !url.startsWith('/api/') && !url.startsWith('/posters/')) {
      if (existsSync(INDEX_HTML)) return reply.type('text/html').send(await readFile(INDEX_HTML));
    }
    return reply.code(404).send({ error: 'Не найдено' });
  });

  await app.listen({ port: config.port, host: config.host });
  console.log(`torrent-tv: http://localhost:${config.port}`);
  console.log(`Медиатека: ${config.mediaDir}`);

  if (!state.library) {
    console.log('Библиотека ещё не собрана — запускаю первый скан…');
    runScan().catch((err) => console.error(`Скан не удался: ${err.message}`));
  } else {
    // Фоновая проверка новых файлов и недостающих метаданных.
    runScan().catch((err) => console.error(`Фоновый скан не удался: ${err.message}`));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
