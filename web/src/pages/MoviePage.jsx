import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiGet, formatRuntime, formatSize, secondaryTitle } from '../api.js';

export default function MoviePage() {
  const { id } = useParams();
  const [movie, setMovie] = useState(null);
  const [error, setError] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);

  useEffect(() => {
    let alive = true;
    setMovie(null);
    setError(null);
    setSelectedFile(null);
    apiGet(`/api/movies/${encodeURIComponent(id)}`)
      .then((data) => { if (alive) setMovie(data); })
      .catch((err) => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [id]);

  if (error) {
    return (
      <main className="page">
        <div className="state-screen small">
          <p>{error}</p>
          <Link className="btn" to="/">К фильмам</Link>
        </div>
      </main>
    );
  }

  if (!movie) {
    return (
      <main className="page">
        <div className="state-screen small"><div className="spinner" /></div>
      </main>
    );
  }

  const secondary = secondaryTitle(movie);
  const files = movie.files?.length
    ? movie.files
    : [{ id: movie.id, file: movie.file, size: movie.size }];
  const filesCount = files.length;
  const activeFile = files.find((f) => f.id === selectedFile)
    ?? [...files].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];

  return (
    <main className="detail">
      <div
        className="backdrop"
        style={movie.backdrop ? { backgroundImage: `url(${movie.backdrop})` } : undefined}
      />
      <div className="detail-content">
        <div className="detail-poster">
          {movie.poster
            ? <img src={movie.poster} alt={movie.title} />
            : <div className="poster-fallback large">{movie.title.slice(0, 1)}</div>}
        </div>
        <div className="detail-info">
          <div className="crumbs"><Link to="/">Фильмы</Link></div>
          <h1>{movie.title}</h1>
          {secondary ? <div className="orig-title">{secondary}</div> : null}
          <div className="meta-row">
            {movie.year ? <span>{movie.year}</span> : null}
            {movie.runtime ? <span>{formatRuntime(movie.runtime)}</span> : null}
            {movie.rating ? <span className="rating-inline">★ {Number(movie.rating).toFixed(1)}</span> : null}
            {movie.part ? <span className="pill">{movie.part}</span> : null}
          </div>
          {movie.genres?.length > 0 ? (
            <div className="chips">
              {movie.genres.map((g) => <span className="chip" key={g}>{g}</span>)}
            </div>
          ) : null}
          {movie.overview ? <p className="overview">{movie.overview}</p> : null}
          {movie.metaMissing ? <p className="muted">Метаданные не найдены в TMDB.</p> : null}
          <div className="watch-actions">
            <Link className="btn-play" to={`/watch/${activeFile.id}`}>
              <span className="play-icon">▶</span> Смотреть
            </Link>
            {files.length > 1 ? (
              <select
                className="file-select"
                value={activeFile.id}
                onChange={(e) => setSelectedFile(e.target.value)}
                aria-label="Выбор файла"
              >
                {files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.file.split('/').pop()} — {formatSize(f.size)}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="file-line">
            {movie.file} · {formatSize(movie.size)}
            {filesCount > 1 ? ` · ещё файлов: ${filesCount - 1}` : ''}
          </div>
        </div>
      </div>
    </main>
  );
}
