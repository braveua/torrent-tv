import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { apiGet, triggerScan } from './api.js';
import CatalogPage from './pages/CatalogPage.jsx';
import MoviePage from './pages/MoviePage.jsx';
import SearchPage from './pages/SearchPage.jsx';
import ShowPage from './pages/ShowPage.jsx';
import WatchPage from './pages/WatchPage.jsx';

function TopBar({ onRescan, scanning }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (location.pathname === '/search') {
      const q = new URLSearchParams(location.search).get('q') || '';
      setQuery(q);
    }
  }, [location.pathname, location.search]);

  function submit(e) {
    e.preventDefault();
    const q = query.trim();
    if (q) navigate(`/search?q=${encodeURIComponent(q)}`);
  }

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link to="/" className="brand">
          <span className="brand-dot" />
          Медиатека
        </Link>
        <nav className="nav">
          <NavLink to="/" end>Фильмы</NavLink>
          <NavLink to="/shows">Сериалы</NavLink>
        </nav>
        <form className="search" onSubmit={submit}>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск по каталогу…"
            aria-label="Поиск"
          />
        </form>
        <button
          type="button"
          className={`rescan ${scanning ? 'is-scanning' : ''}`}
          onClick={onRescan}
          disabled={scanning}
          title="Пересканировать медиатеку"
          aria-label="Пересканировать медиатеку"
        >
          ↻
        </button>
      </div>
    </header>
  );
}

function NotFound() {
  return (
    <main className="page">
      <div className="state-screen small">
        <p>Страница не найдена.</p>
        <Link className="btn" to="/">На главную</Link>
      </div>
    </main>
  );
}

export default function App() {
  const [lib, setLib] = useState(null);
  const [error, setError] = useState(null);
  const [scanning, setScanning] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await apiGet('/api/library');
      setLib(data);
      setError(null);
      return true;
    } catch (err) {
      if (err.status === 503) return false;
      setError(err.message);
      return true;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let timer;
    async function poll() {
      const done = await load();
      if (!done && alive) timer = setTimeout(poll, 2000);
    }
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [load]);

  async function rescan() {
    setScanning(true);
    try {
      await triggerScan();
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setScanning(false);
    }
  }

  if (!lib) {
    return (
      <div className="app">
        <header className="topbar">
          <div className="topbar-inner">
            <Link to="/" className="brand"><span className="brand-dot" />Медиатека</Link>
          </div>
        </header>
        <div className="state-screen">
          {error ? (
            <>
              <p>{error}</p>
              <button type="button" className="btn" onClick={() => window.location.reload()}>Повторить</button>
            </>
          ) : (
            <>
              <div className="spinner" />
              <p>Сканирую медиатеку…</p>
              <p className="muted">Первый скан с TMDB может занять до минуты</p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar onRescan={rescan} scanning={scanning} />
      <Routes>
        <Route path="/" element={<CatalogPage items={lib.movies} kind="movie" />} />
        <Route path="/shows" element={<CatalogPage items={lib.shows} kind="show" />} />
        <Route path="/movie/:id" element={<MoviePage />} />
        <Route path="/show/:key" element={<ShowPage />} />
        <Route path="/watch/:fileId" element={<WatchPage />} />
        <Route path="/search" element={<SearchPage lib={lib} />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
