import { Link } from 'react-router-dom';
import { secondaryTitle } from '../api.js';

function tone(item) {
  const s = String(item.id ?? item.key ?? item.title ?? 'x');
  let n = 0;
  for (let i = 0; i < s.length; i += 1) n = (n + s.charCodeAt(i)) % 5;
  return `tone-${n}`;
}

export default function PosterCard({ item }) {
  const to = item.kind === 'movie' ? `/movie/${item.id}` : `/show/${item.key}`;
  const seasonList = item.seasons ?? [];
  const badge = item.kind === 'show' && seasonList.length
    ? (seasonList.length > 1 ? `S${seasonList[0]}–${seasonList[seasonList.length - 1]}` : `S${seasonList[0]}`)
    : null;
  const partLabel = item.part ? ` · ${item.part}` : '';
  const secondary = secondaryTitle(item);

  return (
    <Link className="card" to={to} title={item.title}>
      <div className="card-poster">
        {item.poster ? (
          <img src={item.poster} alt="" loading="lazy" />
        ) : (
          <div className={`poster-fallback ${tone(item)}`}>
            {(item.title || '?').slice(0, 1).toUpperCase()}
          </div>
        )}
        {item.rating ? <span className="rating">★ {Number(item.rating).toFixed(1)}</span> : null}
        {badge ? <span className="badge">{badge}</span> : null}
      </div>
      <div className="card-info">
        <div className="card-title">{item.title}</div>
        <div className="card-sub">
          {item.year ? <span>{item.year}{partLabel}</span> : (item.part ? <span>{item.part}</span> : null)}
          {secondary ? <span className="orig">{secondary}</span> : null}
        </div>
      </div>
    </Link>
  );
}
