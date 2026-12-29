/**
 * Парсинг имён файлов и папок медиатеки.
 * Возвращает нормализованные названия, годы, сезоны и эпизоды.
 */

export const VIDEO_EXTS = new Set([
  '.mkv', '.mp4', '.avi', '.m4v', '.mov', '.webm', '.ts',
]);

const STOP_WORDS = new Set([
  '1080p', '720p', '2160p', '480p', '4k', 'uhd',
  'web-dl', 'webdl', 'webrip', 'web', 'dlrip', 'dub', 'dubbed',
  'bdrip', 'bluray', 'blu-ray', 'bdremux', 'remux', 'hdtv', 'dvdrip',
  'hdr', 'hdr10', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc',
  'xvid', 'divx', 'aac', 'ac3', 'dts',
  'rus', 'eng', 'ukr', 'subs', 'sub',
  'nf', 'amzn', 'hmax', 'lostfilm', 'alexfilm', 'mvo', 'dvo', 'avo', 'ns',
  'unrated', 'extended', 'proper', 'repack', 'remastered', 'remaster',
  'imax', 'dubbed', 'дубляж', 'лицензия',
  'мультсериал', 'мультфильм', 'сериал', 'фильм',
]);

/** Убрать расширение файла. */
export function stripExt(name) {
  return name.replace(/\.[A-Za-z0-9]{2,4}$/, '');
}

/** Нормализовать пробелы и разделители. */
export function normalizeSpaces(text) {
  return String(text)
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Очистить название от года, качества, релиз-групп и сезонных меток.
 * Возвращает null, если осмысленного названия не осталось.
 */
export function cleanTitle(raw) {
  if (!raw) return null;
  // Убрать содержимое скобок: [teko], (2024), (s01), [filiza.ru] и т.п.
  let s = String(raw).replace(/[[(].*?[\])]/g, ' ');

  const cutRe = /(?:^|[ ._-])(?:[Ss]\d{1,2}(?:[ ._-]*[Ee]\d{1,3}|-\d{1,2}(?:-\d{1,2})?)?|\d{1,2}[xX]\d{1,2}|season|сезон)(?=[ ._-]|\d|$)/i;
  const m = cutRe.exec(s);
  if (m) s = s.slice(0, m.index);

  const tokens = normalizeSpaces(s).split(' ').filter(Boolean);
  const out = [];
  for (const tok of tokens) {
    const t = tok.toLowerCase();
    if (/^(19|20)\d{2}$/.test(tok)) break;
    if (/^(19|20)\d{2}[-–](19|20)?\d{0,4}$/.test(tok)) break;
    if (/^\d{1,2}сезон$/i.test(t)) break;
    if (STOP_WORDS.has(t)) break;
    out.push(tok);
  }
  const title = out.join(' ').replace(/[-–:,]+$/g, '').trim();
  if (!title || /^\d+$/.test(title)) return null;
  return title;
}

/** Найти год (первый 19xx/20xx) в строке. */
export function extractYear(raw) {
  if (!raw) return null;
  const m = String(raw).match(/(?:^|[^\d])((?:19|20)\d{2})(?:[^\d]|$)/);
  return m ? Number(m[1]) : null;
}

/** Сезон из имени папки: Season 01, S01, (s01), 1 Сезон, 7 Season. */
export function seasonFromDirName(name) {
  if (!name) return null;
  const patterns = [
    /season[ ._-]*(\d{1,2})/i,
    /(?:^|[ ._-])(\d{1,2})[ ._-]*season/i,
    /(\d{1,2})[ ._-]*сезон/i,
    /\(s(\d{1,2})\)/i,
    /(?:^|[ ._ -])s(\d{1,2})(?=[ ._-]|$)/i,
  ];
  for (const re of patterns) {
    const m = name.match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

/** Сезон по цепочке папок (ближайшая к файлу важнее). */
export function seasonFromPathParts(dirParts) {
  for (let i = dirParts.length - 1; i >= 0; i -= 1) {
    const s = seasonFromDirName(dirParts[i]);
    if (s) return s;
  }
  return null;
}

/** Извлечь метку эпизода из имени файла (без папок). */
export function parseEpisodeMarker(filename) {
  const base = stripExt(filename);

  let m = base.match(/[Ss](\d{1,2})[ ._-]*[Ee](\d{1,3})/);
  if (m) {
    return {
      season: Number(m[1]),
      episode: Number(m[2]),
      markerIndex: m.index,
      markerLength: m[0].length,
      showCandidate: cleanTitle(base.slice(0, m.index)),
      episodeTitle: cleanTitle(base.slice(m.index + m[0].length)),
    };
  }

  m = base.match(/(?:^|[^\d])(\d{1,2})[xX](\d{1,2})(?:[^\d]|$)/);
  if (m) {
    const idx = base.indexOf(m[0]);
    const off = m[0].match(/^\D/)?.[0].length ?? 0;
    return {
      season: Number(m[1]),
      episode: Number(m[2]),
      markerIndex: idx + off,
      markerLength: m[0].length - off - (m[0].match(/\D$/)?.[0].length ?? 0),
      showCandidate: cleanTitle(base.slice(0, idx)),
      episodeTitle: cleanTitle(base.slice(idx + m[0].length)),
    };
  }

  return null;
}

/** Эпизод по номеру в начале имени файла: "01. Love Blactually". */
export function parseLeadingEpisode(filename) {
  const base = stripExt(filename);
  const m = base.match(/^(\d{1,2})[ ._-]+(.+)$/);
  if (!m) return null;
  return {
    episode: Number(m[1]),
    episodeTitle: cleanTitle(m[2]),
  };
}

/** Похоже ли имя на "часть"/"диск" фильма. */
export function isMoviePart(filename) {
  const base = stripExt(filename);
  return /(?:^|[\s._-])(?:part|cd|disc)[\s._-]*\d+/i.test(base);
}

/** Очистить имя части фильма: "Part 1", "CD2". */
export function moviePartLabel(filename) {
  const base = stripExt(filename);
  const m = base.match(/(?:^|[\s._-])((?:part|cd|disc)[\s._-]*\d+)/i);
  return m ? normalizeSpaces(m[1]).toLowerCase() : null;
}

/** Слаг для URL. */
export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}
