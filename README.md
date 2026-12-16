# streaming-solution

Монорепозиторий клиент/сервер для стримингового решения.

## Сервер разработки / деплоя

Виртуальная машина проекта (FirstVDS):

| Параметр     | Значение              |
| ------------ | --------------------- |
| IP           | `149.154.68.12`       |
| Hostname     | `yampi.ru.fvds.ru`    |
| Пользователь | `root`                |
| Доступ       | SSH по ключу          |

### Подключение

```bash
ssh root@149.154.68.12
```

Публичный ключ локальной машины должен быть в `/root/.ssh/authorized_keys` на сервере.

### Публичный лендинг (Python)

Пакет `packages/landing` — FastAPI-заглушка.

- Сайт: http://149.154.68.12/
- Деплой (Windows): `powershell -File packages/landing/deploy/deploy.ps1`
- Подробности и restreamer: [packages/landing/README.md](packages/landing/README.md)

На VM: nginx `:80` → uvicorn `127.0.0.1:8000` (systemd `landing`). Порты `1935` (RTMP) и `8181` (HLS) зарезервированы под будущий restreamer.
