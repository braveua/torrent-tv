# torrent-tv

Веб-каталог медиатеки `~/filesrv/torrent` в стиле Kodi: фильмы, сериалы,
постеры, описания, сезоны и эпизоды. Локальный запуск без nginx.

## Запуск

```bash
npm install
npm run build
npm start            # http://localhost:3000
```

При первом запуске сервер сам сканирует медиатеку и подтягивает метаданные
TMDB (до минуты). Повторные запуски используют кэш и обновляются в фоне.

Полезные команды:

```bash
npm run scan          # проверить парсер без сервера (список фильмов/сериалов)
PORT=3001 npm start   # другой порт
HOST=0.0.0.0 npm start # доступ из локальной сети
npm run dev -w web    # Vite dev-сервер (проксирует /api и /posters на :3000)
```

## Настройки (.env в корне проекта)

```
API_TOKEN=...   # TMDB v4 Read Access Token (используется)
API_KEY=...     # TMDB v3 API key (запасной вариант)
MEDIA_DIR=/mnt/filesrv/torrent
DATA_DIR=server/data
PORT=3000
```

`.env` в git не попадает.

## Данные

- `server/data/library.json` — собранный каталог (фильмы, сериалы, эпизоды).
- `server/data/tmdb-cache.json` — кэш метаданных TMDB (включая «не найдено»).
- `server/data/posters/` — постеры, бэкдропы и кадры эпизодов.
- `server/overrides.json` — ручные правки для спорных имён файлов/папок
  (`paths: { "<верхняя папка или путь>": { title, year, type, season } }`).

Чтобы перезапросить метаданные, удалите запись из `tmdb-cache.json` (или файл
целиком) и нажмите ↻ в интерфейсе / `POST /api/scan`.

## API

```
GET  /api/status
GET  /api/library
GET  /api/movies/:id
GET  /api/shows/:key
POST /api/scan
GET  /posters/:file
```

## Плеер

- `GET  /api/play/:fileId` — информация о файле (длительность, разрешение, дорожки).
- `GET  /api/hls/:fileId/index.m3u8` — VOD-плейлист HLS (сегменты по 6 с).
- `GET  /api/hls/:fileId/seg/:n.ts` — сегмент: ffmpeg перекодирует фрагмент в
  H.264/AAC (до 3 параллельных процессов).
- `GET  /api/stream/:fileId` — исходный файл с поддержкой Range.
- `GET/POST /api/progress/:fileId` — позиция просмотра (`progress.json`).

В интерфейсе: кнопка «▶ Смотреть» у фильма и у каждого эпизода, страница
`/watch/:fileId` (hls.js), сохранение позиции, продолжение с места остановки,
кнопка «Смотреть сначала». Позиция сохраняется на сервере.

## Дальше по плану

- Прогресс просмотра в интерфейсе («Продолжить просмотр», отметки у эпизодов).
- Автопереход к следующему эпизоду.
- Деплой на `filesrv` (Docker + nginx).
