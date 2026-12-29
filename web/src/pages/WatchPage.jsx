import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiGet, formatSize } from '../api.js';

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function Player({ fileId }) {
  const videoRef = useRef(null);
  const wantedResumeRef = useRef(0);
  const lastSaveRef = useRef(0);
  const [play, setPlay] = useState(null);
  const [error, setError] = useState(null);
  const [resumeFrom, setResumeFrom] = useState(null);

  function postProgress(position, duration) {
    if (!Number.isFinite(position) || position < 0) return;
    fetch(`/api/progress/${encodeURIComponent(fileId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        position,
        duration: Number.isFinite(duration) ? duration : 0,
      }),
      keepalive: true,
    }).catch(() => {});
  }

  function saveProgress(force = false) {
    const v = videoRef.current;
    if (!v) return;
    const now = Date.now();
    if (!force && now - lastSaveRef.current < 5000) return;
    if (!Number.isFinite(v.currentTime) || v.currentTime < 1) return;
    if (!Number.isFinite(v.duration) || v.duration <= 0) return;
    lastSaveRef.current = now;
    postProgress(v.currentTime, v.duration);
  }

  useEffect(() => {
    let alive = true;
    setPlay(null);
    setError(null);
    setResumeFrom(null);
    wantedResumeRef.current = 0;
    lastSaveRef.current = 0;

    async function load() {
      try {
        const [info, progress] = await Promise.all([
          apiGet(`/api/play/${encodeURIComponent(fileId)}`),
          apiGet(`/api/progress/${encodeURIComponent(fileId)}`).catch(() => null),
        ]);
        if (!alive) return;
        if (progress && progress.position > 15) {
          const total = progress.duration || info.duration;
          if (!total || progress.position < total - 30) {
            wantedResumeRef.current = progress.position;
          }
        }
        setPlay(info);
      } catch (err) {
        if (alive) setError(err.message);
      }
    }
    load();

    return () => {
      alive = false;
      const v = videoRef.current;
      if (v && Number.isFinite(v.currentTime) && v.currentTime > 1
        && Number.isFinite(v.duration) && v.duration > 0) {
        postProgress(v.currentTime, v.duration);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);

  useEffect(() => {
    if (!play) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    let hls = null;
    let networkRetries = 0;
    let mediaRecoveries = 0;

    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        backBufferLength: 30,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
      });
      hls.loadSource(play.hlsUrl);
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
      video.src = play.hlsUrl;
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
  }, [play]);

  function handleLoadedMetadata() {
    const v = videoRef.current;
    if (!v) return;
    const pos = wantedResumeRef.current;
    if (pos > 15 && Number.isFinite(v.duration) && pos < v.duration - 30) {
      v.currentTime = pos;
      setResumeFrom(pos);
    }
  }

  function handleTimeUpdate() {
    saveProgress(false);
  }

  function handlePause() {
    saveProgress(true);
  }

  function handleEnded() {
    postProgress(0, videoRef.current?.duration ?? 0);
    setResumeFrom(null);
  }

  function startOver() {
    const v = videoRef.current;
    if (v) v.currentTime = 0;
    wantedResumeRef.current = 0;
    setResumeFrom(null);
    postProgress(0, v?.duration ?? 0);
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

      <div className="player-wrap">
        <video
          ref={videoRef}
          className="player-video"
          controls
          autoPlay
          playsInline
          poster={play.backdrop || play.poster || undefined}
          onLoadedMetadata={handleLoadedMetadata}
          onTimeUpdate={handleTimeUpdate}
          onPause={handlePause}
          onEnded={handleEnded}
        />
        {resumeFrom && resumeFrom > 15 ? (
          <div className="resume-toast">
            <span>Продолжаем с {formatTime(resumeFrom)}</span>
            <button type="button" onClick={startOver}>Смотреть сначала</button>
            <button type="button" className="toast-close" onClick={() => setResumeFrom(null)} aria-label="Закрыть">×</button>
          </div>
        ) : null}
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
