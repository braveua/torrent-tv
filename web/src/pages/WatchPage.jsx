import Hls from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiGet, formatSize } from '../api.js';

const SKIP_STEP = 10;
const SKIP_LONG = 60;
const CONTROLS_TIMEOUT = 3000;
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function findActiveCues(cues, time) {
  if (!cues?.length) return [];
  let lo = 0;
  let hi = cues.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= time) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const active = [];
  for (let i = idx; i >= 0 && i >= idx - 8; i -= 1) {
    const cue = cues[i];
    if (cue.start <= time && cue.end >= time) active.push(cue);
    else if (cue.end < time - 5 && i < idx) break;
  }
  active.sort((a, b) => a.start - b.start);
  return active;
}

function IconPlay() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 4.5v15l13-7.5z" fill="currentColor" />
    </svg>
  );
}

function IconPause() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor" />
    </svg>
  );
}

function IconSkip({ dir }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d={dir < 0
          ? 'M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z'
          : 'M12 5V2l5 4-5 4V7a5 5 0 1 0 5 5h2a7 7 0 1 1-7-7z'}
        fill="currentColor"
      />
    </svg>
  );
}

function IconVolume({ muted, level }) {
  const waves = muted || level === 0
    ? 'M3 9v6h4l5 4V5L7 9H3zm13.5 3 3-3-1-1-3 3-3-3-1 1 3 3-3 3 1 1 3-3 3 3 1-1-3-3z'
    : level < 0.5
      ? 'M3 9v6h4l5 4V5L7 9H3zm11.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z'
      : 'M3 9v6h4l5 4V5L7 9H3zm11.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z';
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={waves} fill="currentColor" />
    </svg>
  );
}

function IconFullscreen({ exit }) {
  const d = exit
    ? 'M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z'
    : 'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z';
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} fill="currentColor" />
    </svg>
  );
}

function Player({ fileId }) {
  const videoRef = useRef(null);
  const wrapRef = useRef(null);
  const pendingSeekRef = useRef(null);
  const lastSaveRef = useRef(0);
  const controlsTimerRef = useRef(null);
  const subCacheRef = useRef(new Map());
  const subStreamRef = useRef({ key: null, from: 0, sweptUntil: 0, controller: null });
  const selectedSubRef = useRef(null);
  const lastSubRef = useRef(null);
  const aliveRef = useRef(true);
  const timeRef = useRef(0);
  const durationRef = useRef(0);
  const lastSubTextRef = useRef('');
  const lastUiTickRef = useRef(0);
  const seekRectRef = useRef(null);
  const switchingAudioRef = useRef(false);

  const [play, setPlay] = useState(null);
  const [error, setError] = useState(null);
  const [audioIndex, setAudioIndex] = useState(null);
  const [selectedSub, setSelectedSub] = useState(null);
  const [subText, setSubText] = useState('');
  const [subLoading, setSubLoading] = useState(false);
  const [subError, setSubError] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [switchingAudio, setSwitchingAudio] = useState(false);
  switchingAudioRef.current = switchingAudio;
  const [currentTime, setCurrentTime] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [dragging, setDragging] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  const postProgress = useCallback((position, dur) => {
    if (!Number.isFinite(position) || position < 0) return;
    fetch(`/api/progress/${encodeURIComponent(fileId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        position,
        duration: Number.isFinite(dur) ? dur : 0,
      }),
      keepalive: true,
    }).catch(() => {});
  }, [fileId]);

  const saveProgress = useCallback((force = false) => {
    const v = videoRef.current;
    if (!v) return;
    const now = Date.now();
    if (!force && now - lastSaveRef.current < 5000) return;
    const pos = Number.isFinite(v.currentTime) ? v.currentTime : timeRef.current;
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : durationRef.current;
    if (!Number.isFinite(pos) || pos < 1) return;
    if (!Number.isFinite(dur) || dur <= 0) return;
    lastSaveRef.current = now;
    postProgress(pos, dur);
  }, [postProgress]);

  const clearControlsTimer = useCallback(() => {
    if (controlsTimerRef.current) {
      clearTimeout(controlsTimerRef.current);
      controlsTimerRef.current = null;
    }
  }, []);

  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    clearControlsTimer();
    controlsTimerRef.current = setTimeout(() => {
      const v = videoRef.current;
      if (v && !v.paused && !v.ended) setControlsVisible(false);
    }, CONTROLS_TIMEOUT);
  }, [clearControlsTimer]);

  // Загрузка информации о файле и прогресса.
  useEffect(() => {
    aliveRef.current = true;
    const v = videoRef.current;
    setPlay(null);
    setError(null);
    setSelectedSub(null);
    selectedSubRef.current = null;
    setSubText('');
    lastSubTextRef.current = '';
    setSubError(null);
    setSubLoading(false);
    subCacheRef.current = new Map();
    subStreamRef.current = { key: null, from: 0, sweptUntil: 0, controller: null };
    pendingSeekRef.current = null;
    lastSaveRef.current = 0;
    timeRef.current = 0;
    durationRef.current = 0;
    void v;

    async function load() {
      try {
        const [info, progress] = await Promise.all([
          apiGet(`/api/play/${encodeURIComponent(fileId)}`),
          apiGet(`/api/progress/${encodeURIComponent(fileId)}`).catch(() => null),
        ]);
        if (!aliveRef.current) return;
        let startAt = 0;
        if (progress && progress.position > 15) {
          const total = progress.duration || info.duration;
          if (!total || progress.position < total - 30) startAt = progress.position;
        }
        durationRef.current = info.duration ?? 0;
        setDuration(info.duration ?? 0);
        pendingSeekRef.current = { time: startAt, play: true };
        const firstAudio = info.audios?.[0]?.index ?? null;
        setAudioIndex(firstAudio);
        setPlay(info);
      } catch (err) {
        if (aliveRef.current) setError(err.message);
      }
    }
    load();

    return () => {
      aliveRef.current = false;
      clearControlsTimer();
      const st = subStreamRef.current;
      st.controller?.abort();
      const current = videoRef.current;
      const pos = Number.isFinite(current?.currentTime) ? current.currentTime : timeRef.current;
      const dur = Number.isFinite(current?.duration) && current.duration > 0
        ? current.duration
        : durationRef.current;
      if (Number.isFinite(pos) && pos > 1 && Number.isFinite(dur) && dur > 0) {
        postProgress(pos, dur);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);

  // Создание hls.js и переключение аудиодорожки.
  useEffect(() => {
    if (!play) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    let hls = null;
    let networkRetries = 0;
    let mediaRecoveries = 0;
    const hasAudioRoute = audioIndex != null && (play.audios?.length ?? 0) > 0;
    const srcUrl = hasAudioRoute
      ? `/api/hls/${encodeURIComponent(play.id)}/a/${audioIndex}/index.m3u8`
      : play.hlsUrl;
    setWaiting(true);

    if (Hls.isSupported()) {
      const pendingTime = pendingSeekRef.current?.time ?? 0;
      hls = new Hls({
        enableWorker: true,
        backBufferLength: 30,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        startPosition: pendingTime > 1 ? pendingTime : -1,
      });
      hls.loadSource(srcUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
          networkRetries += 1;
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries += 1;
          hls.recoverMediaError();
          return;
        }
        hls.destroy();
        setError(
          data.type === Hls.ErrorTypes.MEDIA_ERROR
            ? 'Браузер не смог воспроизвести это видео (неподдерживаемый кодек).'
            : 'Ошибка загрузки видео.',
        );
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = srcUrl;
    } else {
      setError('Браузер не поддерживает воспроизведение HLS');
    }

    return () => {
      hls?.destroy();
      if (!hls) {
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [play, audioIndex]);

  // Скорость воспроизведения (в том числе после смены аудиодорожки).
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.defaultPlaybackRate = playbackRate;
    v.playbackRate = playbackRate;
  }, [playbackRate, play, audioIndex]);

  // Подписка на полноэкранный режим.
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const getCache = useCallback((key) => {
    let cache = subCacheRef.current.get(key);
    if (!cache) {
      cache = { cues: [], seen: new Set(), completeFrom: null };
      subCacheRef.current.set(key, cache);
    }
    return cache;
  }, []);

  const startSubStream = useCallback((key, from) => {
    const st = subStreamRef.current;
    st.controller?.abort();
    const controller = new AbortController();
    const state = { key, from, sweptUntil: from, controller };
    subStreamRef.current = state;
    const cache = getCache(key);
    setSubLoading(true);
    setSubError(null);

    const url = `/api/subs/${encodeURIComponent(fileId)}/${encodeURIComponent(key)}?from=${from.toFixed(2)}`;

    (async () => {
      let gotDone = false;
      let gotCue = false;
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || 'Не удалось загрузить субтитры');
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl = buf.indexOf('\n');
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              let obj = null;
              try {
                obj = JSON.parse(line);
              } catch {
                obj = null;
              }
              if (obj) {
                if (obj.done) {
                  gotDone = true;
                  cache.completeFrom = cache.completeFrom == null
                    ? from
                    : Math.min(cache.completeFrom, from);
                  if (subStreamRef.current === state) state.sweptUntil = Number.POSITIVE_INFINITY;
                } else if (obj.error) {
                  if (aliveRef.current) setSubError(obj.error);
                } else if (typeof obj.start === 'number' && typeof obj.end === 'number') {
                  if (!gotCue) {
                    gotCue = true;
                    if (aliveRef.current && subStreamRef.current === state) setSubLoading(false);
                  }
                  if (subStreamRef.current === state) {
                    state.sweptUntil = Math.max(state.sweptUntil, obj.end);
                  }
                  const id = `${obj.start}|${obj.end}|${obj.text}`;
                  if (!cache.seen.has(id)) {
                    cache.seen.add(id);
                    cache.cues.push(obj);
                    cache.cues.sort((a, b) => a.start - b.start);
                  }
                }
              }
            }
            nl = buf.indexOf('\n');
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError' && aliveRef.current) {
          setSubError(err?.message || 'Не удалось загрузить субтитры');
        }
      } finally {
        if (subStreamRef.current === state && aliveRef.current) {
          if (!gotDone) {
            // Поток прерван — можно повторить при следующем обращении.
            subStreamRef.current = { key: null, from: 0, sweptUntil: 0, controller: null };
          }
          setSubLoading(false);
        }
      }
    })();
  }, [fileId, getCache]);

  const ensureSubCoverage = useCallback((key, time, explicit = false) => {
    if (!key) return;
    const cache = getCache(key);
    const t = Math.max(0, time);
    if (cache.completeFrom != null && t >= cache.completeFrom - 1) return;
    const st = subStreamRef.current;
    const active = st.key === key && st.controller && !st.controller.signal.aborted;
    if (active) {
      // При обычном воспроизведении не перезапускаем поток: он читается
      // быстрее реального времени. Перезапуск нужен только при явном seek.
      if (!explicit) return;
      if (t >= st.from - 1 && t <= st.sweptUntil + 2) return;
    }
    const from = Math.max(0, Math.round((t - 1) * 100) / 100);
    startSubStream(key, from);
  }, [getCache, startSubStream]);

  selectedSubRef.current = selectedSub;

  // Цикл обновления UI и субтитров.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v && !switchingAudioRef.current) {
        const t = Number.isFinite(v.currentTime) ? v.currentTime : 0;
        timeRef.current = t;
        const now = performance.now();
        if (now - lastUiTickRef.current >= 120) {
          lastUiTickRef.current = now;
          setCurrentTime(t);
          if (Number.isFinite(v.duration) && v.duration > 0) {
            durationRef.current = v.duration;
          }
          let bufEnd = 0;
          for (let i = 0; i < v.buffered.length; i += 1) {
            if (v.buffered.start(i) <= t + 0.5) bufEnd = Math.max(bufEnd, v.buffered.end(i));
          }
          const dur = Number.isFinite(v.duration) && v.duration > 0
            ? v.duration
            : durationRef.current;
          if (dur > 0) setBuffered(Math.min(1, bufEnd / dur));
        }
        const key = selectedSubRef.current;
        if (key) {
          const cache = subCacheRef.current.get(key);
          const active = cache ? findActiveCues(cache.cues, t) : [];
          const text = active.map((c) => c.text).join('\n');
          if (text !== lastSubTextRef.current) {
            lastSubTextRef.current = text;
            setSubText(text);
          }
        } else if (lastSubTextRef.current !== '') {
          lastSubTextRef.current = '';
          setSubText('');
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Сброс потока субтитров при смене выбранной дорожки.
  useEffect(() => {
    if (selectedSub) lastSubRef.current = selectedSub;
    setSubError(null);
    lastSubTextRef.current = '';
    setSubText('');
    const st = subStreamRef.current;
    st.controller?.abort();
    subStreamRef.current = { key: null, from: 0, sweptUntil: 0, controller: null };
    setSubLoading(false);
    if (selectedSub) ensureSubCoverage(selectedSub, timeRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSub]);

  const seekTo = useCallback((target) => {
    const v = videoRef.current;
    if (!v) return;
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : durationRef.current;
    const clamped = Math.max(0, Math.min(dur > 0 ? dur - 0.05 : 0, target));
    try {
      v.currentTime = clamped;
    } catch {
      return;
    }
    timeRef.current = clamped;
    setCurrentTime(clamped);
    const key = selectedSubRef.current;
    if (key) ensureSubCoverage(key, clamped, true);
    bumpControls();
  }, [bumpControls, ensureSubCoverage]);

  const seekBy = useCallback((delta) => {
    const v = videoRef.current;
    if (!v) return;
    seekTo(v.currentTime + delta);
  }, [seekTo]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) {
      if (v.ended) seekTo(0);
      v.play().catch(() => {});
    } else {
      v.pause();
    }
    bumpControls();
  }, [bumpControls, seekTo]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    if (!v.muted && v.volume === 0) v.volume = 0.5;
    bumpControls();
  }, [bumpControls]);

  const adjustVolume = useCallback((delta) => {
    const v = videoRef.current;
    if (!v) return;
    const next = Math.max(0, Math.min(1, v.volume + delta));
    v.volume = next;
    if (next > 0 && v.muted) v.muted = false;
    bumpControls();
  }, [bumpControls]);

  const toggleFullscreen = useCallback(() => {
    const wrap = wrapRef.current;
    const v = videoRef.current;
    if (!wrap) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else if (wrap.requestFullscreen) {
      wrap.requestFullscreen().catch(() => {});
    } else if (v?.webkitEnterFullscreen) {
      v.webkitEnterFullscreen();
    }
    bumpControls();
  }, [bumpControls]);

  const toggleSubtitle = useCallback(() => {
    const subs = play?.subtitles ?? [];
    if (!subs.length) return;
    if (selectedSubRef.current) {
      lastSubRef.current = selectedSubRef.current;
      setSelectedSub(null);
    } else {
      const prev = lastSubRef.current;
      const next = prev && subs.some((s) => s.key === prev) ? prev : subs[0].key;
      setSelectedSub(next);
    }
    bumpControls();
  }, [play, bumpControls]);

  // Горячие клавиши.
  useEffect(() => {
    function onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      const v = videoRef.current;
      if (!v) return;
      const code = e.code || '';
      const key = (e.key || '').toLowerCase();

      // Клавиши-буквы проверяем по физическому коду и по буквам обеих раскладок.
      if (key === ' ' || code === 'Space' || code === 'KeyK' || key === 'k' || key === 'к') {
        e.preventDefault();
        togglePlay();
        bumpControls();
        return;
      }
      if (key === 'arrowleft') {
        e.preventDefault();
        seekBy(e.shiftKey ? -SKIP_LONG : -SKIP_STEP);
        return;
      }
      if (key === 'arrowright') {
        e.preventDefault();
        seekBy(e.shiftKey ? SKIP_LONG : SKIP_STEP);
        return;
      }
      if (key === 'arrowup') {
        e.preventDefault();
        adjustVolume(0.1);
        return;
      }
      if (key === 'arrowdown') {
        e.preventDefault();
        adjustVolume(-0.1);
        return;
      }
      if (code === 'KeyM' || key === 'm' || key === 'м') {
        e.preventDefault();
        toggleMute();
        return;
      }
      if (code === 'KeyF' || key === 'f' || key === 'ф') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (code === 'KeyC' || key === 'c' || key === 'с') {
        e.preventDefault();
        toggleSubtitle();
        return;
      }
      if (key === '?') {
        e.preventDefault();
        setShowHelp((prev) => !prev);
        setControlsVisible(true);
        return;
      }
      if (key === 'escape') {
        if (showHelp) {
          e.preventDefault();
          setShowHelp(false);
        }
        return;
      }
      const digitMatch = /^[0-9]$/.test(key)
        ? key
        : (!e.shiftKey && /^Digit[0-9]$/.test(code) ? code.slice(5) : null);
      if (digitMatch != null) {
        e.preventDefault();
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : durationRef.current;
        if (dur > 0) seekTo((dur * Number(digitMatch)) / 10);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [adjustVolume, bumpControls, seekBy, seekTo, showHelp, toggleFullscreen, toggleMute, togglePlay, toggleSubtitle]);

  function applyPendingOnMetadata() {
    const v = videoRef.current;
    if (!v) return;
    v.defaultPlaybackRate = playbackRate;
    v.playbackRate = playbackRate;
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : play?.duration;
    if (Number.isFinite(dur) && dur > 0) {
      durationRef.current = dur;
      setDuration(dur);
    }
    const pending = pendingSeekRef.current;
    if (!pending) {
      setSwitchingAudio(false);
      setWaiting(false);
      return;
    }
    pendingSeekRef.current = null;
    let appliedTime = null;
    if (pending.time > 1 && Number.isFinite(dur) && dur > 0) {
      try {
        appliedTime = Math.min(pending.time, Math.max(0, dur - 1));
        v.currentTime = appliedTime;
        timeRef.current = appliedTime;
      } catch {
        // ignore
      }
    }
    setSwitchingAudio(false);
    if (pending.play) {
      v.play().catch(() => {
        setWaiting(false);
      });
    }
    const key = selectedSubRef.current;
    if (key) {
      if (appliedTime != null) ensureSubCoverage(key, appliedTime, true);
      else ensureSubCoverage(key, timeRef.current, true);
    }
  }

  function handleLoadedMetadata() {
    applyPendingOnMetadata();
  }

  function handlePlay() {
    setPlaying(true);
    bumpControls();
  }

  function handlePause() {
    setPlaying(false);
    setWaiting(false);
    setControlsVisible(true);
    clearControlsTimer();
    saveProgress(true);
  }

  function handleWaiting() {
    setWaiting(true);
  }

  function handlePlaying() {
    const v = videoRef.current;
    if (v && v.playbackRate !== playbackRate) v.playbackRate = playbackRate;
    setWaiting(false);
    setSwitchingAudio(false);
    setPlaying(true);
    bumpControls();
  }

  function handleEnded() {
    setPlaying(false);
    setWaiting(false);
    postProgress(0, videoRef.current?.duration ?? 0);
  }

  function handleVolumeChange() {
    const v = videoRef.current;
    if (!v) return;
    setVolume(v.volume);
    setMuted(v.muted);
  }

  function handleChangeAudio(e) {
    const next = Number(e.target.value);
    const v = videoRef.current;
    if (e.target.blur) e.target.blur();
    if (!Number.isFinite(next) || next === audioIndex) return;
    pendingSeekRef.current = {
      time: v && Number.isFinite(v.currentTime) ? v.currentTime : timeRef.current,
      play: v ? !v.paused && !v.ended : true,
    };
    setSwitchingAudio(true);
    setAudioIndex(next);
    bumpControls();
  }

  function handleChangeSub(e) {
    const value = e.target.value;
    if (e.target.blur) e.target.blur();
    setSelectedSub(value || null);
    bumpControls();
  }

  function handleChangeSpeed(e) {
    const next = Number(e.target.value);
    if (e.target.blur) e.target.blur();
    if (!Number.isFinite(next) || next <= 0 || !SPEED_OPTIONS.includes(next)) return;
    setPlaybackRate(next);
    const v = videoRef.current;
    if (v) {
      v.defaultPlaybackRate = next;
      v.playbackRate = next;
    }
    bumpControls();
  }

  function handleSeekPointerDown(e) {
    if (e.button != null && e.button !== 0) return;
    const el = e.currentTarget;
    seekRectRef.current = el.getBoundingClientRect();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const ratio = ratioFromEvent(e);
    setDragging((durationRef.current || 0) * ratio);
    bumpControls();
  }

  function ratioFromEvent(e) {
    const rect = seekRectRef.current;
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  }

  function handleSeekPointerMove(e) {
    if (dragging == null) return;
    const dur = Number.isFinite(videoRef.current?.duration) && videoRef.current.duration > 0
      ? videoRef.current.duration
      : durationRef.current;
    setDragging((dur || 0) * ratioFromEvent(e));
  }

  function handleSeekPointerUp(e) {
    if (dragging == null) return;
    const dur = Number.isFinite(videoRef.current?.duration) && videoRef.current.duration > 0
      ? videoRef.current.duration
      : durationRef.current;
    const target = (dur || 0) * ratioFromEvent(e);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragging(null);
    seekTo(target);
  }

  if (error) {
    return (
      <main className="watch-page">
        <div className="state-screen">
          <p>{error}</p>
          <Link className="btn" to="/">На главную</Link>
        </div>
      </main>
    );
  }

  if (!play) {
    return (
      <main className="watch-page">
        <div className="state-screen"><div className="spinner" /></div>
      </main>
    );
  }

  const totalDuration = duration || play.duration || 0;
  const shownTime = dragging != null ? dragging : currentTime;
  const playedRatio = totalDuration > 0 ? Math.max(0, Math.min(1, shownTime / totalDuration)) : 0;
  const audios = play.audios ?? [];
  const subtitles = play.subtitles ?? [];
  const hasAudioChoice = audios.length > 1;
  const volumeLevel = muted ? 0 : volume;

  return (
    <main className="watch-page">
      <div className="watch-top">
        <Link to={play.backUrl} className="watch-back">← Назад</Link>
        <div className="watch-title">
          <div className="watch-name">{play.title}</div>
          {play.subtitle ? <div className="watch-sub">{play.subtitle}</div> : null}
        </div>
        <span className="watch-tag">{play.kindLabel}</span>
      </div>

      <div
        ref={wrapRef}
        className={`player-wrap custom-player${controlsVisible ? ' controls-visible' : ' controls-hidden'}${playing ? ' is-playing' : ' is-paused'}`}
        onMouseMove={bumpControls}
        onPointerMove={bumpControls}
        onTouchStart={bumpControls}
        tabIndex={-1}
      >
        <video
          ref={videoRef}
          className="player-video"
          playsInline
          poster={play.backdrop || play.poster || undefined}
          onClick={togglePlay}
          onDoubleClick={toggleFullscreen}
          onLoadedMetadata={handleLoadedMetadata}
          onTimeUpdate={() => saveProgress(false)}
          onPause={handlePause}
          onPlay={handlePlay}
          onPlaying={handlePlaying}
          onWaiting={handleWaiting}
          onCanPlay={() => setWaiting(false)}
          onEnded={handleEnded}
          onVolumeChange={handleVolumeChange}
          onError={() => {
            if (videoRef.current?.error && !Hls.isSupported()) {
              setError('Ошибка воспроизведения видео.');
            }
          }}
        />

        {subText && !switchingAudio ? (
          <div className="subtitle-overlay" aria-live="off">
            <span dangerouslySetInnerHTML={{ __html: subText.replace(/\n/g, '<br/>') }} />
          </div>
        ) : null}

        {!playing && !waiting && !switchingAudio ? (
          <button
            type="button"
            className="big-play-btn"
            aria-label="Воспроизвести"
            onClick={(e) => {
              e.currentTarget.blur();
              togglePlay();
            }}
          >
            <IconPlay />
          </button>
        ) : null}

        {waiting || switchingAudio ? (
          <div className="player-buffering" aria-label="Загрузка">
            <div className="spinner" />
            {switchingAudio ? <span>Переключение дорожки…</span> : null}
          </div>
        ) : null}

        {subLoading ? (
          <div className="subs-status">Субтитры загружаются…</div>
        ) : null}
        {subError ? (
          <div className="subs-status subs-error">{subError}</div>
        ) : null}

        {showHelp ? (
          <div className="help-panel" role="dialog" aria-label="Горячие клавиши">
            <div className="help-head">
              <strong>Горячие клавиши</strong>
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setShowHelp(false);
                }}
                aria-label="Закрыть"
              >
                ×
              </button>
            </div>
            <ul>
              <li><kbd>Space</kbd> / <kbd>K</kbd> — пауза / воспроизведение</li>
              <li><kbd>←</kbd> / <kbd>→</kbd> — назад / вперёд на 10 с</li>
              <li><kbd>Shift</kbd> + <kbd>←</kbd> / <kbd>→</kbd> — на 60 с</li>
              <li><kbd>↑</kbd> / <kbd>↓</kbd> — громкость</li>
              <li><kbd>M</kbd> — звук вкл/выкл</li>
              <li><kbd>F</kbd> — полный экран</li>
              <li><kbd>C</kbd> — субтитры вкл/выкл</li>
              <li><kbd>0</kbd>–<kbd>9</kbd> — переход к 0–90% фильма</li>
              <li><kbd>?</kbd> — эта справка</li>
            </ul>
          </div>
        ) : null}

        <div className="player-controls" onMouseMove={bumpControls}>
          <div
            className={`seek-bar${dragging != null ? ' dragging' : ''}`}
            onPointerDown={handleSeekPointerDown}
            onPointerMove={handleSeekPointerMove}
            onPointerUp={handleSeekPointerUp}
            onPointerCancel={() => setDragging(null)}
            role="slider"
            aria-label="Позиция воспроизведения"
            aria-valuemin={0}
            aria-valuemax={Math.round(totalDuration)}
            aria-valuenow={Math.round(shownTime)}
          >
            <div className="seek-track">
              <div className="seek-buffered" style={{ width: `${buffered * 100}%` }} />
              <div className="seek-played" style={{ width: `${playedRatio * 100}%` }} />
            </div>
            <div className="seek-thumb" style={{ left: `${playedRatio * 100}%` }} />
            {dragging != null ? (
              <div className="seek-tip" style={{ left: `${playedRatio * 100}%` }}>
                {formatTime(dragging)}
              </div>
            ) : null}
          </div>

          <div className="controls-row">
            <div className="controls-group">
              <button
                type="button"
                className="ctrl-btn"
                title="Назад на 10 с (←)"
                aria-label="Назад на 10 секунд"
                onClick={(e) => {
                  e.currentTarget.blur();
                  seekBy(-SKIP_STEP);
                }}
              >
                <IconSkip dir={-1} />
              </button>
              <button
                type="button"
                className="ctrl-btn ctrl-play"
                title={playing ? 'Пауза (Space)' : 'Воспроизвести (Space)'}
                aria-label={playing ? 'Пауза' : 'Воспроизвести'}
                onClick={(e) => {
                  e.currentTarget.blur();
                  togglePlay();
                }}
              >
                {playing ? <IconPause /> : <IconPlay />}
              </button>
              <button
                type="button"
                className="ctrl-btn"
                title="Вперёд на 10 с (→)"
                aria-label="Вперёд на 10 секунд"
                onClick={(e) => {
                  e.currentTarget.blur();
                  seekBy(SKIP_STEP);
                }}
              >
                <IconSkip dir={1} />
              </button>
              <span className="time-display">
                {formatTime(shownTime)} <span className="time-sep">/</span> {formatTime(totalDuration)}
              </span>
            </div>

            <div className="controls-group controls-right">
              {hasAudioChoice ? (
                <label className="select-wrap" title="Аудиодорожка">
                  <span className="select-label">Аудио</span>
                  <select
                    className="ctrl-select"
                    value={audioIndex ?? ''}
                    onChange={handleChangeAudio}
                    aria-label="Аудиодорожка"
                  >
                    {audios.map((a) => (
                      <option key={a.index} value={a.index}>{a.label}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              {subtitles.length ? (
                <label className="select-wrap" title="Субтитры">
                  <span className="select-label">Титры</span>
                  <select
                    className="ctrl-select"
                    value={selectedSub ?? ''}
                    onChange={handleChangeSub}
                    aria-label="Субтитры"
                  >
                    <option value="">Выкл</option>
                    {subtitles.map((s) => (
                      <option key={s.key} value={s.key}>{s.label}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="select-wrap" title="Скорость воспроизведения">
                <span className="select-label">Скорость</span>
                <select
                  className="ctrl-select ctrl-speed"
                  value={playbackRate}
                  onChange={handleChangeSpeed}
                  aria-label="Скорость воспроизведения"
                >
                  {SPEED_OPTIONS.map((rate) => (
                    <option key={rate} value={rate}>{rate}×</option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className="ctrl-btn"
                title={muted ? 'Включить звук (M)' : 'Выключить звук (M)'}
                aria-label={muted ? 'Включить звук' : 'Выключить звук'}
                onClick={(e) => {
                  e.currentTarget.blur();
                  toggleMute();
                }}
              >
                <IconVolume muted={muted} level={volumeLevel} />
              </button>
              <input
                type="range"
                className="volume-slider"
                min="0"
                max="1"
                step="0.05"
                value={volumeLevel}
                onChange={(e) => {
                  const v = videoRef.current;
                  if (!v) return;
                  const next = Number(e.target.value);
                  v.volume = next;
                  v.muted = next === 0;
                }}
                onMouseUp={(e) => e.currentTarget.blur()}
                onKeyUp={(e) => e.currentTarget.blur()}
                aria-label="Громкость"
              />
              <button
                type="button"
                className="ctrl-btn ctrl-help"
                title="Горячие клавиши (?)"
                aria-label="Горячие клавиши"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setShowHelp((prev) => !prev);
                }}
              >
                ?
              </button>
              <button
                type="button"
                className="ctrl-btn"
                title="Полный экран (F)"
                aria-label="Полный экран"
                onClick={(e) => {
                  e.currentTarget.blur();
                  toggleFullscreen();
                }}
              >
                <IconFullscreen exit={isFullscreen} />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="watch-meta">
        {play.file} · {formatSize(play.size)}
        {play.video?.width ? ` · ${play.video.width}×${play.video.height}` : ''}
      </div>
    </main>
  );
}

export default function WatchPage() {
  const { fileId } = useParams();
  return <Player key={fileId} fileId={fileId} />;
}
