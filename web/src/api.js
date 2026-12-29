/** Клиент API каталога. */
export async function apiGet(path) {
  const res = await fetch(path);
  if (res.status === 503) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.error || 'Библиотека ещё сканируется');
    err.status = 503;
    throw err;
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Ошибка запроса (${res.status})`);
  }
  return res.json();
}

export async function triggerScan() {
  const res = await fetch('/api/scan', { method: 'POST' });
  if (!res.ok) throw new Error('Не удалось запустить скан');
  return res.json();
}

export function formatSize(bytes) {
  if (!bytes) return '';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} ГБ`;
  const mb = bytes / 1024 ** 2;
  return `${mb.toFixed(0)} МБ`;
}

export function formatRuntime(minutes) {
  if (!minutes) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} мин`;
  return m ? `${h} ч ${m} мин` : `${h} ч`;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Дополнительное название для карточки: оригинальное (если латиница) или локальное. */
export function secondaryTitle(item) {
  if (
    item.originalTitle
    && item.originalTitle !== item.title
    && /[A-Za-z]/.test(item.originalTitle)
  ) {
    return item.originalTitle;
  }
  if (item.localTitle && item.localTitle !== item.title) return item.localTitle;
  return null;
}
