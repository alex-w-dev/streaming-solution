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

## Restreamer на двух VM

- FirstVDS: `149.154.68.12`, WireGuard `10.77.42.1`. Использует базовый [Compose](deploy/docker-compose.restreamer.yml).
- Сингапур: `45.76.162.9`, WireGuard `10.77.42.2`. Использует тот же Compose с [дополнением для Сингапура](deploy/docker-compose.restreamer.sg.yml).
- API/UI `8080/tcp` и RTMP `1935/tcp` слушают адреса WireGuard. `51820/udp` — транспорт WireGuard. Публичный лендинг на `80/tcp` остаётся отдельным; HLS наружу не открывается.

Для нового развёртывания установите Docker с Compose, WireGuard и UFW. Скопируйте `deploy/` на оба узла. На каждой VM получите публичный ключ командой `bash setup-restreamer-wireguard.sh public-key`, затем запустите этот же скрипт с аргументами `<first|singapore> <публичный ключ другой VM> <публичный ключ Windows>`. Windows-клиенту нужен собственный ключ, адрес `10.77.42.3/32` и два peer: `149.154.68.12:51820` с маршрутом `10.77.42.1/32` и `45.76.162.9:51820` с маршрутом `10.77.42.2/32`.

На каждом узле создайте root-owned `/etc/restreamer-streaming/api.env` с правами `0600` и отдельными значениями `CORE_API_AUTH_USERNAME`, `CORE_API_AUTH_PASSWORD`, `CORE_API_AUTH_JWT_SECRET`. Запустите `bash deploy-restreamer.sh first` на FirstVDS и `bash deploy-restreamer.sh singapore` в Сингапуре. Проверка: `systemctl is-active streaming-restreamer`, `wg show wg-streaming`, `ss -lnt` — оба порта Restreamer должны слушать только адрес `10.77.42.x`. В приложение передаётся локальный `packages/server/.streaming-data/relay.json` (см. [инструкцию](../../docs/streaming-setup.md)).
