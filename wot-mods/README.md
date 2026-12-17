# Локальные моды «Мира танков»

Папка для своих клиентских модов. Панель стрима и OBS живут отдельно, в `packages/`.

Сейчас здесь три мода.

- `streaming-vehicle` читает текущий танк в ангаре и в бою и отправляет его на локальную панель.
- `streaming-antistream` подменяет названия серверов в клиенте на случайные значения. Настоящие адреса серверов не меняются, вход и переключение кластеров работают как обычно.
- `streaming-damage` в бою отправляет прочность, модули и экипаж своего танка. Панель показывает это на странице «Панель повреждений». Игровой интерфейс боя мод не меняет.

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

После установки или обновления перезапустите клиент. Загрузка видна в `python.log` строками `[streaming_vehicle] loaded`, `[streaming_antistream] loaded` и `[streaming_damage] loaded`.

Конфиги модов:

- `C:\Games\Tanki\mods\configs\streaming_vehicle\config.json`
- `C:\Games\Tanki\mods\configs\streaming_antistream\config.json`
- `C:\Games\Tanki\mods\configs\streaming_damage\config.json`

В `streaming_antistream` поле `enabled` включает подмену. На один запуск клиента каждому серверу выдаётся своё случайное имя вида `KDM-42`. После перезапуска имена меняются. Чтобы вернуть настоящие названия, поставьте `"enabled": false` и перезапустите клиент.

`streaming_damage` шлёт JSON на `http://127.0.0.1:3000/api/game/damage`. Если панель выключена, тот же снимок пишется в `%LOCALAPPDATA%\streaming-solution\current-damage.json`.

Если панель выключена, мод танка пишет JSON в `%LOCALAPPDATA%\streaming-solution\current-vehicle.json`.

Страница панели: `http://localhost:5173/damage-panel`. Пока боя нет, под живой областью показан пример того, как панель выглядит в бою. Для OBS откройте `http://localhost:5173/damage-panel?overlay=1`, ширина около 1080, высота около 280, фон браузера прозрачный. Иконки берутся из игрового атласа клиента.

Собранные пакеты лежат в `wot-mods/dist/` и в git не попадают.
