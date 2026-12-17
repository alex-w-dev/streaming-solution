# -*- coding: utf-8 -*-
"""Локальный мод: случайные имена серверов вместо настоящих. Python 2.7."""

import json
import os
import random

TAG = "[streaming_antistream]"
AUTO_HOST_MARK = "auto.login"
_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ"

_config = {"enabled": True}
_aliases = {}
_used_aliases = set()
_replacements = []
_hooks = []
_rng = random.SystemRandom()


def _as_text(value):
    if value is None:
        return u""
    if isinstance(value, unicode):
        return value
    if isinstance(value, str):
        try:
            return value.decode("utf-8")
        except Exception:
            return value.decode("utf-8", "replace")
    return unicode(value)


def _config_path():
    return os.path.join(
        os.getcwd(), "mods", "configs", "streaming_antistream", "config.json"
    )


def _load_config():
    path = _config_path()
    if not os.path.isfile(path):
        return
    try:
        with open(path, "rb") as handle:
            data = json.loads(handle.read().decode("utf-8"))
        if isinstance(data, dict) and "enabled" in data:
            _config["enabled"] = bool(data.get("enabled"))
    except Exception as error:
        print(TAG + " config error: " + _as_text(error))


def _enabled():
    return bool(_config.get("enabled"))


def _new_alias():
    while True:
        alias = u"%s%s%s-%02d" % (
            _rng.choice(_ALPHABET),
            _rng.choice(_ALPHABET),
            _rng.choice(_ALPHABET),
            _rng.randint(10, 99),
        )
        if alias not in _used_aliases:
            _used_aliases.add(alias)
            return alias


def _remember(original, alias):
    key = _as_text(original).strip()
    if not key:
        return
    if key not in _aliases:
        _aliases[key] = alias
        _rebuild_replacements()


def alias_for(original):
    key = _as_text(original).strip()
    if not key:
        return key
    alias = _aliases.get(key)
    if alias is None:
        alias = _new_alias()
        _remember(key, alias)
    return alias


def _rebuild_replacements():
    items = [(_as_text(src), dst) for src, dst in _aliases.items() if src]
    items.sort(key=lambda item: len(item[0]), reverse=True)
    del _replacements[:]
    _replacements.extend(items)


def mask_name(value):
    if not _enabled() or value is None:
        return value
    text = _as_text(value)
    stripped = text.strip()
    if not stripped:
        return value
    if stripped in _aliases:
        return _aliases[stripped]
    replaced = mask_text(stripped)
    if replaced != stripped:
        return replaced
    return alias_for(stripped)


def mask_display(value):
    if not _enabled() or value is None:
        return value
    text = mask_text(value)
    if _as_text(text) != _as_text(value):
        return text
    stripped = _as_text(value).strip()
    if stripped and u" " not in stripped and len(stripped) <= 32:
        return mask_name(stripped)
    return text


def mask_text(value):
    if not _enabled() or value is None:
        return value
    if not isinstance(value, (str, unicode)):
        return value
    text = _as_text(value)
    if not text:
        return value
    for source, alias in _replacements:
        if source and source in text:
            text = text.replace(source, alias)
    if isinstance(value, str):
        return text.encode("utf-8")
    return text


def mask_value(value):
    if not _enabled() or value is None:
        return value
    if isinstance(value, dict):
        masked = {}
        for key, item in value.items():
            masked[key] = mask_value(item)
        return masked
    if isinstance(value, list):
        return [mask_value(item) for item in value]
    if isinstance(value, tuple):
        return tuple(mask_value(item) for item in value)
    if isinstance(value, (str, unicode)):
        return mask_text(value)
    return value


def _is_auto_host(host_name, friendly_name):
    host = _as_text(host_name)
    if AUTO_HOST_MARK in host:
        return True
    label = _as_text(friendly_name).lower()
    return label in (u"auto", u"авто", u"автовыбор")


def _seed_hosts():
    try:
        from predefined_hosts import g_preDefinedHosts
    except Exception as error:
        print(TAG + " hosts unavailable: " + _as_text(error))
        return
    hosts = []
    try:
        hosts.extend(list(g_preDefinedHosts.hosts or []))
    except Exception:
        pass
    try:
        hosts.extend(list(g_preDefinedHosts.roamingHosts() or []))
    except Exception:
        pass
    for host in hosts:
        alias = alias_for(
            getattr(host, "name", None) or getattr(host, "shortName", None) or ""
        )
        for field in ("name", "shortName", "url", "urlToken"):
            value = getattr(host, field, None)
            if value:
                _remember(value, alias)


def _hook(cls, name, wrapper):
    if cls is None or not hasattr(cls, name):
        print(TAG + " skip " + name)
        return False
    original = getattr(cls, name)
    if getattr(original, "_streaming_antistream", False):
        return True
    wrapper._orig = original
    wrapper._streaming_antistream = True
    setattr(cls, name, wrapper)
    _hooks.append((cls, name, original))
    return True


def _restore_hooks():
    while _hooks:
        cls, name, original = _hooks.pop()
        try:
            setattr(cls, name, original)
        except Exception:
            pass


def _install_hooks():
    try:
        from gui.login.Servers import Servers
    except Exception as error:
        Servers = None
        print(TAG + " Servers import: " + _as_text(error))

    def hook_set_server_list(self, base_server_list):
        if not _enabled():
            return hook_set_server_list._orig(self, base_server_list)
        masked = []
        for row in base_server_list or []:
            try:
                host_name, friendly_name, csis_status, periphery_id = row
            except Exception:
                masked.append(row)
                continue
            if _is_auto_host(host_name, friendly_name):
                masked.append(row)
            else:
                masked.append(
                    (host_name, mask_name(friendly_name), csis_status, periphery_id)
                )
        return hook_set_server_list._orig(self, masked)

    _hook(Servers, "_setServerList", hook_set_server_list)

    try:
        from gui.Scaleform.daapi.view.servers_data_provider import ServersDataProvider
    except Exception as error:
        ServersDataProvider = None
        print(TAG + " ServersDataProvider import: " + _as_text(error))

    def hook_make_vo(self, index, item):
        vo = hook_make_vo._orig(self, index, item)
        if not _enabled() or not isinstance(vo, dict):
            return vo
        masked = dict(vo)
        if "label" in masked and not _is_auto_host(masked.get("data"), masked.get("label")):
            masked["label"] = mask_name(masked.get("label"))
        if "shortname" in masked:
            masked["shortname"] = mask_name(masked.get("shortname"))
        if "tooltip" in masked:
            masked["tooltip"] = mask_value(masked.get("tooltip"))
        return masked

    _hook(ServersDataProvider, "_makeVO", hook_make_vo)

    try:
        from gui.Scaleform.daapi.view.lobby.header.LobbyHeader import LobbyHeader
    except Exception as error:
        LobbyHeader = None
        print(TAG + " LobbyHeader import: " + _as_text(error))

    def hook_set_server(self, name, tooltip, tooltip_type):
        if _enabled():
            name = mask_display(name)
            tooltip = mask_value(tooltip)
        return hook_set_server._orig(self, name, tooltip, tooltip_type)

    def hook_set_server_name(self, value):
        if _enabled():
            value = mask_display(value)
        return hook_set_server_name._orig(self, value)

    def hook_online_counter(self, cluster_stats, tooltip, is_available):
        if _enabled():
            cluster_stats = mask_text(cluster_stats)
            tooltip = mask_value(tooltip)
        return hook_online_counter._orig(self, cluster_stats, tooltip, is_available)

    _hook(LobbyHeader, "as_setServerS", hook_set_server)
    _hook(LobbyHeader, "as_setServerNameS", hook_set_server_name)
    _hook(LobbyHeader, "as_updateOnlineCounterS", hook_online_counter)

    try:
        from gui.Scaleform.daapi.view.lobby.ServerStats import ServerStats
    except Exception as error:
        ServerStats = None
        print(TAG + " ServerStats import: " + _as_text(error))

    def hook_server_stats_info(self, tooltip_full_data):
        if _enabled():
            tooltip_full_data = mask_value(tooltip_full_data)
        return hook_server_stats_info._orig(self, tooltip_full_data)

    _hook(ServerStats, "as_setServerStatsInfoS", hook_server_stats_info)

    try:
        from gui.Scaleform.daapi.view.lobby.prb_windows.SwitchPeripheryWindow import (
            SwitchPeripheryWindow,
        )
    except Exception as error:
        SwitchPeripheryWindow = None
        print(TAG + " SwitchPeripheryWindow import: " + _as_text(error))

    def hook_switch_text(self, text):
        if _enabled():
            text = mask_text(text)
        return hook_switch_text._orig(self, text)

    def hook_switch_params(self, label, show_drop_down):
        if _enabled():
            label = mask_text(label)
        return hook_switch_params._orig(self, label, show_drop_down)

    _hook(SwitchPeripheryWindow, "as_setTextS", hook_switch_text)
    _hook(SwitchPeripheryWindow, "as_setServerParamsS", hook_switch_params)

    try:
        from gui.Scaleform.daapi.view.login.LoginView import LoginView
    except Exception as error:
        LoginView = None
        print(TAG + " LoginView import: " + _as_text(error))

    def hook_server_text(self, key, server_name):
        if _enabled():
            server_name = mask_display(server_name)
        return hook_server_text._orig(self, key, server_name)

    _hook(LoginView, "_LoginView__getServerText", hook_server_text)

    try:
        from gui.Scaleform.daapi.view.battle.shared.ingame_menu import IngameMenu
    except Exception as error:
        IngameMenu = None
        print(TAG + " IngameMenu import: " + _as_text(error))

    def hook_ingame_server(self, server_name, tooltip_full_data, server_state):
        if _enabled():
            server_name = mask_display(server_name)
            tooltip_full_data = mask_value(tooltip_full_data)
        return hook_ingame_server._orig(
            self, server_name, tooltip_full_data, server_state
        )

    _hook(IngameMenu, "as_setServerSettingS", hook_ingame_server)

    try:
        from gui.Scaleform.SystemMessagesInterface import SystemMessagesInterface
        from gui.SystemMessages import SM_TYPE
    except Exception as error:
        SystemMessagesInterface = None
        SM_TYPE = None
        print(TAG + " SystemMessages import: " + _as_text(error))

    def hook_connected(self):
        if not _enabled() or SM_TYPE is None:
            return hook_connected._orig(self)
        try:
            name = mask_display(self.connectionMgr.serverUserName)
            self.pushI18nMessage(
                "#system_messages:connected", name, type=SM_TYPE.GameGreeting
            )
        except Exception as error:
            print(TAG + " greeting error: " + _as_text(error))
            return hook_connected._orig(self)

    _hook(SystemMessagesInterface, "_SystemMessagesInterface__onConnected", hook_connected)

    try:
        from gui.shared.tooltips.common import SettingsButtonTooltipData
    except Exception as error:
        SettingsButtonTooltipData = None
        print(TAG + " tooltip import: " + _as_text(error))

    def hook_tooltip_blocks(self):
        blocks = hook_tooltip_blocks._orig(self)
        if _enabled():
            return mask_value(blocks)
        return blocks

    _hook(SettingsButtonTooltipData, "_packBlocks", hook_tooltip_blocks)

    try:
        from gui.Scaleform.daapi.view.lobby.prime_time_view_base import (
            PrimeTimeViewBase,
            ServerListItemPresenter,
        )
    except Exception as error:
        PrimeTimeViewBase = None
        ServerListItemPresenter = None
        print(TAG + " prime time import: " + _as_text(error))

    def hook_presenter_name(self):
        name = hook_presenter_name._orig(self)
        return mask_name(name) if _enabled() else name

    def hook_presenter_short(self):
        name = hook_presenter_short._orig(self)
        return mask_name(name) if _enabled() else name

    def hook_presenter_dict(self):
        data = hook_presenter_dict._orig(self)
        if not _enabled() or not isinstance(data, dict):
            return data
        masked = dict(data)
        if "label" in masked:
            masked["label"] = mask_name(masked.get("label"))
        if "shortname" in masked:
            masked["shortname"] = mask_name(masked.get("shortname"))
        if "tooltip" in masked:
            masked["tooltip"] = mask_value(masked.get("tooltip"))
        return masked

    def hook_status_text(self):
        text = hook_status_text._orig(self)
        return mask_value(text) if _enabled() else text

    def hook_server_text_prime(self, server_list, server_info, is_server_name_short):
        text = hook_server_text_prime._orig(
            self, server_list, server_info, is_server_name_short
        )
        return mask_value(text) if _enabled() else text

    _hook(ServerListItemPresenter, "getName", hook_presenter_name)
    _hook(ServerListItemPresenter, "getShortName", hook_presenter_short)
    _hook(ServerListItemPresenter, "asDict", hook_presenter_dict)
    _hook(PrimeTimeViewBase, "_getStatusText", hook_status_text)
    _hook(PrimeTimeViewBase, "_getServerText", hook_server_text_prime)

    try:
        from gui.game_control.season_provider import SeasonProvider
    except Exception as error:
        SeasonProvider = None
        print(TAG + " SeasonProvider import: " + _as_text(error))

    def hook_host_list(self):
        rows = hook_host_list._orig(self)
        if not _enabled():
            return rows
        masked = []
        for row in rows or []:
            if not isinstance(row, (list, tuple)) or len(row) < 3:
                masked.append(row)
                continue
            items = list(row)
            if not _is_auto_host(items[0], items[1]):
                items[1] = mask_name(items[1])
                items[2] = mask_name(items[2])
            masked.append(tuple(items) if isinstance(row, tuple) else items)
        return masked

    def hook_alert_block(self):
        data = hook_alert_block._orig(self)
        return mask_value(data) if _enabled() else data

    def hook_prime_times(self, *args, **kwargs):
        data = hook_prime_times._orig(self, *args, **kwargs)
        if not _enabled() or not isinstance(data, dict):
            return data
        masked = {}
        for key, value in data.items():
            masked[mask_text(key)] = value
        return masked

    _hook(SeasonProvider, "_getHostList", hook_host_list)
    _hook(SeasonProvider, "_getAlertBlockData", hook_alert_block)
    _hook(SeasonProvider, "getPrimeTimesForDay", hook_prime_times)

    try:
        from gui.impl.lobby.matchmaker.active_test_confirm_view import (
            ActiveTestConfirmView,
        )
    except Exception as error:
        ActiveTestConfirmView = None
        print(TAG + " active test import: " + _as_text(error))

    def hook_active_test(self):
        hook_active_test._orig(self)
        if not _enabled():
            return
        try:
            short_name = self._ActiveTestConfirmView__connectionMgr.serverUserNameShort
            self.viewModel.setClusterName(mask_display(short_name))
        except Exception as error:
            print(TAG + " cluster name error: " + _as_text(error))

    _hook(ActiveTestConfirmView, "_onLoading", hook_active_test)

    _wrap_alert(
        "gui.Scaleform.daapi.view.lobby.hangar.battle_royale_widget",
        "BattleRoyaleHangarWidget",
        "_BattleRoyaleHangarWidget__getAlertStatusText",
    )
    _wrap_alert(
        "gui.Scaleform.daapi.view.lobby.epicBattle.epic_helpers",
        None,
        "_getAlertStatusText",
    )
    _wrap_alert(
        "gui.Scaleform.daapi.view.lobby.mapbox.mapbox_helpers",
        None,
        "getPrimeTimeStatusVO",
    )
    _wrap_alert(
        "gui.Scaleform.daapi.view.lobby.comp7.comp7_prime_time_view",
        "Comp7PrimeTimeView",
        "_Comp7PrimeTimeView__getStatusTitle",
    )
    _wrap_alert(
        "gui.Scaleform.daapi.view.lobby.mapbox.mapbox_prime_time_view",
        "MapboxPrimeTimeView",
        "_MapboxPrimeTimeView__getStatusTitle",
    )
    _wrap_alert(
        "gui.Scaleform.daapi.view.lobby.epicBattle.epic_prime_time",
        "EpicBattlesPrimeTimeView",
        "_getStatusText",
    )


def _wrap_alert(module_name, class_name, method_name):
    try:
        module = __import__(module_name, globals(), locals(), ["*"])
    except Exception as error:
        print(TAG + " skip " + module_name + ": " + _as_text(error))
        return
    target = module if class_name is None else getattr(module, class_name, None)
    if target is None:
        print(TAG + " skip " + method_name)
        return

    def wrapper(*args, **kwargs):
        result = wrapper._orig(*args, **kwargs)
        return mask_value(result) if _enabled() else result

    _hook(target, method_name, wrapper)


def init():
    _load_config()
    _seed_hosts()
    try:
        _install_hooks()
    except Exception as error:
        print(TAG + " hook error: " + _as_text(error))
    print(TAG + " loaded")


def fini():
    _restore_hooks()
    print(TAG + " finalized")
