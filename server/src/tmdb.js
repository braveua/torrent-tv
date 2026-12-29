/** Клиент TMDB API: поиск, детали, постеры. */
const API_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p';

function norm(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

function pickBest(results, query) {
  const q = norm(query);
  let best = null;
  let bestScore = -1;
  for (const item of results) {
    const names = [item.title, item.name, item.original_title, item.original_name]
      .filter(Boolean)
      .map(norm);
    let score = 0;
    for (const name of names) {
      if (name === q) score = Math.max(score, 3);
      else if (name.startsWith(q) || q.startsWith(name)) score = Math.max(score, 2);
      else if (name.includes(q) || q.includes(name)) score = Math.max(score, 1);
    }
    const total = score * 100 + Math.min(Number(item.popularity) || 0, 99);
    if (total > bestScore) {
      bestScore = total;
      best = item;
    }
  }
  return best;
}

export class TmdbClient {
  constructor({ token, apiKey }) {
    this.token = token || '';
    this.apiKey = apiKey || '';
  }

  get enabled() {
    return Boolean(this.token || this.apiKey);
  }

  async get(path, params = {}) {
    const url = new URL(API_BASE + path);
    if (!this.token && this.apiKey) url.searchParams.set('api_key', this.apiKey);
    if (!url.searchParams.has('language')) url.searchParams.set('language', 'ru-RU');
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const headers = { accept: 'application/json' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`TMDB ${res.status} ${path}`);
    return res.json();
  }

  /** Поиск фильма или сериала; при неудаче пробует без года и без BBC. */
  async search(type, query, year) {
    const queries = [query];
    if (/^bbc\s+/i.test(query)) queries.push(query.replace(/^bbc\s+/i, ''));
    const yearParam = type === 'movie' ? 'year' : 'first_air_date_year';
    const path = type === 'movie' ? '/search/movie' : '/search/tv';

    for (const q of queries) {
      // Для латиницы ищем в en-US (там английские названия, по которым идут
      // имена файлов), для кириллицы — в ru-RU. Детали всегда берём в ru-RU.
      const lang = /[а-яё]/i.test(q) ? 'ru-RU' : 'en-US';
      const attempts = year ? [year, null] : [null];
      for (const y of attempts) {
        const params = { query: q, include_adult: 'false', language: lang };
        if (y) params[yearParam] = y;
        const data = await this.get(path, params);
        const results = data.results ?? [];
        if (results.length) return pickBest(results, query);
      }
    }
    return null;
  }

  async details(type, id) {
    return this.get(`/${type}/${id}`);
  }

  async season(tvId, seasonNumber) {
    return this.get(`/tv/${tvId}/season/${seasonNumber}`);
  }
}

export function imageUrl(remotePath, size) {
  if (!remotePath) return null;
  return `${IMG_BASE}/${size}${remotePath}`;
}
