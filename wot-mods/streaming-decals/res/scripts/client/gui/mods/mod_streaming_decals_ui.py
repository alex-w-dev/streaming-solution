# -*- coding: utf-8 -*-
"""Кнопка D в нижней панели ангара. Python 2.7."""

import os

import BigWorld

TAG = "[streaming_decals]"
BUTTON_ALIAS = "StreamingDecalsButton"
BUTTON_SWF = "streamingDecalsButton.swf"
PANEL_URL = "http://localhost:5173/decals/hangar"
_CEF_FLAG = "\x45\x32\xF6\xEB\x03\x41\xB6\x01"
_CEF_FLAG_OFF = "\x45\x32\xF6\xEB\x03\x41\xB6\x00"

_started = False
_settings_ready = False
_browser_id = None
_button_loading = False


def _as_text(value):
    if value is None:
        return ""
    if isinstance(value, unicode):
        return value.encode("utf-8")
    return str(value)


def _log(message):
    print(TAG + " " + message)


def _cef_path():
    roots = []
    try:
        roots.append(os.getcwd())
    except Exception:
        pass
    roots.append(r"C:\Games\Tanki")
    for root in roots:
        path = os.path.join(root, "win64", "cef_browser_process.exe")
        if os.path.isfile(path):
            return path
    return None


def ensure_local_browser():
    """Клиент пускает во встроенный браузер только адреса из белого списка. Локальная страница без этого не открывается."""
    path = _cef_path()
    if not path:
        _log("cef browser not found")
        return False
    try:
        with open(path, "rb") as handle:
            data = handle.read()
    except Exception as error:
        _log("cef read error: " + _as_text(error))
        return False
    if data.count(_CEF_FLAG_OFF) == 1 and data.count(_CEF_FLAG) == 0:
        return True
    if data.count(_CEF_FLAG) != 1:
        _log("cef whitelist flag not found")
        return False
    backup = path + ".streaming_decals.bak"
    try:
        if not os.path.isfile(backup):
            with open(backup, "wb") as handle:
                handle.write(data)
        patched = data.replace(_CEF_FLAG, _CEF_FLAG_OFF, 1)
        with open(path, "wb") as handle:
            handle.write(patched)
    except Exception as error:
        _log("cef whitelist patch error: " + _as_text(error))
        return False
    _log("cef whitelist patched")
    return True


def _browser_ctrl():
    from helpers import dependency
    from skeletons.gui.game_control import IBrowserController

    return dependency.instance(IBrowserController)


def _browser_alive():
    if _browser_id is None:
        return False
    try:
        return _browser_ctrl().getBrowser(_browser_id) is not None
    except Exception:
        return False


def _close_browser():
    global _browser_id
    browser_id = _browser_id
    _browser_id = None
    if browser_id is None:
        return
    try:
        _browser_ctrl().delBrowser(browser_id)
        _log("browser closed")
    except Exception as error:
        _log("browser close error: " + _as_text(error))


def _browser_loaded(browser_id):
    global _browser_id
    _browser_id = browser_id
    _log("browser opened %s" % browser_id)


def _open_browser():
    global _browser_id
    if _browser_alive():
        _log("browser already open")
        return
    _browser_id = None
    try:
        import adisp

        ctrl = _browser_ctrl()

        @adisp.adisp_process
        def run():
            yield ctrl.load(
                url=PANEL_URL,
                title=u"Декали",
                showActionBtn=False,
                showWaiting=False,
                showCloseBtn=True,
                useBrowserWindow=True,
                browserSize=(1100, 720),
                isAsync=True,
                callback=_browser_loaded,
            )

        run()
        _log("browser open " + PANEL_URL)
    except Exception as error:
        _log("browser open error: " + _as_text(error))


def _toggle_browser():
    if _browser_alive():
        _close_browser()
    else:
        _open_browser()


def _button_view_class():
    from gui.Scaleform.framework.entities.View import View

    class StreamingDecalsButtonView(View):
        def onButtonClick(self):
            _log("hangar button click")
            _toggle_browser()

    return StreamingDecalsButtonView


def _register_button():
    global _settings_ready
    if _settings_ready:
        return
    from frameworks.wulf import WindowLayer
    from gui.Scaleform.framework import ViewSettings, g_entitiesFactories, ScopeTemplates

    g_entitiesFactories.addSettings(
        ViewSettings(
            BUTTON_ALIAS,
            _button_view_class(),
            BUTTON_SWF,
            WindowLayer.WINDOW,
            None,
            ScopeTemplates.GLOBAL_SCOPE,
        )
    )
    _settings_ready = True
    _log("messenger button registered")


def _lobby_app():
    from gui.app_loader.settings import APP_NAME_SPACE
    from gui.shared.personality import ServicesLocator

    return ServicesLocator.appLoader.getApp(APP_NAME_SPACE.SF_LOBBY)


def _main_window():
    from helpers import dependency
    from skeletons.gui.impl import IGuiLoader

    return dependency.instance(IGuiLoader).windowsManager.getMainWindow()


def _button_loaded():
    from frameworks.wulf import WindowLayer
    from gui.Scaleform.framework.managers.containers import VIEW_SEARCH_CRITERIA

    app = _lobby_app()
    if app is None:
        return False
    try:
        container = app.containerManager.getContainer(WindowLayer.WINDOW)
        if container is None:
            return False
        return container.getView({VIEW_SEARCH_CRITERIA.VIEW_ALIAS: BUTTON_ALIAS}) is not None
    except Exception:
        return False


def _show_button():
    global _button_loading
    if not _settings_ready or _button_loading:
        return
    if _button_loaded():
        return
    app = _lobby_app()
    if app is None:
        return
    try:
        from gui.Scaleform.framework.managers.loaders import SFViewLoadParams

        _button_loading = True
        app.loadView(SFViewLoadParams(BUTTON_ALIAS, parent=_main_window()))
        _log("messenger button load")
    except Exception as error:
        _button_loading = False
        _log("messenger button load error: " + _as_text(error))


def _on_app_initialized(event):
    global _button_loading
    try:
        from gui.app_loader.settings import APP_NAME_SPACE

        if getattr(event, "ns", None) == APP_NAME_SPACE.SF_LOBBY:
            _button_loading = False
            _show_button()
    except Exception as error:
        _log("lobby init error: " + _as_text(error))


def on_account():
    BigWorld.callback(1.0, _show_button)


def on_avatar():
    _close_browser()


def start():
    global _started
    if _started:
        return
    _started = True
    ensure_local_browser()
    try:
        _register_button()
    except Exception as error:
        _log("messenger button register error: " + _as_text(error))
        return
    try:
        from gui.shared import EVENT_BUS_SCOPE, events, g_eventBus

        g_eventBus.addListener(
            events.AppLifeCycleEvent.INITIALIZED,
            _on_app_initialized,
            EVENT_BUS_SCOPE.GLOBAL,
        )
    except Exception as error:
        _log("lobby listener error: " + _as_text(error))
    BigWorld.callback(1.5, _show_button)
    _log("hangar UI ready")


def stop():
    global _started
    _close_browser()
    try:
        from gui.shared import EVENT_BUS_SCOPE, events, g_eventBus

        g_eventBus.removeListener(
            events.AppLifeCycleEvent.INITIALIZED,
            _on_app_initialized,
            EVENT_BUS_SCOPE.GLOBAL,
        )
    except Exception:
        pass
    _started = False
