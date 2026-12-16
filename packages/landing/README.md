# landing

Python-заглушка (FastAPI) для публичной приветственной страницы.

## Локально

```bash
cd packages/landing
python -m venv .venv
# Windows: .venv\Scripts\activate
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Открыть http://127.0.0.1:8000/

## Деплой на VM

Из корня репозитория (нужен SSH-ключ к `root@149.154.68.12`):

```powershell
powershell -File packages/landing/deploy/deploy.ps1
```

На Linux/macOS (нужен `rsync`):

```bash
bash packages/landing/deploy/deploy.sh
```

На сервере:

- приложение: systemd `landing` → `127.0.0.1:8000`
- nginx: `:80` → прокси на лендинг
- код: `/opt/streaming-solution/packages/landing`

Сайт: http://149.154.68.12/ (hostname: `yampi.ru.fvds.ru`)

## Restreamer (YouTube / VK / Twitch)

Лендинг занимает публичный HTTP `:80`. Restreamer ставится отдельно и **не** слушает `:80` снаружи:

| Сервис        | Порт                         | Назначение        |
| ------------- | ---------------------------- | ----------------- |
| nginx → landing | 80                         | Сайт-заглушка     |
| restreamer UI | `127.0.0.1:8080` (+ `/restreamer/`) | Веб-UI            |
| RTMP          | 1935                         | Приём потока      |
| HLS (опц.)    | 8181                         | Раздача           |

Черновик compose: `deploy/docker-compose.restreamer.yml`. После `docker compose up -d` раскомментируйте блок `/restreamer/` в `deploy/nginx-landing.conf` и перезагрузите nginx.
