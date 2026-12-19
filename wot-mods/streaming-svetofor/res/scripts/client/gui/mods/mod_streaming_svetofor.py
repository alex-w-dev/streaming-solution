# -*- coding: utf-8 -*-
"""Локальный индикатор угрозы в бою: красный и жёлтый кружки без цифр. Python 2.7."""

import json
import math
import os

import BigWorld
import Math
from PlayerEvents import g_playerEvents

try:
    import GUI
except Exception:
    GUI = None

try:
    from ProjectileMover import collideDynamicAndStatic

    LINE_OF_FIRE_AVAILABLE = True
except Exception:
    collideDynamicAndStatic = None
    LINE_OF_FIRE_AVAILABLE = False

TAG = "[streaming_svetofor]"
RED_DISTANCE = 50.0
YELLOW_ANGLE = 70.0
UPDATE_INTERVAL = 0.1
BASE_SIZE = 28.0
BASE_GAP = 8.0
TEXTURE_PATH = "gui/maps/streaming_svetofor/circle.dds"

_DEFAULT_CONFIG = {
    "x": 759.0,
    "y": 431.0,
    "scale": 1.0,
}

_config = dict(_DEFAULT_CONFIG)
_in_battle = False
_callback_id = None
_red_icon = None
_yellow_icon = None
_gui_ready = False


def _as_text(value):
    if value is None:
        return ""
    if isinstance(value, unicode):
        return value.encode("utf-8")
    return str(value)


def _config_path():
    return os.path.join(
        os.getcwd(), "mods", "configs", "streaming_svetofor", "config.json"
    )


def _legacy_config_path():
    return os.path.join(os.getcwd(), "mods", "configs", "svetofor_config.json")


def _read_json(path):
    if not os.path.isfile(path):
        return None
    try:
        with open(path, "rb") as handle:
            data = json.loads(handle.read().decode("utf-8"))
        if isinstance(data, dict):
            return data
    except Exception as error:
        print(TAG + " config error: " + _as_text(error))
    return None


def _apply_layout(data):
    if not isinstance(data, dict):
        return
    try:
        if data.get("x") is not None:
            _config["x"] = float(data.get("x"))
        if data.get("y") is not None:
            _config["y"] = float(data.get("y"))
        if data.get("scale") is not None:
            scale = float(data.get("scale"))
            if scale > 0.1:
                _config["scale"] = scale
    except Exception as error:
        print(TAG + " layout error: " + _as_text(error))


def _load_config():
    _config["x"] = _DEFAULT_CONFIG["x"]
    _config["y"] = _DEFAULT_CONFIG["y"]
    _config["scale"] = _DEFAULT_CONFIG["scale"]
    own = _read_json(_config_path())
    if own:
        _apply_layout(own)
        return
    legacy = _read_json(_legacy_config_path())
    if legacy:
        _apply_layout(legacy)


def _team_of(info):
    if info is None:
        return None
    try:
        if hasattr(info, "has_key") and info.has_key("team"):
            return info["team"]
    except Exception:
        pass
    try:
        return info["team"]
    except Exception:
        pass
    return getattr(info, "team", None)


def _is_alive(vehicle):
    checker = getattr(vehicle, "isAlive", None)
    if checker is None:
        return bool(getattr(vehicle, "isCrewActive", True))
    try:
        if callable(checker):
            return bool(checker())
        return bool(checker)
    except Exception:
        return False


def _vehicle_from_item(item):
    if item is None:
        return None
    if hasattr(item, "publicInfo") and hasattr(item, "id"):
        return item
    try:
        entity_id = int(item)
    except Exception:
        return None
    try:
        return BigWorld.entity(entity_id)
    except Exception:
        return None


def _iter_vehicles(player):
    seen = set()
    vehicles = getattr(player, "vehicles", None)
    items = []
    if isinstance(vehicles, dict):
        items = vehicles.values()
    elif vehicles:
        items = vehicles
    for item in items:
        vehicle = _vehicle_from_item(item)
        if vehicle is None:
            continue
        vehicle_id = getattr(vehicle, "id", None)
        if vehicle_id in seen:
            continue
        seen.add(vehicle_id)
        yield vehicle
    if seen:
        return
    arena = getattr(player, "arena", None)
    arena_vehicles = getattr(arena, "vehicles", None) if arena is not None else None
    if not isinstance(arena_vehicles, dict):
        return
    for vehicle_id in arena_vehicles:
        vehicle = _vehicle_from_item(vehicle_id)
        if vehicle is None:
            continue
        yield vehicle


def _node_position(vehicle, node_name):
    try:
        model = getattr(vehicle, "model", None)
        if model is not None:
            node = model.node(node_name)
            if node is not None:
                return node.position
    except Exception:
        pass
    return getattr(vehicle, "position", None)


def _is_in_line_of_fire(player_vehicle, enemy_vehicle):
    if not LINE_OF_FIRE_AVAILABLE or collideDynamicAndStatic is None:
        return False
    try:
        gun_start = _node_position(player_vehicle, "gun")
        gun_end = _node_position(enemy_vehicle, "hull")
        if gun_start is None or gun_end is None:
            return False
        exclude_ids = (player_vehicle.id, enemy_vehicle.id)
        collision = collideDynamicAndStatic(gun_start, gun_end, exclude_ids)
        if collision is None:
            return True
        hit = None
        try:
            hit = collision[1]
        except Exception:
            hit = None
        if hit is not None and getattr(hit, "entity", None) is enemy_vehicle:
            return True
        return False
    except Exception:
        return False


def _scan_threats():
    red = False
    yellow = False
    player = BigWorld.player()
    if player is None or not hasattr(player, "team"):
        return red, yellow
    current = None
    getter = getattr(player, "getVehicleAttached", None)
    if callable(getter):
        try:
            current = getter()
        except Exception:
            current = None
    if current is None or not getattr(current, "isStarted", False):
        return red, yellow
    try:
        player_mat = Math.Matrix(current.matrix)
        player_pos = player_mat.translation
        forward = player_mat.applyToAxis(2)
    except Exception:
        return red, yellow

    player_team = player.team
    for vehicle in _iter_vehicles(player):
        try:
            if not hasattr(vehicle, "id") or not hasattr(vehicle, "publicInfo"):
                continue
            if not _is_alive(vehicle):
                continue
            team = _team_of(vehicle.publicInfo)
            if team is None or team == player_team:
                continue
            enemy_mat = Math.Matrix(vehicle.matrix)
            enemy_pos = enemy_mat.translation
            to_enemy = enemy_pos - player_pos
            distance = to_enemy.length
            if distance <= RED_DISTANCE:
                red = True
                continue
            angle_deg = 0.0
            if distance > 0.1:
                direction = Math.Vector3(to_enemy)
                direction.normalise()
                dot = forward.dot(direction)
                if dot > 1.0:
                    dot = 1.0
                elif dot < -1.0:
                    dot = -1.0
                angle_deg = math.degrees(math.acos(dot))
            if angle_deg >= YELLOW_ANGLE and _is_in_line_of_fire(current, vehicle):
                yellow = True
        except Exception:
            continue
        if red and yellow:
            break
    return red, yellow


def _screen_size():
    if GUI is not None:
        try:
            width, height = GUI.screenResolution()
            return float(width), float(height)
        except Exception:
            pass
    try:
        return float(BigWorld.screenWidth()), float(BigWorld.screenHeight())
    except Exception:
        return 1920.0, 1080.0


def _pixel_to_clip(x, y, width, height):
    clip_x = (float(x) / width) * 2.0 - 1.0
    clip_y = 1.0 - (float(y) / height) * 2.0
    return clip_x, clip_y


def _make_icon(colour):
    icon = GUI.Simple(TEXTURE_PATH)
    icon.materialFX = "BLEND"
    icon.widthMode = "PIXEL"
    icon.heightMode = "PIXEL"
    icon.horizontalPositionMode = "CLIP"
    icon.verticalPositionMode = "CLIP"
    icon.horizontalAnchor = "LEFT"
    icon.verticalAnchor = "TOP"
    icon.colour = colour
    icon.visible = False
    GUI.addRoot(icon)
    return icon


def _layout_icons():
    if _red_icon is None or _yellow_icon is None:
        return
    width, height = _screen_size()
    scale = float(_config.get("scale") or 1.0)
    size = max(12.0, BASE_SIZE * scale)
    gap = max(4.0, BASE_GAP * scale)
    origin_x = float(_config.get("x") or 0.0)
    origin_y = float(_config.get("y") or 0.0)
    red_x, red_y = _pixel_to_clip(origin_x, origin_y, width, height)
    yellow_x, yellow_y = _pixel_to_clip(origin_x + size + gap, origin_y, width, height)
    _red_icon.width = size
    _red_icon.height = size
    _yellow_icon.width = size
    _yellow_icon.height = size
    _red_icon.position = (red_x, red_y, 0.4)
    _yellow_icon.position = (yellow_x, yellow_y, 0.4)


def _ensure_gui():
    global _red_icon, _yellow_icon, _gui_ready
    if GUI is None:
        return False
    if _gui_ready and _red_icon is not None and _yellow_icon is not None:
        _layout_icons()
        return True
    try:
        _red_icon = _make_icon((220, 36, 36, 255))
        _yellow_icon = _make_icon((235, 196, 32, 255))
        _gui_ready = True
        _layout_icons()
        return True
    except Exception as error:
        print(TAG + " gui error: " + _as_text(error))
        _destroy_gui()
        return False


def _set_visible(icon, visible):
    if icon is None:
        return
    try:
        icon.visible = bool(visible)
    except Exception:
        pass


def _hide_icons():
    _set_visible(_red_icon, False)
    _set_visible(_yellow_icon, False)


def _destroy_gui():
    global _red_icon, _yellow_icon, _gui_ready
    for icon in (_red_icon, _yellow_icon):
        if icon is None or GUI is None:
            continue
        try:
            GUI.delRoot(icon)
        except Exception:
            pass
    _red_icon = None
    _yellow_icon = None
    _gui_ready = False


def _cancel_tick():
    global _callback_id
    if _callback_id is None:
        return
    try:
        BigWorld.cancelCallback(_callback_id)
    except Exception:
        pass
    _callback_id = None


def _tick():
    global _callback_id
    _callback_id = None
    if not _in_battle:
        return
    try:
        if _ensure_gui():
            red, yellow = _scan_threats()
            _set_visible(_red_icon, red)
            _set_visible(_yellow_icon, yellow)
    except Exception as error:
        print(TAG + " tick error: " + _as_text(error))
    if _in_battle:
        _callback_id = BigWorld.callback(UPDATE_INTERVAL, _tick)


def _start_battle(*_args, **_kwargs):
    global _in_battle
    _load_config()
    _in_battle = True
    _cancel_tick()
    _tick()


def _stop_battle(*_args, **_kwargs):
    global _in_battle
    _in_battle = False
    _cancel_tick()
    _hide_icons()
    _destroy_gui()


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
