# Локальные моды «Мира танков»

Папка для своих клиентских модов. Панель стрима и OBS живут отдельно, в `packages/`.

Сейчас здесь один мод: `streaming-vehicle`. Он читает текущий танк в ангаре и в бою и отправляет его на локальную панель.

## Требования

- Клиент в `C:\Games\Tanki` или путь в `WOT_GAME_DIR`
- Python 3 для скриптов сборки
- Для `.pyc` сборка сама скачает официальный Python 2.7.18 в `wot-mods/.tools/` и не ставит его в систему

## Команды

Из `wot-mods`:

```bat
python tools\build.py status
python tools\build.py install
python tools\build.py update
python tools\build.py uninstall
```

`install` собирает `.mtmod` и кладёт только свои файлы в `mods/<версия>/`. Версия берётся из `paths.xml` клиента.

После патча игры выполните `update`: моды пересоберутся и встанут в новую папку версии. Файлы прошлого нашего мода из старой версии удаляются. Чужие моды не трогаются.

После установки или обновления перезапустите клиент. Загрузка видна в `python.log` строкой `[streaming_vehicle] loaded`.

Конфиг мода: `C:\Games\Tanki\mods\configs\streaming_vehicle\config.json`.

Если панель выключена, мод пишет тот же JSON в `%LOCALAPPDATA%\streaming-solution\current-vehicle.json`.

Собранные пакеты лежат в `wot-mods/dist/` и в git не попадают.
