import PosterCard from '../components/PosterCard.jsx';

export default function CatalogPage({ items, kind }) {
  const title = kind === 'movie' ? 'Фильмы' : 'Сериалы';
  const emptyText = kind === 'movie'
    ? 'Видеофайлы фильмов не найдены.'
    : 'Сериалы не найдены.';

  return (
    <main className="page">
      <div className="page-head">
        <h1>{title}</h1>
        <span className="count">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <p className="muted">{emptyText}</p>
      ) : (
        <div className="grid">
          {items.map((item) => (
            <PosterCard key={item.kind === 'movie' ? item.id : item.key} item={item} />
          ))}
        </div>
      )}
    </main>
  );
}
