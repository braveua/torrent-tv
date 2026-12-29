/**
 * Сканирование медиатеки: обход папок, классификация фильмов и сериалов.
 * Без сетевых запросов — только файловая система и парсинг имён.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, extname, join, relative, sep } from 'node:path';
import {
  VIDEO_EXTS,
  cleanTitle,
  extractYear,
  isMoviePart,
  moviePartLabel,
  parseEpisodeMarker,
  parseLeadingEpisode,
  seasonFromPathParts,
  slugify,
  stripExt,
} from './parser.js';

function hashId(prefix, text) {
  return `${prefix}-${createHash('sha1').update(text).digest('hex').slice(0, 12)}`;
}

function showKey(title) {
  const norm = String(title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return createHash('sha1').update(`show:${norm}`).digest('hex').slice(0, 12);
}

/** Рекурсивно собрать видеофайлы (скрытые и .Trash* пропускаются). */
async function walkVideos(root) {
  const result = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'EACCES') return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (!VIDEO_EXTS.has(ext)) continue;
        try {
          const st = await fs.stat(full);
          result.push({
            full,
            relPath: relative(root, full).split(sep).join('/'),
            size: st.size,
            mtime: Math.floor(st.mtimeMs),
          });
        } catch {
          // файл мог исчезнуть во время сканирования
        }
      }
    }
  }
  await walk(root);
  result.sort((a, b) => a.relPath.localeCompare(b.relPath, 'ru'));
  return result;
}

/** Настройка из overrides.json для конкретного пути (сначала точный путь, потом верхняя папка). */
function findOverride(relPath, overrides) {
  const paths = overrides?.paths ?? {};
  if (paths[relPath]) return paths[relPath];
  const top = relPath.split('/')[0];
  if (paths[top]) return paths[top];
  return null;
}

function isAcronym(text) {
  if (!text) return false;
  const letters = text.replace(/[^\p{L}]/gu, '');
  return letters.length >= 2 && letters.length <= 5 && letters === letters.toUpperCase();
}

function isLatin(text) {
  return /^[\p{Script=Latin}\p{N}\s'’:\-–&!,]+$/u.test(text);
}

/**
 * Сканировать медиатеку.
 * @param {string} root путь к папке с медиа
 * @param {{ overrides?: { paths?: Record<string, object> }, ignore?: string[] }} [opts]
 */
export async function scanMedia(root, opts = {}) {
  const overrides = opts.overrides ?? {};
  const files = await walkVideos(root);

  const movies = [];
  const showMap = new Map();
  const issues = [];

  function addIssue(file, reason) {
    issues.push({ file, reason });
  }

  function getShow(title, year, folder) {
    const key = showKey(title);
    let show = showMap.get(key);
    if (!show) {
      show = {
        key,
        title,
        year: year ?? null,
        folder: folder ?? null,
        seasons: {},
        needsAttention: false,
      };
      showMap.set(key, show);
    }
    if (!show.year && year) show.year = year;
    return show;
  }

  function addEpisode(show, ep, titleLocal) {
    const seasonNum = Number(ep.season);
    const season = show.seasons[seasonNum] ?? (show.seasons[seasonNum] = []);
    season.push({
      id: hashId('ep', ep.relPath),
      file: ep.relPath,
      episode: Number(ep.episode),
      titleLocal: titleLocal || null,
      size: ep.size,
      mtime: ep.mtime,
    });
  }

  /** Записать файл как фильм. */
  function addMovie(file, title, year, extra = {}) {
    movies.push({
      id: hashId('mv', file.relPath),
      file: file.relPath,
      title,
      year: year ?? null,
      size: file.size,
      mtime: file.mtime,
      ...extra,
    });
  }

  /**
   * Разобрать сериал: имя шоу из папки и имени файла.
   */
  function resolveShow(folderRaw, folderTitle, folderYear, override, fileCandidate) {
    let year = override?.year ?? folderYear ?? null;
    if (override?.title) return { title: override.title, year };
    let title = null;
    if (folderTitle) {
      const candidate = fileCandidate && !isAcronym(fileCandidate) ? fileCandidate : null;
      // Латиница в имени файла важнее кириллического названия папки
      // (например "Крайний космос" содержит файлы Final.Space).
      if (candidate && isLatin(candidate) && !isLatin(folderTitle)) {
        title = candidate;
      } else {
        title = folderTitle;
      }
    } else if (fileCandidate && !isAcronym(fileCandidate)) {
      title = fileCandidate;
    }
    return { title, year };
  }

  // 1. Файлы с явной меткой эпизода (SxxEyy, NxNN).
  const marked = [];
  const unmarked = [];
  for (const file of files) {
    const marker = parseEpisodeMarker(basename(file.relPath));
    if (marker) marked.push({ file, marker });
    else unmarked.push(file);
  }

  for (const { file, marker } of marked) {
    const parts = file.relPath.split('/');
    const dirParts = parts.slice(0, -1);
    const topRaw = dirParts[0] ?? stripExt(parts[0]);
    const override = findOverride(file.relPath, overrides);
    const folderTitle = cleanTitle(topRaw);
    const folderYear = extractYear(topRaw);
    const { title, year } = resolveShow(topRaw, folderTitle, folderYear, override, marker.showCandidate);
    if (!title) {
      addIssue(file.relPath, 'не удалось определить название сериала');
      const fallback = `Без названия — ${topRaw}`;
      const show = getShow(fallback, folderYear, topRaw);
      show.needsAttention = true;
      addEpisode(show, {
        relPath: file.relPath,
        season: marker.season,
        episode: marker.episode,
        size: file.size,
        mtime: file.mtime,
      }, marker.episodeTitle);
      continue;
    }
    const show = getShow(title, year, topRaw);
    addEpisode(show, {
      relPath: file.relPath,
      season: override?.season ?? marker.season,
      episode: marker.episode,
      size: file.size,
      mtime: file.mtime,
    }, marker.episodeTitle);
  }

  // 2. Файлы без метки эпизода — группируем по папке.
  const byDir = new Map();
  for (const file of unmarked) {
    const dir = file.relPath.includes('/') ? file.relPath.slice(0, file.relPath.lastIndexOf('/')) : '';
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(file);
  }

  for (const [dir, dirFiles] of byDir) {
    const dirParts = dir ? dir.split('/') : [];
    const topRaw = dirParts[0] ?? '';
    const override = findOverride(dirFiles[0].relPath, overrides);
    const folderTitle = dir ? cleanTitle(topRaw.split('/').pop() === topRaw ? topRaw : dirParts[dirParts.length - 1]) : null;
    const rootTitle = topRaw ? cleanTitle(topRaw) : null;
    const folderYear = topRaw ? extractYear(topRaw) : null;

    // Явный override с типом movie.
    if (override?.type === 'movie') {
      for (const file of dirFiles) {
        const fileBase = cleanTitle(stripExt(basename(file.relPath)));
        const base = basename(file.relPath);
        const part = isMoviePart(base) ? moviePartLabel(base) : null;
        const displayTitle = fileBase && dirFiles.length === 1
          ? fileBase
          : (override.title || rootTitle || fileBase || stripExt(basename(file.relPath)));
        addMovie(file, displayTitle, override.year ?? folderYear ?? extractYear(basename(file.relPath)), { part });
      }
      continue;
    }

    // Правило 1: в пути есть сезон (Season 01, S01, 7 Season) и файлы с ведущим номером.
    const dirSeason = seasonFromPathParts(dirParts);
    const leading = dirFiles.map((f) => parseLeadingEpisode(basename(f.relPath)));
    const allLeading = leading.every(Boolean);

    if (override?.type === 'tv' || (dirFiles.length > 1 && dirSeason && allLeading)
      || (dirFiles.length === 1 && dirSeason && leading[0])) {
      let title = override?.title ?? rootTitle;
      if (!title) {
        addIssue(dirFiles[0].relPath, 'не удалось определить название сериала');
        title = `Без названия — ${topRaw || dir}`;
      }
      const show = getShow(title, override?.year ?? folderYear, topRaw);
      if (title.startsWith('Без названия')) show.needsAttention = true;
      dirFiles.forEach((file, i) => {
        const seasonNum = override?.season ?? dirSeason ?? 1;
        const episodeNum = leading[i]?.episode ?? i + 1;
        addEpisode(show, {
          relPath: file.relPath,
          season: seasonNum,
          episode: episodeNum,
          size: file.size,
          mtime: file.mtime,
        }, leading[i]?.episodeTitle ?? null);
      });
      continue;
    }

    // Правило 2: несколько файлов с общим префиксом "Название.N.Эпизод"
    // (например BBC.Planet.Earth.1.From.Pole.to.Pole...).
    if (dirFiles.length > 1) {
      const parsed = dirFiles.map((file) => {
        const base = stripExt(basename(file.relPath));
        const m = base.match(/^(.+?)[ ._](\d{1,2})[ ._](.+)$/);
        if (!m) return null;
        const prefix = m[1];
        if (/(?:part|cd|disc)$/i.test(prefix)) return null;
        return {
          prefix: prefix.toLowerCase(),
          title: cleanTitle(prefix)?.replace(/\b[a-z]/g, (c) => c.toUpperCase()),
          episode: Number(m[2]),
          epTitle: cleanTitle(m[3]),
        };
      });
      const allMatch = parsed.every(Boolean);
      const samePrefix = allMatch && parsed.every((p) => p.prefix === parsed[0].prefix);
      if (samePrefix) {
        const epNumbers = parsed.map((p) => p.episode);
        const unique = new Set(epNumbers).size === epNumbers.length;
        if (unique) {
          const title = override?.title ?? parsed[0].title ?? rootTitle;
          const show = getShow(title, folderYear, topRaw);
          dirFiles.forEach((file, i) => {
            addEpisode(show, {
              relPath: file.relPath,
              season: override?.season ?? 1,
              episode: parsed[i].episode,
              size: file.size,
              mtime: file.mtime,
            }, parsed[i].epTitle);
          });
          continue;
        }
      }
    }

    // Правило 3: фильмы (в том числе многочастные).
    for (const file of dirFiles) {
      const baseTitle = cleanTitle(stripExt(basename(file.relPath)));
      const base = basename(file.relPath);
      const part = dirFiles.length > 1 && isMoviePart(base)
        ? moviePartLabel(base)
        : null;
      let title;
      let year;
      if (dirFiles.length === 1) {
        // Одиночный файл в папке: предпочитаем имя файла, если оно осмысленное.
        title = override?.title ?? (baseTitle && baseTitle !== folderTitle ? baseTitle : (rootTitle || baseTitle || stripExt(basename(file.relPath))));
        year = override?.year ?? folderYear ?? extractYear(basename(file.relPath));
      } else {
        title = override?.title ?? rootTitle ?? baseTitle ?? stripExt(basename(file.relPath));
        year = override?.year ?? folderYear ?? extractYear(basename(file.relPath));
      }
      addMovie(file, title, year, { part });
    }
  }

  // 3. Привести сезоны к сортированному виду + сформировать каталог.
  const shows = [];
  for (const show of showMap.values()) {
    const seasons = {};
    for (const s of Object.keys(show.seasons).sort((a, b) => Number(a) - Number(b))) {
      const eps = show.seasons[s].sort((a, b) => a.episode - b.episode);
      seasons[s] = eps;
    }
    shows.push({ ...show, seasons, slug: slugify(show.title) });
  }
  shows.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  movies.sort((a, b) => a.title.localeCompare(b.title, 'ru'));

  return {
    scannedAt: new Date().toISOString(),
    root,
    movies,
    shows,
    issues,
  };
}
