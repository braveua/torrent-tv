import { useSearchParams } from 'react-router-dom';
import PosterCard from '../components/PosterCard.jsx';

function matches(item, query) {
  const haystack = [item.title, item.localTitle, item.originalTitle]
    .filter(Boolean)
    .map((s) => s.toLowerCase());
  return haystack.some((s) => s.includes(query));
}

export default function SearchPage({ lib }) {
  const [params] = useSearchParams();
  const query = (params.get('q') || '').trim();
  const norm = query.toLowerCase();
  const movies = norm ? lib.movies.filter((m) => matches(m, norm)) : [];
  const shows = norm ? lib.shows.filter((s) => matches(s, norm)) : [];
  const total = movies.length + shows.length;

  return (
    <main className="page">
      <div className="page-head">
        <h1>Поиск</h1>
        {norm ? <span className="count">«{query}» — {total}</span> : null}
      </div>
      {!norm ? (
        <p className="muted">Введите название в строке поиска сверху.</p>
      ) : total === 0 ? (
        <p className="muted">Ничего не найдено.</p>
      ) : (
        <>
          {movies.length > 0 ? (
            <section className="search-section">
              <h2>Фильмы</h2>
              <div className="grid">
                {movies.map((m) => <PosterCard key={m.id} item={m} />)}
              </div>
            </section>
          ) : null}
          {shows.length > 0 ? (
            <section className="search-section">
              <h2>Сериалы</h2>
              <div className="grid">
                {shows.map((s) => <PosterCard key={s.key} item={s} />)}
              </div>
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}
