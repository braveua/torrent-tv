/** HTTP-сервер: API каталога + статика SPA + постеры. */
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { config } from './config.js';
import { readJson, scanAndEnrich, writeJsonAtomic } from './library.js';
import {
  SEGMENT_DURATION,
  buildPlaylist,
  dumpProbeCache,
  loadProbeCache,
  probeFile,
  streamSegment,
  streamSubtitleCues,
} from './player.js';
import { TmdbClient } from './tmdb.js';

const DATA_DIR = config.dataDir;
const POSTERS_DIR = join(DATA_DIR, 'posters');
const PUBLIC_DIR = config.publicDir;
const LIBRARY_FILE = join(DATA_DIR, 'library.json');
const CACHE_FILE = join(DATA_DIR, 'tmdb-cache.json');
const PROBE_FILE = join(DATA_DIR, 'probe-cache.json');
const PROGRESS_FILE = join(DATA_DIR, 'progress.json');
const SUBS_DIR = join(DATA_DIR, 'subs');
const OVERRIDES_FILE = resolve(config.rootDir, 'server/overrides.json');
const OPENAPI_FILE = resolve(config.rootDir, 'docs/openapi.yaml');
const INDEX_HTML = join(PUBLIC_DIR, 'index.html');
const MEDIA_ROOT = resolve(config.mediaDir);
const require = createRequire(import.meta.url);
const SWAGGER_UI_DIR = dirname(require.resolve('swagger-ui-dist/package.json'));

const SWAGGER_HTML = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>API — Медиатека</title>
    <link rel="icon" type="image/png" href="/favicon-32x32.png" />
    <link rel="stylesheet" href="/api/docs/assets/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="/api/docs/assets/swagger-ui-bundle.js"></script>
    <script src="/api/docs/assets/swagger-ui-standalone-preset.js"></script>
    <script>
      window.addEventListener('load', function () {
        window.ui = SwaggerUIBundle({
          url: '/api/openapi.yaml',
          dom_id: '#swagger-ui',
          presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
          layout: 'StandaloneLayout',
          deepLinking: true,
        });
      });
    </script>
  </body>
</html>
`;

const state = {
  library: null,
  scanning: false,
  scanPromise: null,
  progress: {},
};

const VIDEO_MIME = {
  '.mkv': 'video/x-matroska',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Найти файл (фильм или эпизод) в библиотеке по его id. */
function findPlayable(library, fileId) {
  if (!library) return null;
  for (const movie of library.movies) {
    const files = movie.files ?? [{
      id: movie.id,
      file: movie.file,
      size: movie.size,
      part: movie.part ?? null,
    }];
    const entry = files.find((f) => f.id === fileId);
    if (entry) {
      const parts = [
        movie.year ? String(movie.year) : null,
        movie.originalTitle && movie.originalTitle !== movie.title ? movie.originalTitle : null,
        entry.part ?? movie.part ?? null,
      ].filter(Boolean);
      return {
        kind: 'movie',
        kindLabel: 'Фильм',
        fileEntry: entry,
        title: movie.title,
        subtitle: parts.join(' · '),
        backUrl: `/movie/${movie.id}`,
        poster: movie.poster ?? null,
        backdrop: movie.backdrop ?? null,
      };
    }
  }
  for (const show of library.shows) {
    for (const [season, episodes] of Object.entries(show.seasons)) {
      const ep = episodes.find((e) => e.id === fileId);
      if (ep) {
        return {
          kind: 'episode',
          kindLabel: 'Сериал',
          fileEntry: ep,
          title: show.title,
          subtitle: `Сезон ${season} · Эпизод ${ep.episode} · ${ep.title ?? ''}`.trim(),
          backUrl: `/show/${show.key}`,
          poster: show.poster ?? null,
          backdrop: show.backdrop ?? null,
        };
      }
    }
  }
  return null;
}

function resolvePlayable(fileId) {
  const found = findPlayable(state.library, fileId);
  if (!found) return null;
  const absPath = resolve(MEDIA_ROOT, found.fileEntry.file);
  if (absPath !== MEDIA_ROOT && !absPath.startsWith(MEDIA_ROOT + sep)) return null;
  return { ...found, absPath };
}

let probeSaveTimer = null;
function scheduleProbeSave() {
  clearTimeout(probeSaveTimer);
  probeSaveTimer = setTimeout(() => {
    writeJsonAtomic(PROBE_FILE, dumpProbeCache()).catch(() => {});
  }, 500);
}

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

// ---------- Плеер: вспомогательные обработчики ----------

function subCachePath(fileId, key) {
  const hash = createHash('sha1').update(String(fileId)).digest('hex').slice(0, 20);
  const safeKey = String(key).replace(/[^a-zA-Z0-9_-]/g, '');
  return join(SUBS_DIR, `${hash}-${safeKey}.json`);
}

async function loadPlayableProbe(fileId, reply) {
  const playable = resolvePlayable(fileId);
  if (!playable) {
    reply.code(404).send({ error: 'Файл не найден' });
    return null;
  }
  let probe;
  try {
    probe = await probeFile(playable.fileEntry.file, playable.absPath);
  } catch (err) {
    reply.code(422).send({ error: `Не удалось прочитать видео: ${err.message}` });
    return null;
  }
  scheduleProbeSave();
  if (!probe.duration) {
    reply.code(422).send({ error: 'Не удалось определить длительность видео' });
    return null;
  }
  return { playable, probe };
}

/** index аудиодорожки по параметру URL; null — первая доступная; undefined — ошибка. */
function resolveAudioForProbe(probe, rawAudio) {
  if (rawAudio == null) return probe.audios?.[0]?.index ?? null;
  const n = Number.parseInt(String(rawAudio), 10);
  if (!Number.isInteger(n)) return undefined;
  if (!(probe.audios ?? []).some((a) => a.index === n)) return undefined;
  return n;
}

async function handleHlsPlaylist(req, reply, rawAudio) {
  const ctx = await loadPlayableProbe(req.params.fileId, reply);
  if (!ctx) return reply;
  const audioIndex = resolveAudioForProbe(ctx.probe, rawAudio);
  if (audioIndex === undefined) {
    return reply.code(404).send({ error: 'Аудиодорожка не найдена' });
  }
  return reply
    .header('Content-Type', 'application/vnd.apple.mpegurl')
    .header('Cache-Control', 'no-cache')
    .send(buildPlaylist(ctx.probe.duration));
}

async function handleHlsSegment(req, reply, rawAudio) {
  const n = Number.parseInt(String(req.params.segment).replace(/\.ts$/, ''), 10);
  if (!Number.isInteger(n) || n < 0) {
    return reply.code(404).send({ error: 'Неверный сегмент' });
  }
  const ctx = await loadPlayableProbe(req.params.fileId, reply);
  if (!ctx) return reply;
  const audioIndex = resolveAudioForProbe(ctx.probe, rawAudio);
  if (audioIndex === undefined) {
    return reply.code(404).send({ error: 'Аудиодорожка не найдена' });
  }
  const { playable, probe } = ctx;
  const start = n * SEGMENT_DURATION;
  if (start >= probe.duration) {
    return reply.code(404).send({ error: 'Сегмент за пределами видео' });
  }
  const segDuration = Math.min(SEGMENT_DURATION, probe.duration - start);

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'Content-Type': 'video/mp2t',
    'Cache-Control': 'no-store',
  });
  await streamSegment({
    absPath: playable.absPath,
    start,
    duration: segDuration,
    audioIndex,
    res,
  });
  return reply;
}

async function main() {
  await mkdir(POSTERS_DIR, { recursive: true });
  await mkdir(PUBLIC_DIR, { recursive: true });
  await mkdir(SUBS_DIR, { recursive: true });

  if (!state.library) {
    state.library = await readJson(LIBRARY_FILE, null);
  }
  loadProbeCache(await readJson(PROBE_FILE, {}));
  state.progress = await readJson(PROGRESS_FILE, {});

  const app = Fastify({ logger: false });

  await app.register(fastifyStatic, {
    root: PUBLIC_DIR,
    index: ['index.html'],
  });

  await app.register(fastifyStatic, {
    root: POSTERS_DIR,
    prefix: '/posters/',
    decorateReply: false,
    maxAge: '7d',
  });

  await app.register(fastifyStatic, {
    root: SWAGGER_UI_DIR,
    prefix: '/api/docs/assets/',
    decorateReply: false,
    maxAge: '1d',
  });

  // ---------- Документация API ----------

  const sendSwagger = async (req, reply) => (
    reply.type('text/html; charset=utf-8').send(SWAGGER_HTML)
  );
  app.get('/api/docs', sendSwagger);
  app.get('/api/docs/', sendSwagger);

  app.get('/api/openapi.yaml', async (req, reply) => {
    try {
      const text = await readFile(OPENAPI_FILE, 'utf8');
      return reply.type('application/yaml; charset=utf-8').send(text);
    } catch {
      return reply.code(404).send({ error: 'Спецификация OpenAPI не найдена' });
    }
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

  // ---------- Плеер ----------

  app.get('/api/play/:fileId', async (req, reply) => {
    const playable = resolvePlayable(req.params.fileId);
    if (!playable) return reply.code(404).send({ error: 'Файл не найден' });
    let probe;
    try {
      probe = await probeFile(playable.fileEntry.file, playable.absPath);
    } catch (err) {
      return reply.code(422).send({ error: `Не удалось прочитать видео: ${err.message}` });
    }
    scheduleProbeSave();
    if (!probe.duration) {
      return reply.code(422).send({ error: 'Не удалось определить длительность видео' });
    }
    const id = encodeURIComponent(req.params.fileId);
    return {
      id: req.params.fileId,
      kind: playable.kind,
      kindLabel: playable.kindLabel,
      title: playable.title,
      subtitle: playable.subtitle,
      backUrl: playable.backUrl,
      poster: playable.poster,
      backdrop: playable.backdrop,
      file: playable.fileEntry.file,
      size: playable.fileEntry.size,
      duration: probe.duration,
      video: probe.video,
      audioTracks: probe.audios,
      audios: probe.audios,
      subtitles: probe.subtitles,
      hlsUrl: `/api/hls/${id}/index.m3u8`,
      streamUrl: `/api/stream/${id}`,
    };
  });

  app.get('/api/hls/:fileId/index.m3u8', async (req, reply) => (
    handleHlsPlaylist(req, reply, null)
  ));
  app.get('/api/hls/:fileId/a/:audio/index.m3u8', async (req, reply) => (
    handleHlsPlaylist(req, reply, req.params.audio)
  ));
  app.get('/api/hls/:fileId/seg/:segment', async (req, reply) => (
    handleHlsSegment(req, reply, null)
  ));
  app.get('/api/hls/:fileId/a/:audio/seg/:segment', async (req, reply) => (
    handleHlsSegment(req, reply, req.params.audio)
  ));

  app.get('/api/subs/:fileId/:key', async (req, reply) => {
    const ctx = await loadPlayableProbe(req.params.fileId, reply);
    if (!ctx) return reply;
    const { playable, probe } = ctx;
    const sub = probe.subtitles.find((s) => s.key === req.params.key);
    if (!sub) return reply.code(404).send({ error: 'Дорожка субтитров не найдена' });

    const fromRaw = Number(req.query?.from);
    const from = Number.isFinite(fromRaw) && fromRaw > 0
      ? Math.round(fromRaw * 100) / 100
      : 0;
    const cachePath = subCachePath(req.params.fileId, sub.key);
    const cached = await readJson(cachePath, null);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    });

    if (
      cached
      && Array.isArray(cached.cues)
      && typeof cached.minFrom === 'number'
      && cached.minFrom <= from + 0.001
    ) {
      for (const cue of cached.cues) {
        if (cue.end > from) res.write(`${JSON.stringify(cue)}\n`);
      }
      res.write('{"done":true}\n');
      res.end();
      return reply;
    }

    const collected = [];
    let finished = false;
    const handle = streamSubtitleCues({
      absPath: playable.absPath,
      sub,
      mediaRoot: MEDIA_ROOT,
      from,
      fileSize: playable.fileEntry.size,
      onCue: (cue) => {
        if (res.writableEnded) return;
        collected.push(cue);
        res.write(`${JSON.stringify(cue)}\n`);
      },
    });
    res.on('close', () => {
      if (!finished) handle.kill();
    });

    try {
      await handle.promise;
      finished = true;
      if (!res.writableEnded) {
        res.write('{"done":true}\n');
        res.end();
      }
      const seen = new Set();
      const cues = [];
      for (const cue of collected) {
        const k = `${cue.start}|${cue.end}|${cue.text}`;
        if (seen.has(k)) continue;
        seen.add(k);
        cues.push(cue);
      }
      cues.sort((a, b) => a.start - b.start || a.end - b.end);
      await writeJsonAtomic(cachePath, { minFrom: from, cues }).catch(() => {});
    } catch (err) {
      finished = true;
      if (!res.writableEnded) {
        if (err?.message !== 'cancelled') {
          res.write(`${JSON.stringify({ error: 'Не удалось загрузить субтитры' })}\n`);
        }
        res.end();
      }
    }
    return reply;
  });

  // Прямая отдача файла с поддержкой Range (для совместимых браузеров/скачивания).
  app.get('/api/stream/:fileId', async (req, reply) => {
    const playable = resolvePlayable(req.params.fileId);
    if (!playable) return reply.code(404).send({ error: 'Файл не найден' });

    let st;
    try {
      st = await stat(playable.absPath);
    } catch {
      return reply.code(404).send({ error: 'Файл отсутствует на диске' });
    }
    const size = st.size;
    const mime = VIDEO_MIME[extname(playable.absPath).toLowerCase()] ?? 'application/octet-stream';
    const rangeHeader = req.headers.range;

    let start = 0;
    let end = size - 1;
    let status = 200;

    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
      if (!m || (m[1] === '' && m[2] === '')) {
        return reply
          .code(416)
          .header('Content-Range', `bytes */${size}`)
          .send({ error: 'Некорректный Range' });
      }
      if (m[1] === '') {
        const suffix = Number(m[2]);
        start = Math.max(0, size - suffix);
      } else {
        start = Number(m[1]);
        if (m[2] !== '') end = Math.min(Number(m[2]), size - 1);
      }
      if (!Number.isFinite(start) || start > end || start >= size) {
        return reply
          .code(416)
          .header('Content-Range', `bytes */${size}`)
          .send({ error: 'Range вне файла' });
      }
      status = 206;
    }

    const length = end - start + 1;
    reply.hijack();
    const res = reply.raw;
    const headers = {
      'Content-Type': mime,
      'Content-Length': length,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': 'inline',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') {
      res.end();
      return reply;
    }
    const stream = createReadStream(playable.absPath, { start, end });
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return reply;
  });

  // ---------- Прогресс просмотра ----------

  app.get('/api/progress/:fileId', async (req) => {
    const item = state.progress[req.params.fileId];
    return item ?? { position: 0, duration: 0, updatedAt: null };
  });

  app.post('/api/progress/:fileId', async (req, reply) => {
    const body = req.body ?? {};
    const position = Number(body.position);
    const duration = Number(body.duration);
    if (!Number.isFinite(position) || position < 0) {
      return reply.code(400).send({ error: 'Некорректная позиция' });
    }
    state.progress[req.params.fileId] = {
      position: Math.round(position),
      duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
      updatedAt: new Date().toISOString(),
    };
    await writeJsonAtomic(PROGRESS_FILE, state.progress);
    return { ok: true };
  });

  app.setNotFoundHandler(async (req, reply) => {
    const url = req.url.split('?')[0];
    if (
      req.method === 'GET'
      && !url.startsWith('/api/')
      && !url.startsWith('/posters/')
      && !url.startsWith('/assets/')
    ) {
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
