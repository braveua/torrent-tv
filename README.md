# torrent-tv

Веб-каталог медиатеки `~/filesrv/torrent` в стиле Kodi: фильмы, сериалы,
постеры, описания, сезоны и эпизоды. Запускается локально или на текущей
машине за nginx (`http://media.brave.home`).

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

## Доступ через nginx и автозапуск

На текущей машине приложение слушает `127.0.0.1:3000`, nginx проксирует на
него домены `http://media.brave.home` и `http://media.brave` (записи в
`/etc/hosts` или DNS). Конфиг `/etc/nginx/sites-available/media.brave`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name media.brave.home media.brave;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;          # HLS и NDJSON субтитров идут потоком
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

Автозапуск — user-сервис systemd `~/.config/systemd/user/torrent-tv.service`:

```ini
[Unit]
Description=torrent-tv media catalog
After=network.target
RequiresMountsFor=/mnt/filesrv/torrent

[Service]
Type=simple
WorkingDirectory=/home/brave/projects/opencode/kodi
ExecStart=/home/brave/.nvm/versions/node/v26.15.0/bin/node /home/brave/projects/opencode/kodi/server/src/index.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

Управление: `systemctl --user status torrent-tv`, `systemctl --user restart torrent-tv`.
После обновления кода: `npm run build && systemctl --user restart torrent-tv`.

## Настройки (.env в корне проекта)

```
API_TOKEN=...   # TMDB v4 Read Access Token (используется)
API_KEY=...     # TMDB v3 API key (запасной вариант)
MEDIA_DIR=/mnt/filesrv/torrent
DATA_DIR=server/data
PORT=3000
HOST=127.0.0.1
MAX_SEGMENTS=3        # одновременных ffmpeg-сегментов (меньше на слабом CPU)
```

`.env` в git не попадает.

## Данные

- `server/data/library.json` — собранный каталог (фильмы, сериалы, эпизоды).
- `server/data/tmdb-cache.json` — кэш метаданных TMDB (включая «не найдено»).
- `server/data/posters/` — постеры, бэкдропы и кадры эпизодов.
- `server/data/subs/` — кэш сконвертированных субтитров (JSON с cues).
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

- `GET  /api/play/:fileId` — информация о файле (длительность, разрешение,
  аудиодорожки `audios[]` и субтитры `subtitles[]`: встроенные и внешние).
- `GET  /api/hls/:fileId/index.m3u8` — VOD-плейлист HLS (первая аудиодорожка).
- `GET  /api/hls/:fileId/a/:audio/index.m3u8` — плейлист с выбранной
  аудиодорожкой (`audio` — индекс потока ffprobe из `audios[].index`).
- `GET  /api/hls/:fileId/seg/:n.ts` и
  `GET  /api/hls/:fileId/a/:audio/seg/:n.ts` — сегмент: ffmpeg перекодирует
  фрагмент в H.264/AAC (до 3 параллельных процессов).
- `GET  /api/subs/:fileId/:key?from=сек` — субтитры в NDJSON
  (`{start,end,text}` построчно, в конце `{"done":true}`). Внешние
  `.srt/.ass/.ssa/.vtt` (включая cp1251 и подпапки `Rus/Eng`) конвертируются
  быстро; встроенные дорожки MKV читаются потоково с указанной позиции,
  результат кэшируется в `server/data/subs/`.
- `GET  /api/stream/:fileId` — исходный файл с поддержкой Range.
- `GET/POST /api/progress/:fileId` — позиция просмотра (`progress.json`).

В интерфейсе: кнопка «▶ Смотреть» у фильма и у каждого эпизода, страница
`/watch/:fileId` (hls.js) с собственными контролами: перемотка по полосе с
буфером, ±10 с, громкость, полный экран, выбор аудиодорожки и субтитров
(внешние и встроенные) с отображением в собственном оверлее. Сохранение
позиции и продолжение с места остановки (без всплывающего уведомления).

Горячие клавиши (работают в английской и русской раскладках):
`Space`/`K` — пауза, `←`/`→` — ±10 с (`Shift` — ±60 с),
`↑`/`↓` — громкость, `M` — звук, `F` — полный экран, `C` — субтитры,
`0`–`9` — переход к 0–90% фильма, `?` — справка.

## Дальше по плану

- Прогресс просмотра в интерфейсе («Продолжить просмотр», отметки у эпизодов).
- Автопереход к следующему эпизоду.
