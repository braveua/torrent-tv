/**
 * Плеер: ffprobe-кэш, HLS-плейлист, сегменты и извлечение субтитров.
 */
import { execFile, spawn } from 'node:child_process';
import { open, readFile, readdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, posix, resolve } from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';

const execFileAsync = promisify(execFile);

export const SEGMENT_DURATION = 6;
const MAX_CONCURRENT_SEGMENTS = config.maxSegments;
const PROBE_VERSION = 3;

const SUPPORTED_SUB_CODECS = new Set([
  'subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text',
]);
const SIDECAR_EXTS = new Set(['.srt', '.ass', '.ssa', '.vtt']);
const SUBDIR_RE = /^(subs?|subtitles?|rus(sian)?|ru|eng(lish)?|en|ukr?|ukrainian|ua|forced)$/i;

const SUB_ALIASES = {
  rus: 'ru', ru: 'ru', russian: 'ru',
  eng: 'en', en: 'en', english: 'en',
  ukr: 'uk', uk: 'uk', ukrainian: 'uk',
};

const LANG_ALIASES = {
  ...SUB_ALIASES,
  ua: 'uk',
};

const LANG_NAMES = {
  ru: 'Русский', rus: 'Русский', russian: 'Русский',
  en: 'English', eng: 'English', english: 'English',
  uk: 'Украинский', ukr: 'Украинский', ukrainian: 'Украинский',
  be: 'Белорусский', kk: 'Казахский',
  de: 'Немецкий', ger: 'Немецкий', deu: 'Немецкий',
  fr: 'Французский', fre: 'Французский', fra: 'Французский',
  es: 'Испанский', spa: 'Испанский',
  it: 'Итальянский', ita: 'Итальянский',
  pt: 'Португальский', por: 'Португальский',
  pl: 'Польский', pol: 'Польский',
  cz: 'Чешский', cze: 'Чешский', ces: 'Чешский',
  sk: 'Словацкий', slo: 'Словацкий', slk: 'Словацкий',
  hu: 'Венгерский', hun: 'Венгерский',
  ro: 'Румынский', rum: 'Румынский', ron: 'Румынский',
  bg: 'Болгарский', bul: 'Болгарский',
  sr: 'Сербский', srp: 'Сербский',
  hr: 'Хорватский', hrv: 'Хорватский',
  nl: 'Нидерландский', dut: 'Нидерландский', nld: 'Нидерландский',
  sv: 'Шведский', swe: 'Шведский',
  no: 'Норвежский', nor: 'Норвежский',
  da: 'Датский', dan: 'Датский',
  fi: 'Финский', fin: 'Финский',
  tr: 'Турецкий', tur: 'Турецкий',
  el: 'Греческий', gre: 'Греческий', ell: 'Греческий',
  he: 'Иврит', heb: 'Иврит',
  ar: 'Арабский', ara: 'Арабский',
  fa: 'Персидский', per: 'Персидский', fas: 'Персидский',
  hi: 'Хинди', hin: 'Хинди',
  ja: 'Японский', jpn: 'Японский',
  ko: 'Корейский', kor: 'Корейский',
  zh: 'Китайский', chi: 'Китайский', zho: 'Китайский',
  id: 'Индонезийский', ind: 'Индонезийский',
  ms: 'Малайский', may: 'Малайский', msa: 'Малайский',
  th: 'Тайский', tha: 'Тайский',
  vi: 'Вьетнамский', vie: 'Вьетнамский',
  et: 'Эстонский', est: 'Эстонский',
  lv: 'Латышский', lav: 'Латышский',
  lt: 'Литовский', lit: 'Литовский',
  ka: 'Грузинский', kat: 'Грузинский', geo: 'Грузинский',
};

function langName(code) {
  if (!code) return null;
  const c = String(code).toLowerCase();
  return LANG_NAMES[c] ?? c.toUpperCase();
}

function formatChannels(channels) {
  if (!channels) return '';
  if (channels === 1) return '1.0';
  if (channels === 2) return '2.0';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return `${channels}.0`;
}

function codecLabel(codec, channels) {
  const c = String(codec ?? '').toUpperCase();
  const ch = formatChannels(channels);
  return ch ? `${c} ${ch}` : c;
}

/** Добавить номера к повторяющимся подписям. */
function dedupeLabels(labels) {
  const totals = new Map();
  for (const label of labels) totals.set(label, (totals.get(label) ?? 0) + 1);
  const seen = new Map();
  return labels.map((label) => {
    if (totals.get(label) === 1) return label;
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return `${label} (${n})`;
  });
}

const probeCache = new Map();
const probePending = new Map();
const segmentQueue = [];
let activeSegments = 0;

export function loadProbeCache(data) {
  probeCache.clear();
  for (const [key, value] of Object.entries(data ?? {})) probeCache.set(key, value);
}

export function dumpProbeCache() {
  return Object.fromEntries(probeCache);
}

/** Угадать язык внешних субтитров по первым байтам текста. */
async function guessSidecarLanguage(absPath) {
  try {
    const fh = await open(absPath, 'r');
    try {
      const buf = Buffer.alloc(200);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      const data = buf.subarray(0, bytesRead);
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      } catch {
        text = new TextDecoder('windows-1251').decode(data);
      }
      let cyr = 0;
      let lat = 0;
      for (const ch of text) {
        if (/[А-Яа-яЁё]/.test(ch)) cyr += 1;
        else if (/[A-Za-z]/.test(ch)) lat += 1;
      }
      if (cyr > 0 && cyr >= lat * 0.5) return 'ru';
      if (lat > cyr) return 'en';
    } finally {
      await fh.close();
    }
  } catch {
    // необязательная эвристика
  }
  return null;
}

/** Найти внешние файлы субтитров рядом с видео (в папке видео и в Rus/Eng/Subs). */
async function findSidecarSubs(relPath, absPath) {
  const dir = dirname(absPath);
  const relDir = posix.dirname(relPath.split('\\').join('/'));
  const base = basename(absPath, extname(absPath)).toLowerCase();
  const found = [];

  async function scanDir(absDir, relSub, depth) {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (!SIDECAR_EXTS.has(ext)) continue;
        const lower = entry.name.toLowerCase();
        if (lower !== `${base}${ext}` && !lower.startsWith(`${base}.`)) continue;
        const stem = entry.name.slice(0, -ext.length);
        const suffix = stem.slice(base.length).replace(/^[.\s_-]+/, '').toLowerCase();
        const tokens = suffix.split(/[.\s_-]+/).filter(Boolean);
        let lang = null;
        for (const t of tokens) {
          if (LANG_ALIASES[t]) lang = LANG_ALIASES[t];
        }
        if (!lang && relSub) {
          for (const part of relSub.split('/')) {
            const pl = part.toLowerCase();
            if (SUB_ALIASES[pl]) lang = SUB_ALIASES[pl];
          }
        }
        const forced = tokens.includes('forced');
        const sdhd = tokens.includes('sdh') || tokens.includes('hi');
        const abs = join(absDir, entry.name);
        if (!lang) lang = await guessSidecarLanguage(abs);
        const rel = relDir === '.'
          ? (relSub ? `${relSub}/${entry.name}` : entry.name)
          : (relSub ? `${relDir}/${relSub}/${entry.name}` : `${relDir}/${entry.name}`);
        found.push({ abs, rel, ext, lang, forced, sdhd });
      } else if (entry.isDirectory() && depth < 2 && SUBDIR_RE.test(entry.name)) {
        const childRel = relSub ? `${relSub}/${entry.name}` : entry.name;
        await scanDir(join(absDir, entry.name), childRel, depth + 1);
      }
    }
  }

  await scanDir(dir, '', 0);
  found.sort((a, b) => a.rel.localeCompare(b.rel));
  return found;
}

/** Собрать список аудиодорожек и субтитров (встроенных и внешних). */
async function describeTracks(streams, relPath, absPath) {
  const audiosRaw = streams
    .filter((s) => s.codec_type === 'audio')
    .map((s, i) => {
      const language = s.tags?.language ?? null;
      const title = s.tags?.title?.trim() || null;
      const codec = s.codec_name ?? null;
      const base = [langName(language), title].filter(Boolean).join(' · ');
      const label = base
        ? (title ? base : `${base} (${codecLabel(codec, s.channels)})`)
        : `Дорожка ${i + 1} (${codecLabel(codec, s.channels)})`;
      return {
        index: s.index,
        codec,
        channels: s.channels ?? null,
        language,
        title,
        label,
      };
    });
  const audioLabels = dedupeLabels(audiosRaw.map((a) => a.label));
  const audios = audiosRaw.map((a, i) => ({ ...a, label: audioLabels[i] }));

  const embedded = streams
    .filter((s) => s.codec_type === 'subtitle' && SUPPORTED_SUB_CODECS.has(s.codec_name))
    .map((s) => {
      const language = s.tags?.language ?? null;
      const title = s.tags?.title?.trim() || null;
      const forced = Boolean(s.disposition?.forced);
      const isDefault = Boolean(s.disposition?.default);
      const base = [langName(language) ?? 'Субтитры', title].filter(Boolean).join(' · ');
      return {
        key: `s${s.index}`,
        kind: 'embedded',
        streamIndex: s.index,
        codec: s.codec_name ?? null,
        language,
        title,
        forced,
        default: isDefault,
        label: forced && !/forced/i.test(base) ? `${base} · forced` : base,
      };
    });

  const sidecars = await findSidecarSubs(relPath, absPath);
  const external = sidecars.map((s) => {
    const lang = langName(s.lang);
    const parts = [lang ?? 'Внешние'];
    if (s.forced) parts.push('forced');
    if (s.sdhd) parts.push('SDH');
    return {
      key: 'e',
      kind: 'external',
      path: s.rel,
      codec: s.ext.replace('.', ''),
      language: s.lang,
      title: null,
      forced: s.forced,
      default: false,
      label: `${parts.join(' · ')} (внешние)`,
    };
  });
  external.forEach((s, i) => { s.key = `e${i}`; });

  function rank(sub) {
    const langRank = sub.language === 'ru' || sub.language === 'rus' ? 0 : 1;
    return `${langRank}:${sub.label}`;
  }
  embedded.sort((a, b) => rank(a).localeCompare(rank(b), 'ru'));

  const extLabels = dedupeLabels(external.map((s) => s.label));
  const embLabels = dedupeLabels(embedded.map((s) => s.label));
  external.forEach((s, i) => { s.label = extLabels[i]; });
  embedded.forEach((s, i) => { s.label = embLabels[i]; });

  return { audios, subtitles: [...external, ...embedded] };
}

/** Получить информацию о файле через ffprobe (с кэшем). */
export async function probeFile(relPath, absPath) {
  const cached = probeCache.get(relPath);
  if (cached && cached.v === PROBE_VERSION) return cached;
  if (probePending.has(relPath)) return probePending.get(relPath);

  const pending = (async () => {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath],
      { timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
    );
    const data = JSON.parse(stdout);
    const streams = data.streams ?? [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    if (!videoStream) throw new Error('В файле нет видеодорожки');

    const durationRaw = Number(data.format?.duration);
    const { audios, subtitles } = await describeTracks(streams, relPath, absPath);
    const info = {
      v: PROBE_VERSION,
      duration: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null,
      video: {
        codec: videoStream.codec_name ?? null,
        width: videoStream.width ?? null,
        height: videoStream.height ?? null,
        pixFmt: videoStream.pix_fmt ?? null,
      },
      audios,
      subtitles,
    };
    probeCache.set(relPath, info);
    return info;
  })();

  probePending.set(relPath, pending);
  try {
    return await pending;
  } finally {
    probePending.delete(relPath);
  }
}

/** Собрать VOD-плейлист HLS. */
export function buildPlaylist(duration) {
  const count = Math.max(1, Math.ceil(duration / SEGMENT_DURATION));
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-TARGETDURATION:7',
    '#EXT-X-MEDIA-SEQUENCE:0',
  ];
  for (let i = 0; i < count; i += 1) {
    const start = i * SEGMENT_DURATION;
    const segDur = Math.min(SEGMENT_DURATION, duration - start);
    lines.push(`#EXTINF:${segDur.toFixed(6)},`);
    lines.push(`seg/${i}.ts`);
  }
  lines.push('#EXT-X-ENDLIST');
  return `${lines.join('\n')}\n`;
}

/** Ограничение числа одновременных ffmpeg-процессов. */
async function acquireSegmentSlot() {
  if (activeSegments < MAX_CONCURRENT_SEGMENTS && segmentQueue.length === 0) {
    activeSegments += 1;
    return;
  }
  // Слот передаётся напрямую из releaseSegmentSlot.
  await new Promise((resolveSlot) => segmentQueue.push(resolveSlot));
}

function releaseSegmentSlot() {
  const next = segmentQueue.shift();
  if (next) next();
  else activeSegments -= 1;
}

/**
 * Запустить ffmpeg для сегмента и отдать поток в res.
 * Возвращает Promise, который завершается после остановки ffmpeg.
 */
export async function streamSegment({ absPath, start, duration, audioIndex, res }) {
  const audioMap = audioIndex != null ? `0:${audioIndex}` : '0:a:0?';
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-ss', String(start),
    '-t', String(duration),
    '-i', absPath,
    '-map', '0:v:0',
    '-map', audioMap,
    '-sn', '-dn',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    '-maxrate', '6M',
    '-bufsize', '12M',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '160k',
    '-ac', '2',
    '-ar', '48000',
    '-f', 'mpegts',
    '-muxdelay', '0',
    '-muxpreload', '0',
    '-output_ts_offset', String(start),
    'pipe:1',
  ];

  await acquireSegmentSlot();
  try {
    await new Promise((resolveDone) => {
      const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      let finished = false;

      const kill = () => {
        if (!finished) ff.kill('SIGKILL');
      };
      res.on('close', kill);

      ff.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString()).slice(-4000);
      });

      ff.stdout.pipe(res);

      ff.on('error', (err) => {
        finished = true;
        console.error(`ffmpeg не запустился: ${err.message}`);
        if (!res.writableEnded) res.end();
        resolveDone();
      });

      ff.on('close', (code) => {
        finished = true;
        if (code !== 0 && stderr) {
          console.error(`ffmpeg сегмент ${start}: ${stderr.trim().split('\n').slice(-2).join(' | ')}`);
        }
        if (!res.writableEnded) res.end();
        resolveDone();
      });
    });
  } finally {
    releaseSegmentSlot();
  }
}

/** Проверить, что буфер — корректный UTF-8. */
function isUtf8(buf) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Очистить текст субтитра: убрать служебные теги, оставить <i>/<b>/<u>. */
export function sanitizeSubtitleText(raw) {
  let text = raw.replace(/\\{[^}]*\\}/g, '');
  text = text.replace(/<\/?font[^>]*>/gi, '');
  const parts = text.split(/(<\/?(?:i|b|u)>)/gi);
  return parts
    .map((part) => (/^<\/?(?:i|b|u)>$/i.test(part) ? part.toLowerCase() : escapeHtml(part)))
    .join('')
    .trim();
}

function parseSrtTime(h, m, s, ms) {
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
}

/** Потоковый разбор SRT из stdout ffmpeg в объекты { start, end, text }. */
export function createSrtParser(onCue) {
  let buffer = '';
  let headerStripped = false;

  function handleBlock(rawBlock) {
    const block = rawBlock.replace(/^\uFEFF/, '').trim();
    if (!block) return;
    const lines = block.split(/\r?\n/);
    let idx = 0;
    if (/^\d+$/.test(lines[0].trim())) idx = 1;
    const timing = lines[idx]?.trim() ?? '';
    const m = /^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/.exec(timing);
    if (!m) return;
    const start = parseSrtTime(m[1], m[2], m[3], m[4]);
    const end = parseSrtTime(m[5], m[6], m[7], m[8]);
    const text = sanitizeSubtitleText(lines.slice(idx + 1).join('\n'));
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) return;
    onCue({ start, end, text });
  }

  return {
    push(chunk) {
      buffer += chunk.toString('utf8');
      if (!headerStripped) {
        buffer = buffer.replace(/^\uFEFF/, '');
        headerStripped = true;
      }
      let m;
      while ((m = /\r?\n\r?\n/.exec(buffer)) !== null) {
        const block = buffer.slice(0, m.index);
        buffer = buffer.slice(m.index + m[0].length);
        handleBlock(block);
      }
    },
    finish() {
      if (buffer.trim()) handleBlock(buffer);
      buffer = '';
    },
  };
}

/**
 * Запустить ffmpeg и передавать SRT-блоки через onCue.
 * Возвращает { promise, kill }.
 */
export function streamSubtitleCues({
  absPath,
  sub,
  mediaRoot,
  from = 0,
  fileSize,
  onCue,
}) {
  let tempDir = null;
  let ff = null;
  let aborted = false;

  const promise = (async () => {
    let inputPath = absPath;
    if (sub.kind === 'external') {
      const subAbs = resolve(mediaRoot, sub.path);
      if (subAbs !== mediaRoot && !subAbs.startsWith(`${mediaRoot}/`)) {
        throw new Error('Некорректный путь к субтитрам');
      }
      const raw = await readFile(subAbs);
      let text;
      if (isUtf8(raw)) {
        text = raw.toString('utf8');
      } else {
        text = new TextDecoder('windows-1251').decode(raw);
      }
      tempDir = await mkdtemp(join(tmpdir(), 'torrent-tv-subs-'));
      inputPath = join(tempDir, basename(subAbs));
      await writeFile(inputPath, text, 'utf8');
    }

    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      ...(sub.kind === 'embedded' && from > 0 ? ['-copyts', '-ss', String(from)] : []),
      '-i', inputPath,
      ...(sub.kind === 'embedded' ? ['-map', `0:${sub.streamIndex}`] : []),
      '-c:s', 'srt',
      '-f', 'srt',
      '-flush_packets', '1',
      'pipe:1',
    ];

    return new Promise((resolveDone, rejectDone) => {
      let stderr = '';
      let settled = false;
      ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const parser = createSrtParser((cue) => {
        if (!settled && !aborted) onCue(cue);
      });

      ff.stdout.on('data', (chunk) => parser.push(chunk));
      ff.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString()).slice(-4000);
      });
      ff.on('error', (err) => {
        settled = true;
        rejectDone(aborted ? new Error('cancelled') : err);
      });
      ff.on('close', (code) => {
        if (settled) return;
        settled = true;
        if (aborted) {
          rejectDone(new Error('cancelled'));
          return;
        }
        parser.finish();
        if (code === 0) {
          resolveDone();
        } else {
          rejectDone(new Error(
            stderr.trim().split('\n').slice(-2).join(' | ') || 'ffmpeg завершился с ошибкой',
          ));
        }
      });
    });
  })();

  const cleanup = () => {
    if (tempDir) {
      rm(tempDir, { recursive: true, force: true }).catch(() => {});
      tempDir = null;
    }
  };

  return {
    promise: promise.finally(cleanup),
    kill() {
      aborted = true;
      try {
        ff?.kill('SIGKILL');
      } catch {
        // процесс уже завершён
      }
    },
    get pid() {
      return ff?.pid ?? null;
    },
    get fileSize() {
      return fileSize;
    },
  };
}
