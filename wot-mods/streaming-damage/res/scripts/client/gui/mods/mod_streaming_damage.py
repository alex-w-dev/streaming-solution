# -*- coding: utf-8 -*-
"""Локальный мод: состояние своей машины в бою для панели повреждений. Python 2.7."""

import json
import os
import threading

import BigWorld
from PlayerEvents import g_playerEvents

TAG = "[streaming_damage]"
DEFAULT_URL = "http://127.0.0.1:3000/api/game/damage"
DEFAULT_TIMEOUT = 1.0
DEFAULT_INTERVAL = 0.15

_TRACK_DEVICES = (
    "engine",
    "ammoBay",
    "gun",
    "turretRotator",
    "leftTrack0",
    "rightTrack0",
    "surveyingDevice",
    "radio",
    "fuelTank",
)
_WHEELED_DEVICES = (
    "engine",
    "ammoBay",
    "gun",
    "turretRotator",
    "surveyingDevice",
    "radio",
    "fuelTank",
    "wheel0",
    "wheel1",
    "wheel2",
    "wheel3",
    "wheel4",
    "wheel5",
    "wheel6",
    "wheel7",
)
_MULTI_TRACK_DEVICES = (
    "engine",
    "ammoBay",
    "gun",
    "turretRotator",
    "leftTrack0",
    "rightTrack0",
    "leftTrack1",
    "rightTrack1",
    "surveyingDevice",
    "radio",
    "fuelTank",
)
_CREW_STATES = ("normal", "critical", "destroyed", "repaired")

_config = {
    "url": DEFAULT_URL,
    "timeout": DEFAULT_TIMEOUT,
    "interval": DEFAULT_INTERVAL,
}
_lock = threading.Lock()
_pending = None
_sending = False
_last_key = None
_callback_id = None
_bound_ctrl = None
_in_battle = False
_states_by_vehicle = {}


def _as_text(value):
    if value is None:
        return ""
    if isinstance(value, unicode):
        return value.encode("utf-8")
    return str(value)


def _as_unicode(value):
    if value is None:
        return u""
    if isinstance(value, unicode):
        return value
    if isinstance(value, str):
        for encoding in ("utf-8", "cp1251"):
            try:
                return value.decode(encoding)
            except Exception:
                continue
        return value.decode("utf-8", "replace")
    return unicode(value)


def _config_path():
    return os.path.join(os.getcwd(), "mods", "configs", "streaming_damage", "config.json")


def _fallback_path():
    base = os.environ.get("LOCALAPPDATA") or os.getcwd()
    folder = os.path.join(base, "streaming-solution")
    if not os.path.isdir(folder):
        try:
            os.makedirs(folder)
        except Exception:
            pass
    return os.path.join(folder, "current-damage.json")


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
            if data.get("interval"):
                _config["interval"] = max(0.05, float(data.get("interval")))
    except Exception as error:
        print(TAG + " config error: " + _as_text(error))


def _split_type_name(type_name):
    text = _as_text(type_name)
    if ":" in text:
        nation, tag = text.split(":", 1)
        return nation, tag
    return "", text


def _state_name(value):
    text = _as_text(value).strip().lower()
    if text in _CREW_STATES:
        return text
    return "normal"


def _player():
    try:
        return BigWorld.player()
    except Exception:
        return None


def _called(obj, name):
    if obj is None:
        return None
    value = getattr(obj, name, None)
    if callable(value):
        try:
            return value()
        except Exception:
            return None
    return value


def _entity(vehicle_id):
    if not vehicle_id:
        return None
    try:
        return BigWorld.entity(vehicle_id)
    except Exception:
        return None


def _is_observer(player):
    return bool(_called(player, "isObserver"))


def _alive_flag(player):
    value = getattr(player, "isVehicleAlive", None)
    if callable(value):
        try:
            return bool(value())
        except Exception:
            return True
    if value is None:
        return True
    return bool(value)


def _viewed(player, ctrl):
    own_id = getattr(player, "playerVehicleID", None) if player is not None else None
    view_id = None
    vehicle = None
    observing = _is_observer(player)
    if player is not None and not observing and _alive_flag(player) and own_id:
        vehicle = _entity(own_id)
        if vehicle is None:
            vehicle = _called(player, "getVehicleAttached")
        if vehicle is None:
            vehicle = getattr(player, "vehicle", None)
        if vehicle is not None:
            return vehicle, getattr(vehicle, "id", own_id), own_id, observing
    if observing:
        view_id = _called(player, "getObservedVehicleID") or getattr(player, "observedVehicleID", None)
        vehicle = _entity(view_id)
    if vehicle is None and ctrl is not None and not observing:
        view_id = _called(ctrl, "getControllingVehicleID") or view_id
        vehicle = _called(ctrl, "getControllingVehicle")
    if vehicle is None and view_id:
        vehicle = _entity(view_id)
    if vehicle is None and player is not None:
        vehicle = _called(player, "getVehicleAttached")
    if vehicle is None and player is not None:
        vehicle = getattr(player, "vehicle", None)
    if vehicle is None:
        vehicle = _entity(own_id)
    if vehicle is not None and not view_id:
        view_id = getattr(vehicle, "id", None)
    return vehicle, view_id, own_id, observing


def _vehicle(player):
    vehicle, _view_id, _own_id, _observing = _viewed(player, _vehicle_state(player) if player is not None else None)
    return vehicle


def _descriptor(player, vehicle):
    if vehicle is not None:
        descriptor = getattr(vehicle, "typeDescriptor", None)
        if descriptor is not None:
            return descriptor
    if player is not None:
        return getattr(player, "vehicleTypeDescriptor", None)
    return None


def _vehicle_state(player):
    provider = getattr(player, "guiSessionProvider", None)
    shared = getattr(provider, "shared", None)
    return getattr(shared, "vehicleState", None)


def _view_state():
    try:
        from gui.battle_control.battle_constants import VEHICLE_VIEW_STATE

        return VEHICLE_VIEW_STATE
    except Exception:
        return None


def _crew_ids(descriptor):
    roles = getattr(descriptor, "crewRoles", None)
    if not roles:
        vehicle_type = getattr(descriptor, "type", None)
        roles = getattr(vehicle_type, "crewRoles", None) or ()
    try:
        from gui.battle_control.vehicle_getter import getCrewMainRolesWithIndexes

        return list(getCrewMainRolesWithIndexes(roles))
    except Exception:
        pass
    indexes = {}
    result = []
    for item in roles:
        role = item[0] if item else ""
        role = _as_text(role)
        if role and role not in ("commander", "driver"):
            index = indexes.get(role, 1)
            indexes[role] = index + 1
            role = role + str(index)
        if role:
            result.append(role)
    return result


def _device_ids(descriptor):
    if descriptor is None:
        return list(_TRACK_DEVICES)
    wheeled = bool(
        getattr(descriptor, "isWheeledTech", False)
        or getattr(descriptor, "isWheeledVehicle", False)
    )
    multi = bool(
        getattr(descriptor, "isTrackWithinTrackTech", False)
        or getattr(descriptor, "isMultiTrackTech", False)
    )
    if wheeled:
        devices = list(_WHEELED_DEVICES)
    elif multi:
        devices = list(_MULTI_TRACK_DEVICES)
    else:
        devices = list(_TRACK_DEVICES)
    has_turret = getattr(descriptor, "hasTurretRotator", True)
    if has_turret is False and "turretRotator" in devices:
        devices.remove("turretRotator")
    return devices


def _cache_devices(ctrl):
    view = _view_state()
    if ctrl is None or view is None:
        return None
    try:
        cached = ctrl.getStateValue(view.DEVICES)
    except Exception:
        return None
    states = {}
    if not cached:
        return states
    for item in cached:
        if not item:
            continue
        name = _as_text(item[0])
        actual = item[2] if len(item) > 2 else item[1]
        states[name] = _state_name(actual)
    return states


def _same_id(left, right):
    if not left or not right:
        return False
    try:
        return int(left) == int(right)
    except Exception:
        return left == right


def _own_view(vehicle, own_id, observing):
    if observing or vehicle is None:
        return False
    return _same_id(getattr(vehicle, "id", None), own_id)


def _player_device_states(player):
    states = {}
    raw = getattr(player, "deviceStates", None)
    if isinstance(raw, dict):
        for name, state in raw.iteritems():
            states[_as_text(name)] = _state_name(state)
    return states


def _device_states(player, ctrl, vehicle, own_id, observing):
    vehicle_id = getattr(vehicle, "id", None) if vehicle is not None else None
    cached = _cache_devices(ctrl)
    if _own_view(vehicle, own_id, observing):
        states = _player_device_states(player)
        if cached is not None:
            states.update(cached)
        if vehicle_id:
            _states_by_vehicle[int(vehicle_id)] = dict(states)
        return states
    # Кэш панели игры относится только к текущему танку и хранит ремонт в normal.
    # Старые состояния другого танка или уже восстановленного модуля сюда не подмешиваем.
    if cached is None:
        return {}
    if vehicle_id:
        _states_by_vehicle[int(vehicle_id)] = dict(cached)
    return dict(cached)


def _view_health(ctrl):
    view = _view_state()
    if ctrl is None or view is None:
        return None
    try:
        cached = ctrl.getStateValue(view.HEALTH)
    except Exception:
        return None
    if isinstance(cached, (int, long, float)):
        return int(cached)
    return None


def _view_destroyed(ctrl, health):
    if health <= 0:
        return True
    view = _view_state()
    if ctrl is None or view is None:
        return False
    try:
        return ctrl.getStateValue(view.DESTROYED) is not None
    except Exception:
        return False


def _repairing(ctrl):
    view = _view_state()
    if ctrl is None or view is None:
        return None
    try:
        value = ctrl.getStateValue(view.REPAIRING)
    except Exception:
        return None
    if not value or len(value) < 2:
        return None
    progress = value[1]
    try:
        progress = float(progress)
    except Exception:
        progress = 0.0
    if progress > 1.0:
        progress = progress / 100.0
    progress = max(0.0, min(1.0, progress))
    seconds = 0.0
    if len(value) > 2:
        try:
            seconds = max(0.0, float(value[2]))
        except Exception:
            seconds = 0.0
    return {
        "id": _as_text(value[0]),
        "progress": progress,
        "seconds": seconds,
    }


def _health(vehicle, ctrl, own_view):
    cached = _view_health(ctrl)
    entity_health = None
    if vehicle is not None:
        try:
            entity_health = int(vehicle.health)
        except Exception:
            entity_health = None
    if own_view and cached is not None:
        return max(0, cached)
    if entity_health is not None:
        return max(0, entity_health)
    if cached is not None:
        return max(0, cached)
    return 0


def _max_health(vehicle, descriptor):
    for source in (vehicle, descriptor, getattr(descriptor, "type", None)):
        if source is None:
            continue
        value = getattr(source, "maxHealth", None)
        try:
            number = int(value)
        except Exception:
            continue
        if number > 0:
            return number
    return 0


def _on_fire(player, vehicle, own_view):
    if own_view and getattr(player, "fireInVehicle", False):
        return True
    checker = getattr(vehicle, "isOnFire", None)
    if callable(checker):
        try:
            return bool(checker())
        except Exception:
            return False
    return bool(checker)


def _arena_vehicle_info(player, vehicle_id):
    arena = getattr(player, "arena", None)
    vehicles = getattr(arena, "vehicles", None) if arena is not None else None
    if vehicles is None or not vehicle_id:
        return None
    try:
        info = vehicles.get(vehicle_id) if hasattr(vehicles, "get") else vehicles[vehicle_id]
    except Exception:
        info = None
    if isinstance(info, dict):
        return info
    return None


def _arena_vehicle_name(player, vehicle_id):
    info = _arena_vehicle_info(player, vehicle_id)
    if info is None:
        return u""
    return _as_unicode(info.get("name"))


def _clan_tag(player, vehicle=None):
    vehicle_id = getattr(vehicle, "id", None) if vehicle is not None else None
    if not vehicle_id:
        vehicle_id = getattr(player, "playerVehicleID", None)
    info = _arena_vehicle_info(player, vehicle_id)
    if info is None:
        return u""
    tag = _as_unicode(info.get("clanAbbrev")).strip()
    if tag.startswith(u"[") and tag.endswith(u"]") and len(tag) > 2:
        tag = tag[1:-1].strip()
    return tag


def _player_name(player, vehicle=None):
    vehicle_id = getattr(vehicle, "id", None) if vehicle is not None else None
    if not vehicle_id:
        vehicle_id = getattr(player, "playerVehicleID", None)
    name = _arena_vehicle_name(player, vehicle_id)
    if name:
        return name
    own_id = getattr(player, "playerVehicleID", None)
    if own_id and own_id != vehicle_id:
        name = _arena_vehicle_name(player, own_id)
        if name:
            return name
    name = getattr(player, "name", None)
    if name:
        return _as_unicode(name)
    return u""


def _efficiency_value(ctrl, method_name, efficiency_type):
    getter = getattr(ctrl, method_name, None)
    if callable(getter):
        try:
            return max(0, int(getter() or 0))
        except Exception:
            pass
    try:
        from gui.battle_control.battle_constants import PERSONAL_EFFICIENCY_TYPE

        kind = getattr(PERSONAL_EFFICIENCY_TYPE, efficiency_type, None)
        if kind is None:
            return 0
        return max(0, int(ctrl.getTotalEfficiency(kind) or 0))
    except Exception:
        return 0


def _efficiency(player):
    totals = {"damageDealt": 0, "damageBlocked": 0, "damageAssist": 0}
    provider = getattr(player, "guiSessionProvider", None)
    shared = getattr(provider, "shared", None)
    ctrl = getattr(shared, "personalEfficiencyCtrl", None)
    if ctrl is None:
        return totals
    totals["damageDealt"] = _efficiency_value(ctrl, "getTotalDamage", "DAMAGE")
    totals["damageBlocked"] = _efficiency_value(ctrl, "getTotalBlockedDamage", "BLOCKED_DAMAGE")
    totals["damageAssist"] = _efficiency_value(ctrl, "getTotalAssistDamage", "ASSIST_DAMAGE")
    return totals


def _stunned(vehicle):
    if vehicle is None:
        return False
    getter = getattr(vehicle, "getStunInfo", None)
    info = None
    if callable(getter):
        try:
            info = getter()
        except Exception:
            info = None
    if info is None:
        info = getattr(vehicle, "stunInfo", None)
    if info is None:
        return False
    duration = getattr(info, "duration", None)
    if duration is not None:
        try:
            return float(duration) > 0.05
        except Exception:
            pass
    finish = getattr(info, "stunFinishTime", info)
    try:
        return float(finish) > float(BigWorld.serverTime())
    except Exception:
        return False


def _snapshot():
    player = _player()
    ctrl = _vehicle_state(player) if player is not None else None
    vehicle, view_id, own_id, observing = _viewed(player, ctrl)
    descriptor = _descriptor(player, vehicle)
    if player is None or vehicle is None or descriptor is None:
        return None
    vehicle_type = getattr(descriptor, "type", descriptor)
    type_name = (
        getattr(vehicle_type, "name", None)
        or getattr(descriptor, "name", None)
        or ""
    )
    nation, tag = _split_type_name(type_name)
    if not tag:
        return None
    user_name = (
        getattr(vehicle_type, "userString", None)
        or getattr(vehicle_type, "shortUserString", None)
        or tag
    )
    short_name = (
        getattr(vehicle_type, "shortUserString", None)
        or user_name
    )
    stats = _efficiency(player)
    own_view = _own_view(vehicle, own_id, observing)
    state_ctrl = ctrl
    if state_ctrl is not None:
        controlling_id = _called(state_ctrl, "getControllingVehicleID")
        vehicle_id = getattr(vehicle, "id", None)
        if controlling_id and vehicle_id and not _same_id(controlling_id, vehicle_id):
            state_ctrl = None
    health = _health(vehicle, state_ctrl, own_view)
    max_health = _max_health(vehicle, descriptor) or health
    crew_active = bool(getattr(vehicle, "isCrewActive", True))
    destroyed = _view_destroyed(state_ctrl, health)
    if own_view and not _alive_flag(player):
        destroyed = True
    if own_view:
        alive = _alive_flag(player) and not destroyed
    else:
        destroyed_flag = getattr(vehicle, "isDestroyed", False)
        if callable(destroyed_flag):
            try:
                destroyed_flag = destroyed_flag()
            except Exception:
                destroyed_flag = False
        alive = health > 0 and crew_active and not destroyed_flag and not destroyed
    states = _device_states(player, state_ctrl, vehicle, own_id, observing)
    repair = None if destroyed else _repairing(state_ctrl)
    modules = []
    for device_id in _device_ids(descriptor):
        item = {
            "id": device_id,
            "state": "destroyed" if destroyed else states.get(device_id, "normal"),
        }
        if repair and repair["id"] == device_id:
            item["repair"] = repair["progress"]
            item["repairSeconds"] = repair["seconds"]
        modules.append(item)
    crew = []
    crew_dead = destroyed or ((not crew_active) and health > 0)
    for crew_id in _crew_ids(descriptor):
        state = "destroyed" if crew_dead else states.get(crew_id, "normal")
        crew.append({"id": crew_id, "state": state})
    return {
        "active": True,
        "nation": nation,
        "tag": tag,
        "name": _as_unicode(user_name),
        "shortName": _as_unicode(short_name),
        "playerName": _player_name(player, vehicle),
        "clanTag": _clan_tag(player, vehicle),
        "health": health,
        "damageDealt": stats["damageDealt"],
        "damageBlocked": stats["damageBlocked"],
        "damageAssist": stats["damageAssist"],
        "maxHealth": max_health,
        "alive": alive,
        "destroyed": destroyed,
        "crewDead": crew_dead,
        "fire": _on_fire(player, vehicle, own_view),
        "stun": _stunned(vehicle),
        "modules": modules,
        "crew": crew,
    }


def _idle_payload():
    return {"active": False}


def _payload_key(payload):
    return json.dumps(payload, ensure_ascii=True, sort_keys=True)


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


def _worker():
    global _pending, _sending, _last_key
    while True:
        with _lock:
            payload = _pending
            _pending = None
            if payload is None:
                _sending = False
                return
        _post(payload)
        with _lock:
            _last_key = _payload_key(payload)


def _publish(payload):
    global _pending, _sending, _last_key
    if payload is None:
        return
    key = _payload_key(payload)
    with _lock:
        if key == _last_key and _pending is None:
            return
        _pending = payload
        if _sending:
            return
        _sending = True
    worker = threading.Thread(target=_worker)
    worker.daemon = True
    worker.start()


def _tick():
    global _callback_id
    _callback_id = None
    if not _in_battle:
        return
    try:
        payload = _snapshot()
        if payload:
            _publish(payload)
    except Exception as error:
        print(TAG + " snapshot error: " + _as_text(error))
    interval = float(_config.get("interval") or DEFAULT_INTERVAL)
    _callback_id = BigWorld.callback(interval, _tick)


def _on_state(*_args, **_kwargs):
    if not _in_battle:
        return
    try:
        payload = _snapshot()
        if payload:
            _publish(payload)
    except Exception as error:
        print(TAG + " state error: " + _as_text(error))


def _bind_controller():
    global _bound_ctrl
    player = _player()
    ctrl = _vehicle_state(player) if player is not None else None
    if ctrl is None:
        if _in_battle:
            BigWorld.callback(0.3, _bind_controller)
        return
    if _bound_ctrl is ctrl:
        return
    _unbind_controller()
    try:
        ctrl.onVehicleStateUpdated += _on_state
        _bound_ctrl = ctrl
    except Exception as error:
        print(TAG + " bind error: " + _as_text(error))


def _unbind_controller():
    global _bound_ctrl
    if _bound_ctrl is None:
        return
    try:
        _bound_ctrl.onVehicleStateUpdated -= _on_state
    except Exception:
        pass
    _bound_ctrl = None


def _start_battle(*_args, **_kwargs):
    global _in_battle, _callback_id, _last_key, _states_by_vehicle
    _in_battle = True
    _last_key = None
    _states_by_vehicle = {}
    _bind_controller()
    if _callback_id is None:
        _tick()


def _stop_battle(*_args, **_kwargs):
    global _in_battle, _callback_id, _last_key, _states_by_vehicle
    _in_battle = False
    _states_by_vehicle = {}
    _unbind_controller()
    if _callback_id is not None:
        try:
            BigWorld.cancelCallback(_callback_id)
        except Exception:
            pass
        _callback_id = None
    _last_key = None
    _publish(_idle_payload())


def init():
    _load_config()
    g_playerEvents.onAvatarReady += _start_battle
    g_playerEvents.onAvatarBecomeNonPlayer += _stop_battle
    print(TAG + " loaded")


def fini():
    try:
        g_playerEvents.onAvatarReady -= _start_battle
        g_playerEvents.onAvatarBecomeNonPlayer -= _stop_battle
    except Exception:
        pass
    _stop_battle()
    print(TAG + " finalized")
