import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiGet, formatSize, pad2, secondaryTitle } from '../api.js';

export default function ShowPage() {
  const { key } = useParams();
  const [show, setShow] = useState(null);
  const [error, setError] = useState(null);
  const [season, setSeason] = useState(null);

  useEffect(() => {
    let alive = true;
    setShow(null);
    setError(null);
    setSeason(null);
    apiGet(`/api/shows/${encodeURIComponent(key)}`)
      .then((data) => {
        if (!alive) return;
        setShow(data);
        const nums = Object.keys(data.seasonsData ?? {});
        setSeason(nums[0] ?? null);
      })
      .catch((err) => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [key]);

  if (error) {
    return (
      <main className="page">
        <div className="state-screen small">
          <p>{error}</p>
          <Link className="btn" to="/shows">К сериалам</Link>
        </div>
      </main>
    );
  }

  if (!show) {
    return (
      <main className="page">
        <div className="state-screen small"><div className="spinner" /></div>
      </main>
    );
  }

  const seasonNumbers = Object.keys(show.seasonsData ?? {});
  const episodes = season ? (show.seasonsData[season] ?? []) : [];
  const secondary = secondaryTitle(show);

  return (
    <main className="detail-page">
      <section className="detail">
        <div
          className="backdrop"
          style={show.backdrop ? { backgroundImage: `url(${show.backdrop})` } : undefined}
        />
        <div className="detail-content">
          <div className="detail-poster">
            {show.poster
              ? <img src={show.poster} alt={show.title} />
              : <div className="poster-fallback large">{show.title.slice(0, 1)}</div>}
          </div>
          <div className="detail-info">
            <div className="crumbs"><Link to="/shows">Сериалы</Link></div>
            <h1>{show.title}</h1>
            {secondary ? <div className="orig-title">{secondary}</div> : null}
            <div className="meta-row">
              {show.year ? <span>{show.year}</span> : null}
              <span>{seasonNumbers.length} {pluralSeasons(seasonNumbers.length)}</span>
              <span>{show.episodeCount} {pluralEpisodes(show.episodeCount)}</span>
              {show.rating ? <span className="rating-inline">★ {Number(show.rating).toFixed(1)}</span> : null}
              {show.needsAttention ? <span className="pill warn">Нужно проверить название</span> : null}
            </div>
            {show.genres?.length > 0 ? (
              <div className="chips">
                {show.genres.map((g) => <span className="chip" key={g}>{g}</span>)}
              </div>
            ) : null}
            {show.overview ? <p className="overview">{show.overview}</p> : null}
            {show.metaMissing ? <p className="muted">Метаданные не найдены в TMDB.</p> : null}
          </div>
        </div>
      </section>

      <section className="episodes-section">
        <div className="seasons-tabs">
          {seasonNumbers.map((s) => (
            <button
              key={s}
              type="button"
              className={s === season ? 'active' : ''}
              onClick={() => setSeason(s)}
            >
              Сезон {s}
            </button>
          ))}
        </div>
        <div className="episodes">
          {episodes.map((ep) => (
            <article className="episode" key={ep.id}>
              <div className="ep-still">
                {ep.still
                  ? <img src={ep.still} alt="" loading="lazy" />
                  : <span>{pad2(Number(season))}×{pad2(ep.episode)}</span>}
              </div>
              <div className="ep-body">
                <div className="ep-top">
                  <div className="ep-head">
                    <span className="ep-num">S{pad2(Number(season))}E{pad2(ep.episode)}</span>
                    <h3>{ep.title}</h3>
                  </div>
                  <Link className="ep-play" to={`/watch/${ep.id}`}>
                    <span className="play-icon">▶</span> Смотреть
                  </Link>
                </div>
                {ep.overview ? <p className="ep-overview">{ep.overview}</p> : null}
                <div className="ep-file">{ep.file} · {formatSize(ep.size)}</div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}

function pluralSeasons(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'сезон';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'сезона';
  return 'сезонов';
}

function pluralEpisodes(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'эпизод';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'эпизода';
  return 'эпизодов';
}
