/**
 * Плеер: ffprobe-кэш, HLS-плейлист и генерация сегментов через ffmpeg.
 */
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SEGMENT_DURATION = 6;
const MAX_CONCURRENT_SEGMENTS = 3;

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

/** Получить информацию о файле через ffprobe (с кэшем). */
export async function probeFile(relPath, absPath) {
  if (probeCache.has(relPath)) return probeCache.get(relPath);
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
    const info = {
      duration: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null,
      video: {
        codec: videoStream.codec_name ?? null,
        width: videoStream.width ?? null,
        height: videoStream.height ?? null,
        pixFmt: videoStream.pix_fmt ?? null,
      },
      audios: streams
        .filter((s) => s.codec_type === 'audio')
        .map((s) => ({
          codec: s.codec_name ?? null,
          channels: s.channels ?? null,
          language: s.tags?.language ?? null,
          title: s.tags?.title ?? null,
        })),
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
  await new Promise((resolve) => segmentQueue.push(resolve));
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
export async function streamSegment({ absPath, start, duration, res }) {
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-ss', String(start),
    '-t', String(duration),
    '-i', absPath,
    '-map', '0:v:0',
    '-map', '0:a:0?',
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
    await new Promise((resolve) => {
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
        resolve();
      });

      ff.on('close', (code) => {
        finished = true;
        if (code !== 0 && stderr) {
          console.error(`ffmpeg сегмент ${start}: ${stderr.trim().split('\n').slice(-2).join(' | ')}`);
        }
        if (!res.writableEnded) res.end();
        resolve();
      });
    });
  } finally {
    releaseSegmentSlot();
  }
}
