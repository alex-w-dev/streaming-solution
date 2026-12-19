# -*- coding: utf-8 -*-
"""Локальная инъекция проекционных декалей в слоты танка без покупки. Python 2.7."""

import json
import os
import threading
import types

import BigWorld
from PlayerEvents import g_playerEvents

try:
    from CurrentVehicle import g_currentVehicle
except Exception:
    g_currentVehicle = None

TAG = "[streaming_decals]"
HANGAR_URL = "http://127.0.0.1:3000/api/game/decals/hangar"
HANGAR_TIMEOUT = 2.0
POLL_INTERVAL = 0.5
DUMP_INTERVAL = 5.0

_config = {
    "enabled": True,
    "decals": [],
    "vehicles": {},
}
_item_ids = {}
_hooks_ready = False
_logged = set()
_config_mtime = 0
_images_mtime = {}
_dump_lock = threading.Lock()
_last_dump_key = None
SLOT_PARTS = ("chassis", "hull", "turret", "gun")


def _as_text(value):
    if value is None:
        return ""
    if isinstance(value, unicode):
        return value.encode("utf-8")
    return str(value)


def _config_dir():
    return os.path.join(os.getcwd(), "mods", "configs", "streaming_decals")


def _config_path():
    return os.path.join(_config_dir(), "config.json")


def _images_dir():
    return os.path.join(_config_dir(), "images")


def _fallback_path():
    base = os.environ.get("LOCALAPPDATA") or os.getcwd()
    folder = os.path.join(base, "streaming-solution")
    if not os.path.isdir(folder):
        try:
            os.makedirs(folder)
        except Exception:
            pass
    return os.path.join(folder, "hangar-decals.json")


def _res_mods_root():
    paths_xml = os.path.join(os.getcwd(), "paths.xml")
    version = None
    if os.path.isfile(paths_xml):
        try:
            with open(paths_xml, "rb") as handle:
                text = handle.read().decode("utf-8", "replace")
            marker = "./res_mods/"
            start = text.find(marker)
            if start >= 0:
                start += len(marker)
                end = start
                while end < len(text) and (text[end].isdigit() or text[end] == "."):
                    end += 1
                version = text[start:end].strip(".")
        except Exception:
            version = None
    if not version:
        version = "1.47.0.0"
    return os.path.join(os.getcwd(), "res_mods", version)


def _file_mtime(path):
    try:
        return os.path.getmtime(path)
    except Exception:
        return 0


def _migrate_legacy(data):
    slots = data.get("slots")
    if not isinstance(slots, dict):
        return data
    front = slots.get("front") if isinstance(slots.get("front"), dict) else {}
    carrier = _as_text(front.get("carrierTexture") or "").replace("\\", "/")
    if not carrier:
        carrier = "gui/maps/vehicles/decals/projection_decals/cool/projection_decal_05.dds"
    return {
        "enabled": data.get("enabled", True),
        "decals": [
            {
                "id": "avatar",
                "name": "avatar",
                "image": "avatar.dds",
                "carrierTexture": carrier,
            }
        ],
        "vehicles": {},
    }


def _load_config():
    path = _config_path()
    if not os.path.isfile(path):
        return
    try:
        with open(path, "rb") as handle:
            data = json.loads(handle.read().decode("utf-8"))
        if not isinstance(data, dict):
            return
        if not isinstance(data.get("decals"), list):
            data = _migrate_legacy(data)
        if "enabled" in data:
            _config["enabled"] = bool(data.get("enabled"))
        decals = data.get("decals")
        _config["decals"] = decals if isinstance(decals, list) else []
        vehicles = data.get("vehicles")
        _config["vehicles"] = vehicles if isinstance(vehicles, dict) else {}
    except Exception as error:
        print(TAG + " config error: " + _as_text(error))


def _decal_by_id(decal_id):
    for item in _config.get("decals") or []:
        if isinstance(item, dict) and _as_text(item.get("id") or "") == decal_id:
            return item
    return None


def _our_item_ids():
    return set(_resolve_item_ids().values())


def _reload_textures(paths):
    if not paths:
        return
    try:
        import ResMgr

        for path in paths:
            try:
                ResMgr.purge(path, True)
            except Exception:
                try:
                    ResMgr.purge(path)
                except Exception:
                    pass
    except Exception as error:
        print(TAG + " purge error: " + _as_text(error))
    try:
        reload_fn = getattr(BigWorld, "reloadTextures", None)
        if callable(reload_fn):
            reload_fn()
    except Exception as error:
        print(TAG + " reloadTextures error: " + _as_text(error))


def _sync_textures(force=False):
    """Держим DDS носителей в res_mods — инъекция ссылается на эти item id."""
    if not _config.get("enabled"):
        return False
    changed = False
    purged = []
    for item in _config.get("decals") or []:
        if not isinstance(item, dict):
            continue
        decal_id = _as_text(item.get("id") or "").strip()
        image_name = _as_text(item.get("image") or "").strip()
        carrier = _as_text(item.get("carrierTexture") or "").strip().replace("\\", "/")
        if not decal_id or not image_name or not carrier:
            continue
        source = os.path.join(_images_dir(), image_name)
        if not os.path.isfile(source):
            continue
        mtime = _file_mtime(source)
        if not force and _images_mtime.get(decal_id) == mtime:
            continue
        target = os.path.join(_res_mods_root(), carrier.replace("/", os.sep))
        parent = os.path.dirname(target)
        if not os.path.isdir(parent):
            try:
                os.makedirs(parent)
            except Exception:
                continue
        try:
            import shutil

            shutil.copy2(source, target)
            _images_mtime[decal_id] = mtime
            purged.append(carrier)
            changed = True
            print(TAG + " texture " + decal_id + " -> " + carrier)
        except Exception as error:
            print(TAG + " texture error " + decal_id + ": " + _as_text(error))
    if changed:
        _reload_textures(purged)
        _delayed_clear_items()
    return changed


def _override(holder, name, wrapper):
    target = getattr(holder, name)
    if isinstance(target, staticmethod):
        original = target.__func__
        wrapped = staticmethod(lambda *a, **kw: wrapper(original, *a, **kw))
    elif isinstance(target, classmethod):
        original = target.__func__
        wrapped = classmethod(lambda cls, *a, **kw: wrapper(original, cls, *a, **kw))
    elif isinstance(target, types.FunctionType):
        original = target
        wrapped = staticmethod(lambda *a, **kw: wrapper(original, *a, **kw))
    else:
        original = target
        wrapped = lambda *a, **kw: wrapper(original, *a, **kw)
    setattr(holder, name, wrapped)
    return original


def _resolve_item_ids():
    global _item_ids
    if _item_ids:
        return _item_ids
    try:
        from items.vehicles import g_cache

        cache = g_cache.customization20()
        projection = getattr(cache, "projection_decals", None) or {}
    except Exception as error:
        print(TAG + " cache error: " + _as_text(error))
        return {}

    found = {}
    for item in _config.get("decals") or []:
        if not isinstance(item, dict):
            continue
        decal_id = _as_text(item.get("id") or "").strip()
        needle = _as_text(item.get("carrierTexture") or "").replace("\\", "/").lower()
        if not decal_id or not needle:
            continue
        for item_id, proj in projection.iteritems():
            texture = _as_text(getattr(proj, "texture", "") or "").replace("\\", "/").lower()
            if needle and needle in texture:
                found[decal_id] = int(item_id)
                print(TAG + " item " + decal_id + " id=" + str(item_id) + " tex=" + texture)
                break
        if decal_id not in found:
            print(TAG + " item not found for " + decal_id + " (" + needle + ")")
    _item_ids = found
    return _item_ids


def _slot_tags(slot):
    tags = set()
    for attr in ("matchingTags", "tags", "tagsSet", "addTags"):
        value = getattr(slot, attr, None)
        if not value:
            continue
        if isinstance(value, (list, tuple, set)):
            for item in value:
                tags.add(_as_text(item).lower())
        else:
            tags.add(_as_text(value).lower())
    for attr in ("matchingTag", "directionTag", "formfactorTag"):
        value = getattr(slot, attr, None)
        if value is not None:
            tags.add(_as_text(value).lower())
    joined = " ".join(tags)
    for part in joined.replace("|", " ").replace(",", " ").split():
        tags.add(part.strip().lower())
    return tags


def _slot_id(slot):
    for attr in ("slotId", "id", "slotID"):
        value = getattr(slot, attr, None)
        if value is not None:
            try:
                return int(value)
            except Exception:
                continue
    descriptor = getattr(slot, "descriptor", None)
    if descriptor is not None and descriptor is not slot:
        return _slot_id(descriptor)
    return None


def _slot_hidden(slot):
    for holder in (slot, getattr(slot, "descriptor", None)):
        if holder is None:
            continue
        if getattr(holder, "hiddenForUser", False):
            return True
    return False


def _vehicle_descriptor(obj):
    if obj is None:
        return None
    hull = getattr(obj, "hull", None)
    if hull is not None and hasattr(hull, "slotsAnchors"):
        return obj
    for attr in (
        "descriptor",
        "typeDescriptor",
        "_descriptor",
        "_HangarVehicleAppearance__vDesc",
        "_vehicle",
    ):
        value = getattr(obj, attr, None)
        if value is None or value is obj:
            continue
        nested = _vehicle_descriptor(value)
        if nested is not None and getattr(nested, "hull", None) is not None:
            return nested
    return obj


def _split_type_name(type_name):
    text = _as_text(type_name)
    if ":" in text:
        nation, tag = text.split(":", 1)
        return nation, tag
    return "", text


def _vehicle_name(v_desc):
    if v_desc is None:
        return "?"
    name = getattr(v_desc, "name", None)
    if not name:
        type_desc = getattr(v_desc, "type", None)
        name = getattr(type_desc, "name", None)
    return _as_text(name or "?")


def _vehicle_key_from_desc(v_desc):
    nation, tag = _split_type_name(_vehicle_name(v_desc))
    if nation and tag:
        return nation + ":" + tag
    return _vehicle_name(v_desc)


def _log_once(key, message):
    if key in _logged:
        return
    _logged.add(key)
    print(TAG + " " + message)


def _iter_projection_slots(v_desc):
    result = []
    v_desc = _vehicle_descriptor(v_desc)
    if v_desc is None:
        return result
    seen = set()

    def add_slot(slot, part_name):
        if slot is None:
            return
        slot_type = _as_text(getattr(slot, "type", "") or "").lower()
        if slot_type and slot_type != "projectiondecal":
            return
        slot_id = _slot_id(slot)
        if slot_id is None or slot_id == 0 or slot_id in seen:
            return
        if _slot_hidden(slot):
            return
        seen.add(slot_id)
        result.append((slot, part_name))

    for part_name in SLOT_PARTS:
        part = getattr(v_desc, part_name, None)
        if part is None:
            continue
        bundle = getattr(part, "slotsAnchors", None)
        if not bundle:
            continue
        for slot in bundle:
            add_slot(slot, part_name)
    return result


def _slot_ids_on_vehicle(v_desc):
    return set(_slot_id(slot) for slot, _part in _iter_projection_slots(v_desc) if _slot_id(slot))


def _is_own_appearance(appearance):
    """В бою — только свой танк; в ангаре хук Vehicle уже фильтрует текущий."""
    try:
        player = BigWorld.player()
        if player is None:
            return True
        player_vehicle_id = getattr(player, "playerVehicleID", None)
        if player_vehicle_id:
            for attr in ("id", "_vehicleId", "vehicleID"):
                value = getattr(appearance, attr, None)
                if value == player_vehicle_id:
                    return True
            vehicle = getattr(appearance, "_vehicle", None) or getattr(appearance, "vehicle", None)
            if vehicle is not None and getattr(vehicle, "id", None) == player_vehicle_id:
                return True
            return False
    except Exception:
        pass
    return True


def _delayed_clear_items():
    global _item_ids
    _item_ids = {}


def _vehicle_cd(original_outfit, v_desc):
    vehicle_cd = getattr(original_outfit, "vehicleCD", None)
    if vehicle_cd:
        return vehicle_cd
    v_desc = _vehicle_descriptor(v_desc)
    if v_desc is None:
        return None
    make_cd = getattr(v_desc, "makeCompactDescr", None)
    if callable(make_cd):
        try:
            return make_cd()
        except Exception:
            pass
    return getattr(getattr(v_desc, "type", None), "compactDescr", None)


def _pack_outfit_component(original_outfit):
    """Outfit хранит стиль в pack(): styleId, уровень прогрессии и серийник."""
    pack = getattr(original_outfit, "pack", None)
    if callable(pack):
        return pack()
    if hasattr(original_outfit, "projection_decals") and hasattr(original_outfit, "styleId"):
        copier = getattr(original_outfit, "copy", None)
        if callable(copier):
            return copier()
        return original_outfit
    str_cd = getattr(original_outfit, "strCD", None) or getattr(original_outfit, "strCompactDescr", None)
    if str_cd:
        from items.customizations import parseOutfitDescr

        return parseOutfitDescr(str_cd)
    make_cd = getattr(original_outfit, "makeCompDescr", None)
    if callable(make_cd):
        from items.customizations import parseOutfitDescr

        return parseOutfitDescr(make_cd())
    return None


def _rebuild_outfit(component, original_outfit, v_desc):
    from vehicle_outfit.outfit import Outfit

    kwargs = {"component": component}
    vehicle_cd = _vehicle_cd(original_outfit, v_desc)
    if vehicle_cd is not None:
        kwargs["vehicleCD"] = vehicle_cd
    for flag in ("isClanHidden", "isMarksOnGunHidden"):
        value = getattr(original_outfit, flag, None)
        if value is not None:
            kwargs[flag] = value
    try:
        return Outfit(**kwargs)
    except TypeError:
        if vehicle_cd is not None:
            return Outfit(component=component, vehicleCD=vehicle_cd)
        return Outfit(component=component)


def _placements_for_vehicle(v_desc):
    key = _vehicle_key_from_desc(v_desc)
    raw = (_config.get("vehicles") or {}).get(key)
    if not isinstance(raw, list):
        return []
    result = []
    used = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        decal_id = _as_text(item.get("decalId") or "").strip()
        try:
            slot_id = int(item.get("slotId"))
        except Exception:
            continue
        if not decal_id or slot_id <= 0 or slot_id in used:
            continue
        used.add(slot_id)
        result.append((decal_id, slot_id))
    return result


def _make_component(item_id, slot_id):
    from items.customizations import ProjectionDecalComponent

    try:
        return ProjectionDecalComponent(
            id=item_id,
            slotId=slot_id,
            scaleFactorId=0,
        )
    except TypeError:
        return ProjectionDecalComponent(item_id, 0, slot_id, 0)


def _build_components(v_desc):
    item_ids = _resolve_item_ids()
    if not item_ids:
        return []
    v_desc = _vehicle_descriptor(v_desc)
    veh_name = _vehicle_name(v_desc)
    placements = _placements_for_vehicle(v_desc)
    if not placements:
        return []
    available = _slot_ids_on_vehicle(v_desc)
    if not available:
        _log_once(
            "noslots:" + veh_name,
            "no projection slots on vehicle " + veh_name + " descr=" + _as_text(type(v_desc)),
        )
        return []
    _log_once(
        "slots:" + veh_name,
        "slots " + veh_name + " count=" + str(len(available)),
    )
    components = []
    try:
        from items.customizations import ProjectionDecalComponent
        _ = ProjectionDecalComponent
    except Exception as error:
        print(TAG + " ProjectionDecalComponent import error: " + _as_text(error))
        return []

    for decal_id, slot_id in placements:
        decal = _decal_by_id(decal_id)
        if decal is None:
            continue
        image_name = _as_text(decal.get("image") or "").strip()
        if not image_name:
            continue
        image_path = os.path.join(_images_dir(), image_name)
        if not os.path.isfile(image_path):
            continue
        item_id = item_ids.get(decal_id)
        if item_id is None:
            continue
        if slot_id not in available:
            _log_once(
                "badslot:" + veh_name + ":" + str(slot_id),
                "slot " + str(slot_id) + " missing on " + veh_name,
            )
            continue
        try:
            component = _make_component(item_id, slot_id)
        except Exception as error:
            print(TAG + " component error " + decal_id + ": " + _as_text(error))
            continue
        components.append(component)
        _log_once(
            "inject:" + veh_name + ":" + decal_id + ":" + str(slot_id),
            "inject " + decal_id + " item=" + str(item_id) + " slotId=" + str(slot_id) + " veh=" + veh_name,
        )
    return components


def _inject_outfit(original_outfit, v_desc):
    if not _config.get("enabled"):
        return original_outfit
    if original_outfit is None:
        return original_outfit
    try:
        parsed = _pack_outfit_component(original_outfit)
    except Exception as error:
        print(TAG + " pack outfit error: " + _as_text(error))
        return original_outfit
    if parsed is None:
        print(TAG + " pack outfit returned empty component")
        return original_outfit

    try:
        existing = list(getattr(parsed, "projection_decals", []) or [])
        our_ids = _our_item_ids()
        kept = []
        had_ours = False
        for item in existing:
            item_id = getattr(item, "id", None)
            if item_id in our_ids:
                had_ours = True
                continue
            kept.append(item)
        components = _build_components(v_desc)
        if not components and not had_ours:
            return original_outfit
        parsed.projection_decals = kept + components
        rebuilt = _rebuild_outfit(parsed, original_outfit, v_desc)
        style_id = getattr(rebuilt, "id", None) or getattr(parsed, "styleId", None) or 0
        _log_once(
            "style:" + _vehicle_name(_vehicle_descriptor(v_desc)) + ":" + str(style_id),
            "keep style=" + _as_text(style_id) + " veh=" + _vehicle_name(_vehicle_descriptor(v_desc)),
        )
        return rebuilt
    except Exception as error:
        print(TAG + " inject error: " + _as_text(error))
        return original_outfit


def _hook_compound_appearance():
    try:
        from vehicle_systems.CompoundAppearance import CompoundAppearance
    except Exception as error:
        print(TAG + " CompoundAppearance import error: " + _as_text(error))
        return

    def prepare(base, self, outfit_cd):
        outfit = base(self, outfit_cd)
        try:
            if not _is_own_appearance(self):
                return outfit
            v_desc = _vehicle_descriptor(self)
            if v_desc is None or getattr(v_desc, "hull", None) is None:
                vehicle = getattr(self, "_vehicle", None)
                v_desc = _vehicle_descriptor(vehicle)
            return _inject_outfit(outfit, v_desc)
        except Exception as error:
            print(TAG + " prepareOutfit error: " + _as_text(error))
            return outfit

    for method_name in ("_prepareOutfit", "prepareOutfit"):
        if hasattr(CompoundAppearance, method_name):
            try:
                _override(CompoundAppearance, method_name, prepare)
                print(TAG + " hooked CompoundAppearance." + method_name)
                break
            except Exception as error:
                print(TAG + " hook prepare failed: " + _as_text(error))

    def apply_outfit(base, self, *args, **kwargs):
        try:
            if _is_own_appearance(self):
                injected = _inject_outfit(
                    getattr(self, "outfit", None),
                    _vehicle_descriptor(self),
                )
                if injected is not None:
                    for attr in (
                        "_CommonTankAppearance__outfit",
                        "_CompoundAppearance__outfit",
                        "outfit",
                    ):
                        try:
                            setattr(self, attr, injected)
                        except Exception:
                            pass
        except Exception as error:
            print(TAG + " applyOutfit pre error: " + _as_text(error))
        return base(self, *args, **kwargs)

    for method_name in (
        "_CompoundAppearance__applyVehicleOutfit",
        "_applyVehicleOutfit",
        "applyVehicleOutfit",
    ):
        if hasattr(CompoundAppearance, method_name):
            try:
                _override(CompoundAppearance, method_name, apply_outfit)
                print(TAG + " hooked CompoundAppearance." + method_name)
                break
            except Exception as error:
                print(TAG + " hook apply failed: " + _as_text(error))


def _hook_gui_vehicle():
    try:
        from gui.shared.gui_items.Vehicle import Vehicle
    except Exception as error:
        print(TAG + " gui Vehicle import error: " + _as_text(error))
        return

    def get_outfit(base, self, *args, **kwargs):
        outfit = base(self, *args, **kwargs)
        try:
            is_current = False
            if g_currentVehicle is not None:
                current = getattr(g_currentVehicle, "item", None)
                if current is self:
                    is_current = True
                elif current is not None and getattr(current, "intCD", None) == getattr(self, "intCD", None):
                    is_current = True
            in_inventory = bool(getattr(self, "isInInventory", False) or getattr(self, "invID", 0))
            if not is_current and not in_inventory:
                return outfit
            return _inject_outfit(outfit, _vehicle_descriptor(self))
        except Exception as error:
            print(TAG + " getOutfit error: " + _as_text(error))
            return outfit

    for method_name in ("getOutfit", "_Vehicle__getOutfit"):
        if hasattr(Vehicle, method_name):
            try:
                _override(Vehicle, method_name, get_outfit)
                print(TAG + " hooked Vehicle." + method_name)
                break
            except Exception as error:
                print(TAG + " hook Vehicle failed: " + _as_text(error))


def _hook_hangar_appearance():
    try:
        from gui.hangar_vehicle_appearance import HangarVehicleAppearance
    except Exception as error:
        print(TAG + " HangarVehicleAppearance import error: " + _as_text(error))
        return

    def get_vehicle_outfit(base, self, vehicle, *args, **kwargs):
        outfit = base(self, vehicle, *args, **kwargs)
        try:
            return _inject_outfit(outfit, _vehicle_descriptor(vehicle) or _vehicle_descriptor(self))
        except Exception as error:
            print(TAG + " hangar getOutfit error: " + _as_text(error))
            return outfit

    for method_name in (
        "_HangarVehicleAppearance__getVehicleOutfit",
        "_getVehicleOutfit",
    ):
        if hasattr(HangarVehicleAppearance, method_name):
            try:
                _override(HangarVehicleAppearance, method_name, get_vehicle_outfit)
                print(TAG + " hooked HangarVehicleAppearance." + method_name)
                break
            except Exception as error:
                print(TAG + " hook hangar outfit failed: " + _as_text(error))

    def apply_customization(base, self, outfit, *args, **kwargs):
        try:
            injected = _inject_outfit(outfit, _vehicle_descriptor(self))
            if injected is not None:
                outfit = injected
        except Exception as error:
            print(TAG + " hangar apply error: " + _as_text(error))
        return base(self, outfit, *args, **kwargs)

    for method_name in (
        "_HangarVehicleAppearance__applyCustomization",
        "updateCustomization",
    ):
        if hasattr(HangarVehicleAppearance, method_name):
            try:
                _override(HangarVehicleAppearance, method_name, apply_customization)
                print(TAG + " hooked HangarVehicleAppearance." + method_name)
            except Exception as error:
                print(TAG + " hook hangar apply failed: " + _as_text(error))


def _install_hooks():
    global _hooks_ready
    if _hooks_ready:
        return
    _hook_compound_appearance()
    _hook_gui_vehicle()
    _hook_hangar_appearance()
    _hooks_ready = True
    print(TAG + " hooks installed")


def _refresh_hangar():
    try:
        if g_currentVehicle is None or getattr(g_currentVehicle, "item", None) is None:
            return
        hangar_space = getattr(g_currentVehicle, "hangarSpace", None)
        outfit = None
        item = g_currentVehicle.item
        getter = getattr(item, "getOutfit", None)
        if callable(getter):
            try:
                outfit = getter()
            except Exception:
                outfit = None
        if hangar_space is not None and outfit is not None and hasattr(hangar_space, "updateVehicleOutfit"):
            hangar_space.updateVehicleOutfit(outfit)
            return
        if hasattr(g_currentVehicle, "refreshModel"):
            g_currentVehicle.refreshModel()
        elif hasattr(g_currentVehicle, "updateVehicle"):
            g_currentVehicle.updateVehicle()
    except Exception as error:
        print(TAG + " hangar refresh error: " + _as_text(error))


def _hangar_vehicle_payload(item):
    if item is None:
        return None
    type_name = getattr(item, "name", "") or ""
    nation = _as_text(getattr(item, "nation", "") or "")
    parsed_nation, tag = _split_type_name(type_name)
    if not nation:
        nation = parsed_nation
    user_name = getattr(item, "userName", None) or getattr(item, "shortUserName", None) or tag
    level = getattr(item, "level", None)
    v_desc = _vehicle_descriptor(item)
    slots = []
    for slot, part_name in _iter_projection_slots(v_desc):
        slot_id = _slot_id(slot)
        if slot_id is None:
            continue
        tags = sorted(_slot_tags(slot))
        slots.append(
            {
                "slotId": slot_id,
                "part": part_name,
                "tags": tags,
            }
        )
    if not nation or not tag:
        return None
    return {
        "nation": nation,
        "tag": tag,
        "name": _as_text(user_name),
        "level": int(level) if level else None,
        "slots": slots,
    }


def _inventory_vehicles():
    try:
        from helpers import dependency
        from skeletons.gui.shared import IItemsCache
        from gui.shared.utils.requesters import REQ_CRITERIA

        items_cache = dependency.instance(IItemsCache)
        vehicles = items_cache.items.getVehicles(REQ_CRITERIA.INVENTORY)
    except Exception as error:
        print(TAG + " inventory error: " + _as_text(error))
        return []
    if vehicles is None:
        return []
    if isinstance(vehicles, dict):
        return list(vehicles.itervalues())
    try:
        return list(vehicles)
    except Exception:
        return []


def _hangar_snapshot():
    current = None
    if g_currentVehicle is not None:
        current_item = getattr(g_currentVehicle, "item", None)
        payload = _hangar_vehicle_payload(current_item)
        if payload:
            current = {
                "nation": payload["nation"],
                "tag": payload["tag"],
                "name": payload["name"],
                "level": payload["level"],
            }
    vehicles = []
    seen = set()
    for item in _inventory_vehicles():
        payload = _hangar_vehicle_payload(item)
        if not payload:
            continue
        key = payload["nation"] + ":" + payload["tag"]
        if key in seen:
            continue
        seen.add(key)
        vehicles.append(payload)
    vehicles.sort(key=lambda item: ((item.get("level") or 0) * -1, item.get("name") or ""))
    return {"current": current, "vehicles": vehicles}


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


def _post_hangar(payload):
    body = json.dumps(payload, ensure_ascii=True)
    try:
        import urllib2

        request = urllib2.Request(HANGAR_URL, body, {"Content-Type": "application/json"})
        response = urllib2.urlopen(request, timeout=HANGAR_TIMEOUT)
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


def _dump_hangar(*_a, **_k):
    global _last_dump_key
    try:
        player = BigWorld.player()
        if player is not None and getattr(player, "playerVehicleID", None):
            return
        snapshot = _hangar_snapshot()
        key = json.dumps(
            {
                "current": snapshot.get("current"),
                "count": len(snapshot.get("vehicles") or []),
                "tags": [item.get("nation") + ":" + item.get("tag") for item in snapshot.get("vehicles") or []],
            },
            ensure_ascii=True,
        )
        with _dump_lock:
            changed = key != _last_dump_key
            _last_dump_key = key
        worker = threading.Thread(target=_post_hangar, args=(snapshot,))
        worker.daemon = True
        worker.start()
        if changed:
            print(TAG + " hangar dump vehicles=" + str(len(snapshot.get("vehicles") or [])))
    except Exception as error:
        print(TAG + " hangar dump error: " + _as_text(error))


def _schedule_dump():
    _dump_hangar()
    BigWorld.callback(DUMP_INTERVAL, _schedule_dump)


def _poll_files():
    global _config_mtime
    try:
        mtime = _file_mtime(_config_path())
        config_changed = mtime and mtime != _config_mtime
        if config_changed:
            _config_mtime = mtime
            _load_config()
            _delayed_clear_items()
            _logged.clear()
        textures_changed = _sync_textures(force=config_changed)
        if config_changed or textures_changed:
            print(TAG + " live reload")
            _refresh_hangar()
            _dump_hangar()
    except Exception as error:
        print(TAG + " poll error: " + _as_text(error))
    BigWorld.callback(POLL_INTERVAL, _poll_files)


def init():
    global _config_mtime
    _load_config()
    _config_mtime = _file_mtime(_config_path())
    _sync_textures(force=True)
    try:
        _install_hooks()
    except Exception as error:
        print(TAG + " hooks error: " + _as_text(error))
    try:
        g_playerEvents.onAccountBecomePlayer += _on_account
        g_playerEvents.onAvatarReady += _on_avatar
    except Exception:
        pass
    if g_currentVehicle is not None:
        try:
            g_currentVehicle.onChanged += _on_current_vehicle
        except Exception:
            pass
    BigWorld.callback(1.0, _delayed_start)
    BigWorld.callback(POLL_INTERVAL, _poll_files)
    BigWorld.callback(DUMP_INTERVAL, _schedule_dump)
    try:
        from gui.mods import mod_streaming_decals_ui as hangar_ui

        hangar_ui.start()
    except Exception as error:
        print(TAG + " hangar UI error: " + _as_text(error))
    print(TAG + " loaded (entity mode)")


def _delayed_start():
    _load_config()
    _sync_textures(force=True)
    _delayed_clear_items()
    _resolve_item_ids()
    _refresh_hangar()
    _dump_hangar()


def _on_account(*_a, **_k):
    BigWorld.callback(1.0, _delayed_start)
    try:
        from gui.mods import mod_streaming_decals_ui as hangar_ui

        hangar_ui.on_account()
    except Exception:
        pass


def _on_avatar(*_a, **_k):
    BigWorld.callback(0.5, _resolve_item_ids)
    try:
        from gui.mods import mod_streaming_decals_ui as hangar_ui

        hangar_ui.on_avatar()
    except Exception:
        pass


def _on_current_vehicle(*_a, **_k):
    BigWorld.callback(0.3, _dump_hangar)


def fini():
    if g_currentVehicle is not None:
        try:
            g_currentVehicle.onChanged -= _on_current_vehicle
        except Exception:
            pass
    try:
        from gui.mods import mod_streaming_decals_ui as hangar_ui

        hangar_ui.stop()
    except Exception:
        pass
    print(TAG + " finalized")
