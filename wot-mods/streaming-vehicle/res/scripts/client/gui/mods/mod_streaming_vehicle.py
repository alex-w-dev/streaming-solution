# -*- coding: utf-8 -*-
"""Локальный мод: текущий танк для панели стрима. Python 2.7."""

import json
import os
import threading

import BigWorld
from PlayerEvents import g_playerEvents

try:
    from CurrentVehicle import g_currentVehicle
except Exception:
    g_currentVehicle = None

TAG = "[streaming_vehicle]"
DEFAULT_URL = "http://127.0.0.1:3000/api/game/vehicle"
DEFAULT_TIMEOUT = 1.5

_config = {
    "url": DEFAULT_URL,
    "timeout": DEFAULT_TIMEOUT,
}
_last_key = None
_lock = threading.Lock()


def _as_text(value):
    if value is None:
        return ""
    if isinstance(value, unicode):
        return value.encode("utf-8")
    return str(value)


def _config_path():
    return os.path.join(os.getcwd(), "mods", "configs", "streaming_vehicle", "config.json")


def _fallback_path():
    base = os.environ.get("LOCALAPPDATA") or os.getcwd()
    folder = os.path.join(base, "streaming-solution")
    if not os.path.isdir(folder):
        try:
            os.makedirs(folder)
        except Exception:
            pass
    return os.path.join(folder, "current-vehicle.json")


def _load_config():
    path = _config_path()
    if not os.path.isfile(path):
        return
    try:
        with open(path, "rb") as handle:
            data = json.loads(handle.read().decode("utf-8"))
        if isinstance(data, dict):
            if data.get("url"):
                _config["url"] = _as_text(data.get("url"))
            if data.get("timeout"):
                _config["timeout"] = float(data.get("timeout"))
    except Exception as error:
        print(TAG + " config error: " + _as_text(error))


def _split_type_name(type_name):
    text = _as_text(type_name)
    if ":" in text:
        nation, tag = text.split(":", 1)
        return nation, tag
    return "", text


def _hangar_vehicle():
    if g_currentVehicle is None:
        return None
    item = getattr(g_currentVehicle, "item", None)
    if item is None:
        return None
    type_name = getattr(item, "name", "") or ""
    nation = _as_text(getattr(item, "nation", "") or "")
    parsed_nation, tag = _split_type_name(type_name)
    if not nation:
        nation = parsed_nation
    user_name = getattr(item, "userName", None) or getattr(item, "shortUserName", None) or tag
    level = getattr(item, "level", None)
    return {
        "nation": nation,
        "tag": tag,
        "name": _as_text(user_name),
        "level": int(level) if level else None,
        "context": "hangar",
    }


def _battle_vehicle():
    player = BigWorld.player()
    if player is None:
        return None
    descriptor = getattr(player, "vehicleTypeDescriptor", None)
    if descriptor is None:
        return None
    vehicle_type = getattr(descriptor, "type", descriptor)
    type_name = (
        getattr(vehicle_type, "name", None)
        or getattr(descriptor, "name", None)
        or ""
    )
    nation, tag = _split_type_name(type_name)
    user_name = (
        getattr(vehicle_type, "userString", None)
        or getattr(vehicle_type, "shortUserString", None)
        or tag
    )
    level = getattr(vehicle_type, "level", None) or getattr(descriptor, "level", None)
    if not tag:
        return None
    return {
        "nation": nation,
        "tag": tag,
        "name": _as_text(user_name),
        "level": int(level) if level else None,
        "context": "battle",
    }


def _write_fallback(payload):
    path = _fallback_path()
    tmp_path = path + ".tmp"
    raw = json.dumps(payload, ensure_ascii=True)
    with open(tmp_path, "wb") as handle:
        handle.write(raw)
    if os.path.isfile(path):
        try:
            os.remove(path)
        except Exception:
            pass
    os.rename(tmp_path, path)


def _post(payload):
    body = json.dumps(payload, ensure_ascii=True)
    timeout = float(_config.get("timeout") or DEFAULT_TIMEOUT)
    url = _config.get("url") or DEFAULT_URL
    try:
        import urllib2

        request = urllib2.Request(url, body, {"Content-Type": "application/json"})
        response = urllib2.urlopen(request, timeout=timeout)
        try:
            response.read()
        finally:
            response.close()
        return True
    except Exception:
        try:
            _write_fallback(payload)
        except Exception as error:
            print(TAG + " fallback error: " + _as_text(error))
        return False


def _publish(payload):
    global _last_key
    if not payload or not payload.get("tag"):
        return
    key = "%s|%s|%s" % (payload.get("context"), payload.get("nation"), payload.get("tag"))
    with _lock:
        if key == _last_key:
            return
        _last_key = key
    worker = threading.Thread(target=_post, args=(payload,))
    worker.daemon = True
    worker.start()


def _publish_hangar(*_args, **_kwargs):
    try:
        _publish(_hangar_vehicle())
    except Exception as error:
        print(TAG + " hangar error: " + _as_text(error))


def _publish_battle(*_args, **_kwargs):
    try:
        payload = _battle_vehicle()
        if payload:
            _publish(payload)
        else:
            BigWorld.callback(0.5, _publish_battle)
    except Exception as error:
        print(TAG + " battle error: " + _as_text(error))


def init():
    _load_config()
    if g_currentVehicle is not None:
        g_currentVehicle.onChanged += _publish_hangar
    g_playerEvents.onAccountBecomePlayer += _publish_hangar
    g_playerEvents.onAvatarReady += _publish_battle
    BigWorld.callback(1.0, _publish_hangar)
    print(TAG + " loaded")


def fini():
    if g_currentVehicle is not None:
        try:
            g_currentVehicle.onChanged -= _publish_hangar
        except Exception:
            pass
    try:
        g_playerEvents.onAccountBecomePlayer -= _publish_hangar
        g_playerEvents.onAvatarReady -= _publish_battle
    except Exception:
        pass
    print(TAG + " finalized")
