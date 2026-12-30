# API медиатеки

HTTP API каталога медиатеки: фильмы, сериалы, эпизоды, HLS-транскодинг с
выбором аудиодорожки, субтитры (внешние и встроенные), прямой поток файла с
поддержкой Range и сохранение прогресса просмотра.

- Базовый URL: `http://media.brave.home` (локально — `http://localhost:3000`).
- Интерактивная документация (Swagger UI): [`/api/docs`](http://media.brave.home/api/docs).
- Спецификация OpenAPI 3: [`/api/openapi.yaml`](http://media.brave.home/api/openapi.yaml),
  исходник — `docs/openapi.yaml`.

## Общие сведения

- Тела ответов, кроме HLS, потока файла и субтитров, — JSON в UTF-8.
- Ошибки возвращаются в виде `{ "error": "текст" }` с кодами:
  - `400` — некорректный запрос;
  - `404` — объект, файл, аудиодорожка или субтитр не найдены;
  - `416` — некорректный или выходящий за пределы файла `Range`;
  - `422` — не удалось прочитать видео или определить длительность;
  - `500` — внутренняя ошибка (например, при скане);
  - `503` — библиотека ещё не просканирована.
- Идентификаторы:
  - `id` фильма — `mv-…`, `key` сериала — 12 hex-символов;
  - `fileId` для плеера — `id` фильма (или файла из его `files[]`) либо `id`
    эпизода (`ep-…`).
- Время в `duration` (плеер), HLS и субтитрах — в секундах (число с плавающей
  точкой); в прогрессе — целые секунды; даты — ISO 8601.
- HLS-сегменты, исходный поток и NDJSON субтитров идут потоком: за nginx для
  них обязателен `proxy_buffering off` (в конфиге сайта уже включено).

## Каталог

### `GET /api/status`

Состояние сервера и библиотеки.

```bash
curl http://media.brave.home/api/status
```

```json
{
  "scanning": false,
  "scannedAt": "2026-12-29T04:21:50.877Z",
  "enrichedAt": "2026-12-29T04:21:50.880Z",
  "counts": { "movies": 10, "shows": 31, "episodes": 746, "metaMissing": 0 }
}
```

`counts` и даты равны `null`, пока библиотека ни разу не собиралась.

### `GET /api/library`

Каталог карточками (без подробных описаний и списков файлов).

```bash
curl http://media.brave.home/api/library
```

```json
{
  "scannedAt": "2026-12-29T04:21:50.877Z",
  "enrichedAt": "2026-12-29T04:21:50.880Z",
  "counts": { "movies": 10, "shows": 31, "episodes": 746, "metaMissing": 0 },
  "issues": [],
  "movies": [
    {
      "id": "mv-87ab1efd7ad2",
      "kind": "movie",
      "title": "Анна",
      "localTitle": "Anna",
      "originalTitle": "Anna",
      "year": 2019,
      "poster": "/posters/movie-484641-poster.jpg",
      "rating": 6.7,
      "genres": ["боевик", "приключения", "триллер"],
      "part": null,
      "metaMissing": false,
      "size": 4805433578,
      "filesCount": 1
    }
  ],
  "shows": [
    {
      "key": "50b236a6ec5f",
      "kind": "show",
      "title": "Белый лотос",
      "localTitle": "The White Lotus",
      "originalTitle": "The White Lotus",
      "year": 2021,
      "poster": "/posters/tv-111803-poster.jpg",
      "rating": 7.6,
      "genres": ["комедия", "драма", "детектив"],
      "seasons": [3],
      "episodeCount": 8,
      "needsAttention": false,
      "metaMissing": false
    }
  ]
}
```

- `issues[]` — проблемные файлы: `{ "file": "относительный/путь", "reason": "…" }`.
- Если библиотека ещё не готова: `503` и `{ "scanning": true, "error": "…" }`.

### `GET /api/movies/{id}`

Подробная карточка фильма: поля карточки из `/api/library` плюс `file`,
`files[]`, `backdrop`, `overview`, `runtime` (минуты). `files[]` — файлы
релизов, объединённых в одну карточку: `{ id, file, size, part }`.

```bash
curl http://media.brave.home/api/movies/mv-87ab1efd7ad2
```

`404`, если фильм не найден.

### `GET /api/shows/{key}`

Подробная карточка сериала: поля карточки из `/api/library` плюс `backdrop`,
`overview` и `seasonsData` — объект, где ключ — номер сезона, значение — массив
эпизодов:

```json
{
  "id": "ep-f9740852502f",
  "file": "The.White.Lotus.S03.WEB-DLRip.LF/The.White.Lotus.S03E01.WEB-DLRip.RGzsRutracker.avi",
  "episode": 1,
  "titleLocal": "WEB-DLRip RGzsRutracker",
  "size": 910471168,
  "mtime": 1744490857660,
  "title": "Те же духи, новое обличье",
  "overview": "В «Белый лотос» прибывает новая группа гостей…",
  "still": "/posters/tv-111803-s03e01.jpg"
}
```

`404`, если сериал не найден.

### `POST /api/scan`

Пересканировать `MEDIA_DIR` и пересобрать `library.json`. Запрос ждёт окончания
скана; если скан уже идёт, возвращается его результат. Кэши TMDB, постеров,
probe и прогресс при этом сохраняются.

```bash
curl -X POST http://media.brave.home/api/scan
```

```json
{
  "ok": true,
  "scannedAt": "2026-12-30T02:18:01.938Z",
  "counts": { "movies": 10, "shows": 31, "episodes": 746, "metaMissing": 0 },
  "issues": []
}
```

## Плеер

### `GET /api/play/{fileId}`

Информация о файле для плеера: метаданные ffprobe, аудиодорожки, субтитры и
ссылки для воспроизведения.

```bash
curl http://media.brave.home/api/play/ep-a14d92f7db6e
```

```json
{
  "id": "ep-a14d92f7db6e",
  "kind": "episode",
  "kindLabel": "Сериал",
  "title": "Игра Престолов",
  "subtitle": "Сезон 1 · Эпизод 1 · Зима близко",
  "backUrl": "/show/88d0ca07a64f",
  "poster": "/posters/tv-1399-poster.jpg",
  "backdrop": "/posters/tv-1399-backdrop.jpg",
  "file": "Game.of.Thrones.../GOT.S01/GOT.S01E01.BDRip.1080p.mkv",
  "size": 5598286865,
  "duration": 3697.184,
  "video": { "codec": "h264", "width": 1920, "height": 1080, "pixFmt": "yuv420p" },
  "audios": [
    {
      "index": 1,
      "codec": "ac3",
      "channels": 6,
      "language": "rus",
      "title": "LostFilm",
      "label": "Русский · LostFilm"
    }
  ],
  "audioTracks": [ … ],
  "subtitles": [
    {
      "key": "s8",
      "kind": "embedded",
      "streamIndex": 8,
      "codec": "subrip",
      "language": "eng",
      "title": null,
      "forced": false,
      "default": false,
      "label": "English"
    },
    {
      "key": "e1",
      "kind": "external",
      "path": "The.White.Lotus.S03.../Rus/The.White.Lotus.S03E01...rus.srt",
      "codec": "srt",
      "language": "ru",
      "title": null,
      "forced": false,
      "default": false,
      "label": "Русский (внешние)"
    }
  ],
  "hlsUrl": "/api/hls/ep-a14d92f7db6e/index.m3u8",
  "streamUrl": "/api/stream/ep-a14d92f7db6e"
}
```

- `kind` — `movie` или `episode`; `duration` — секунды.
- `audios[]` — аудиодорожки: `index` — индекс потока в файле (используется в
  URL `/api/hls/.../a/{audio}/...`), `label` — готовая подпись для интерфейса.
  Поле `audioTracks` — устаревший дубликат `audios`.
- `subtitles[]` — встроенные (`kind: "embedded"`, есть `streamIndex`) и внешние
  (`kind: "external"`, есть `path`); `key` используется в `/api/subs/...`.
- `hlsUrl` — плейлист с первой аудиодорожкой; `streamUrl` — исходный файл.
- `404` — файл не найден в библиотеке; `422` — ffprobe не смог прочитать файл
  или не определил длительность.

### HLS

- `GET /api/hls/{fileId}/index.m3u8` — VOD-плейлист с первой аудиодорожкой.
- `GET /api/hls/{fileId}/a/{audio}/index.m3u8` — плейлист с выбранной
  аудиодорожкой; `audio` — значение `audios[].index`.
- `GET /api/hls/{fileId}/seg/{segment}` и
  `GET /api/hls/{fileId}/a/{audio}/seg/{segment}` — сегменты MPEG-TS
  (`video/mp2t`).

Плейлист (`application/vnd.apple.mpegurl`):

```
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-TARGETDURATION:7
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:6.000000,
seg/0.ts
#EXTINF:6.000000,
seg/1.ts
#EXT-X-ENDLIST
```

- Сегменты по 6 секунд, нумерация с `0`; `segment` можно указывать как `12` или
  `12.ts`. Последний сегмент может быть короче.
- Каждый сегмент перекодируется ffmpeg в H.264/AAC (stereo, 48 кГц,
  `-maxrate 6M`); одновременно выполняется не более `MAX_SEGMENTS` процессов.
- Ссылки в плейлисте относительные (`seg/N.ts`) и разрешаются относительно
  каталога плейлиста, поэтому `/a/{audio}/index.m3u8` тянет сегменты из
  `/a/{audio}/seg/N.ts`.
- `404` — неверный сегмент, файл или аудиодорожка не найдена, сегмент за
  пределами видео; `422` — не удалось прочитать видео.

```bash
curl http://media.brave.home/api/hls/ep-a14d92f7db6e/a/2/index.m3u8
curl -o seg100.ts http://media.brave.home/api/hls/ep-a14d92f7db6e/a/2/seg/100.ts
```

### `GET /api/subs/{fileId}/{key}?from={сек}`

Субтитры потоком NDJSON (`application/x-ndjson`). `key` — из
`/api/play` → `subtitles[].key`. `from` — стартовая позиция в секундах
(необязательный, по умолчанию `0`).

```bash
curl 'http://media.brave.home/api/subs/ep-a14d92f7db6e/s8?from=600'
```

```
{"start":602.186,"end":605.523,"text":"Fine work, as always.\nWell done."}
{"start":605.648,"end":607.316,"text":"Thank you."}
{"done":true}
```

- Каждая строка — JSON-объект `{ start, end, text }`: время в секундах от
  начала файла (абсолютное, независимо от `from`).
- `text` может содержать `\n` (перенос строки); разрешена только разметка
  `<i>`, `<b>`, `<u>`, остальные теги экранированы.
- Последняя строка — `{"done":true}`. При ошибке во время потока может прийти
  `{"error":"Не удалось загрузить субтитры"}`.
- Внешние `.srt/.ass/.ssa/.vtt` (включая cp1251 и подпапки `Rus/Eng`)
  конвертируются сразу; встроенные дорожки MKV читаются ffmpeg с позиции
  `from`. После полного прохода результат кэшируется в `server/data/subs/`,
  и запрос с `from` не раньше начала кэша отдаётся мгновенно.
- Если клиент закрыл соединение, ffmpeg останавливается.
- `404` — файл или дорожка не найдены; `422` — не удалось прочитать видео.

### `GET /api/stream/{fileId}`

Прямая отдача исходного файла с поддержкой `Range` (для скачивания и
совместимых плееров).

```bash
curl -H 'Range: bytes=0-1048575' -o part.bin http://media.brave.home/api/stream/ep-a14d92f7db6e
```

- `200` — файл целиком; `206` — запрошенный диапазон (`Content-Range:
  bytes start-end/size`).
- Заголовки: `Accept-Ranges: bytes`, `Content-Length`, `Content-Disposition:
  inline`, `Content-Type` по расширению (`.mkv`, `.mp4`, `.m4v`, `.mov`,
  `.webm`, `.avi`, `.ts`, иначе `application/octet-stream`).
- Поддерживаются формы `bytes=START-END`, `bytes=START-`, `bytes=-SUFFIX`.
- `404` — файл не найден в библиотеке или отсутствует на диске; `416` —
  некорректный/выходящий за пределы `Range` (с `Content-Range: bytes */size`).

## Прогресс

### `GET /api/progress/{fileId}`

```bash
curl http://media.brave.home/api/progress/ep-a14d92f7db6e
```

```json
{ "position": 874, "duration": 1247, "updatedAt": "2026-12-29T04:08:47.800Z" }
```

Если записи нет — `{ "position": 0, "duration": 0, "updatedAt": null }`.

### `POST /api/progress/{fileId}`

Тело запроса — JSON `{ "position": 874, "duration": 1247 }`. `position`
обязательна, неотрицательна; `duration` необязательна. Значения сохраняются
округлёнными до секунд.

```bash
curl -X POST -H 'Content-Type: application/json' \
  -d '{"position":874,"duration":1247}' \
  http://media.brave.home/api/progress/ep-a14d92f7db6e
```

```json
{ "ok": true }
```

`400` — некорректная позиция. Данные хранятся в `server/data/progress.json`.

## Статика и страницы

- `GET /` — SPA-каталог; `/movie/{id}`, `/show/{key}`, `/watch/{fileId}` —
  страницы SPA (любой неизвестный путь не из `/api/`, `/posters/`, `/assets/`
  отдаёт `index.html`).
- `GET /posters/{file}` — постеры, бэкдропы и кадры из `server/data/posters/`.
- `GET /assets/{file}` — собранные JS/CSS.
- `GET /favicon.svg`, `/favicon.ico`, `/favicon-*.png`,
  `/apple-touch-icon.png`, `/site.webmanifest` — иконки.

## Пример сценария воспроизведения

1. `GET /api/play/{fileId}` → `duration`, `audios[]`, `subtitles[]`.
2. Открыть HLS-плеер (hls.js) на `hlsUrl`; для смены аудио —
   `/api/hls/{fileId}/a/{audios[i].index}/index.m3u8`.
3. При выборе субтитров — поток `GET /api/subs/{fileId}/{key}?from={текущая
   позиция}` и накопление реплик на клиенте.
4. Периодически `POST /api/progress/{fileId}`; при следующем открытии —
   `GET /api/progress/{fileId}` и старт с сохранённой позиции.
