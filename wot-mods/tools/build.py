# -*- coding: utf-8 -*-
"""Сборка, установка, обновление и удаление локальных модов."""

from __future__ import print_function

import json
import os
import shutil
import sys
import zipfile

from game import client_version, configs_dir, game_dir, mods_dir, res_mods_dir
from python27 import compile_pyc, ensure_python27

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
DIST_DIR = os.path.join(ROOT_DIR, "dist")
MANIFEST_PATH = os.path.join(DIST_DIR, "install-manifest.json")

MODS = (
    {
        "id": "streaming-vehicle",
        "package": "streaming_vehicle_1.0.0.mtmod",
        "config_name": "streaming_vehicle",
        "entry": "mod_streaming_vehicle.py",
    },
    {
        "id": "streaming-antistream",
        "package": "streaming_antistream_1.0.0.mtmod",
        "config_name": "streaming_antistream",
        "entry": "mod_streaming_antistream.py",
    },
    {
        "id": "streaming-damage",
        "package": "streaming_damage_1.0.0.mtmod",
        "config_name": "streaming_damage",
        "entry": "mod_streaming_damage.py",
    },
    {
        "id": "streaming-decals",
        "package": "streaming_decals_1.0.0.mtmod",
        "config_name": "streaming_decals",
        "entry": "mod_streaming_decals.py",
    },
    {
        "id": "streaming-svetofor",
        "package": "streaming_svetofor_1.0.0.mtmod",
        "config_name": "streaming_svetofor",
        "entry": "mod_streaming_svetofor.py",
    },
)

ORIGINAL_SVETOFOR = "svetofor.mtmod"
DISABLED_SVETOFOR = "svetofor.mtmod.off"


def _mod_dir(mod):
    return os.path.join(ROOT_DIR, mod["id"])


def _read_manifest():
    if not os.path.isfile(MANIFEST_PATH):
        return None
    with open(MANIFEST_PATH, "rb") as handle:
        return json.loads(handle.read().decode("utf-8"))


def _write_manifest(data):
    if not os.path.isdir(DIST_DIR):
        os.makedirs(DIST_DIR)
    raw = json.dumps(data, indent=2, ensure_ascii=True)
    with open(MANIFEST_PATH, "wb") as handle:
        handle.write(raw.encode("utf-8"))


def _compile_mod(mod, python27):
    source_root = os.path.join(_mod_dir(mod), "res")
    stage = os.path.join(DIST_DIR, "stage", mod["id"])
    if os.path.isdir(stage):
        shutil.rmtree(stage)
    os.makedirs(stage)

    meta_src = os.path.join(_mod_dir(mod), "meta.xml")
    shutil.copy2(meta_src, os.path.join(stage, "meta.xml"))

    for dirpath, _dirnames, filenames in os.walk(source_root):
        for filename in filenames:
            source = os.path.join(dirpath, filename)
            relative = os.path.relpath(source, _mod_dir(mod))
            target = os.path.join(stage, relative)
            parent = os.path.dirname(target)
            if not os.path.isdir(parent):
                os.makedirs(parent)
            if filename.endswith(".py"):
                compile_pyc(python27, source, target + "c")
            else:
                shutil.copy2(source, target)
    return stage


def _pack_mod(mod, stage):
    if not os.path.isdir(DIST_DIR):
        os.makedirs(DIST_DIR)
    package_path = os.path.join(DIST_DIR, mod["package"])
    if os.path.isfile(package_path):
        os.remove(package_path)
    archive = zipfile.ZipFile(package_path, "w", compression=zipfile.ZIP_STORED)
    try:
        for dirpath, dirnames, filenames in os.walk(stage):
            dirnames.sort()
            relative_dir = os.path.relpath(dirpath, stage).replace("\\", "/")
            if relative_dir != ".":
                archive.write(dirpath, relative_dir + "/")
            for filename in sorted(filenames):
                source = os.path.join(dirpath, filename)
                relative = os.path.relpath(source, stage).replace("\\", "/")
                archive.write(source, relative)
    finally:
        archive.close()
    return package_path


def build():
    python27 = ensure_python27()
    packages = []
    for mod in MODS:
        stage = _compile_mod(mod, python27)
        packages.append(_pack_mod(mod, stage))
        print("Собран " + packages[-1])
    return packages


def _remove_installed(manifest):
    if not manifest:
        return
    for path in manifest.get("files") or []:
        if os.path.isfile(path):
            os.remove(path)
            print("Удалён " + path)


def _svetofor_paths(target_mods):
    return (
        os.path.join(target_mods, ORIGINAL_SVETOFOR),
        os.path.join(target_mods, DISABLED_SVETOFOR),
    )


def _disable_original_svetofor(target_mods):
    original, disabled = _svetofor_paths(target_mods)
    if os.path.isfile(original):
        if os.path.isfile(disabled):
            os.remove(disabled)
        os.rename(original, disabled)
        print("Оригинальный светофор отключён: " + disabled)
        return disabled
    if os.path.isfile(disabled):
        print("Оригинальный светофор уже отключён: " + disabled)
        return disabled
    return None


def _restore_original_svetofor(manifest):
    disabled = (manifest or {}).get("disabledOriginal")
    if not disabled:
        return
    original = disabled[: -len(".off")] if disabled.endswith(".off") else None
    if not original:
        return
    if os.path.isfile(disabled) and not os.path.isfile(original):
        os.rename(disabled, original)
        print("Оригинальный светофор возвращён: " + original)


def _seed_svetofor_config(config_target):
    if os.path.isfile(config_target):
        return False
    source = os.path.join(_mod_dir({"id": "streaming-svetofor"}), "config.json")
    data = {}
    if os.path.isfile(source):
        with open(source, "rb") as handle:
            loaded = json.loads(handle.read().decode("utf-8"))
        if isinstance(loaded, dict):
            data.update(loaded)
    legacy = os.path.join(configs_dir(), "svetofor_config.json")
    if os.path.isfile(legacy):
        with open(legacy, "rb") as handle:
            loaded = json.loads(handle.read().decode("utf-8"))
        if isinstance(loaded, dict):
            for key in ("x", "y", "scale"):
                if loaded.get(key) is not None:
                    data[key] = loaded.get(key)
    parent = os.path.dirname(config_target)
    if not os.path.isdir(parent):
        os.makedirs(parent)
    with open(config_target, "wb") as handle:
        handle.write(json.dumps(data, indent=2, ensure_ascii=True).encode("utf-8"))
    return True


def _cleanup_decals_legacy_ui(root, version):
    stale_config = os.path.join(configs_dir(root), "res_map", "streaming_decals.json")
    if os.path.isfile(stale_config):
        os.remove(stale_config)
        print("Удалён старый res_map декалей")

    target_root = res_mods_dir(root, version)
    for relative in (
        os.path.join("gui", "maps", "streaming_decals"),
        os.path.join("gui", "gameface", "mods", "StreamingDecals"),
    ):
        folder = os.path.join(target_root, relative)
        if os.path.isdir(folder):
            shutil.rmtree(folder)
            print("Удалены старые файлы UI декалей: " + folder)

    map_path = os.path.join(target_root, "gui", "unbound", "gen", "res_map.json")
    if not os.path.isfile(map_path):
        return
    with open(map_path, "rb") as handle:
        resource_map = json.loads(handle.read().decode("utf-8"))
    stale = []
    for key, item in resource_map.items():
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "")
        if "gui/gameface/mods/StreamingDecals/" in path:
            stale.append(key)
    if not stale:
        return
    for key in stale:
        resource_map.pop(key, None)
    ordered = [resource_map[key] for key in sorted(resource_map, key=lambda item: int(item, 16))]
    resource_map = dict((format(index, "x"), item) for index, item in enumerate(ordered))
    with open(map_path, "wb") as handle:
        handle.write(json.dumps(resource_map, ensure_ascii=True, separators=(",", ":")).encode("utf-8"))
    print("Из res_map убраны старые страницы декалей")


def _install_decals_assets(root, version, installed):
    mod = next(item for item in MODS if item["id"] == "streaming-decals")
    config_folder = os.path.join(configs_dir(root), mod["config_name"])
    images_folder = os.path.join(config_folder, "images")
    if not os.path.isdir(images_folder):
        os.makedirs(images_folder)

    assets = os.path.join(_mod_dir(mod), "assets")
    avatar_dds = os.path.join(assets, "stream-avatar.dds")
    avatar_png = os.path.join(assets, "stream-avatar.png")
    avatar_jpeg = os.path.join(assets, "stream-avatar.jpeg")
    if not os.path.isfile(avatar_dds) and os.path.isfile(avatar_jpeg):
        from dds import convert_image

        convert_image(avatar_jpeg, avatar_dds, 512)

    avatar_image = os.path.join(images_folder, "avatar.dds")
    avatar_preview = os.path.join(images_folder, "avatar.png")
    legacy_dds = os.path.join(images_folder, "front.dds")
    legacy_png = os.path.join(images_folder, "front.png")
    if os.path.isfile(legacy_dds) and not os.path.isfile(avatar_image):
        shutil.copy2(legacy_dds, avatar_image)
        installed.append(avatar_image)
    if os.path.isfile(legacy_png) and not os.path.isfile(avatar_preview):
        shutil.copy2(legacy_png, avatar_preview)
        installed.append(avatar_preview)
    if os.path.isfile(avatar_dds) and not os.path.isfile(avatar_image):
        shutil.copy2(avatar_dds, avatar_image)
        installed.append(avatar_image)
    if os.path.isfile(avatar_png) and not os.path.isfile(avatar_preview):
        shutil.copy2(avatar_png, avatar_preview)
        installed.append(avatar_preview)

    config_path = os.path.join(config_folder, "config.json")
    source_config = os.path.join(_mod_dir(mod), "config.json")
    if os.path.isfile(config_path):
        with open(config_path, "rb") as handle:
            config = json.loads(handle.read().decode("utf-8"))
    else:
        config = {}
    if not isinstance(config.get("decals"), list):
        with open(source_config, "rb") as handle:
            config = json.loads(handle.read().decode("utf-8"))
        with open(config_path, "wb") as handle:
            handle.write(json.dumps(config, indent=2, ensure_ascii=True).encode("utf-8"))
        installed.append(config_path)
        print("Конфиг декалей переведён на сущности")

    target_root = res_mods_dir(root, version)
    for decal in config.get("decals") or []:
        if not isinstance(decal, dict):
            continue
        image_name = decal.get("image")
        carrier = (decal.get("carrierTexture") or "").replace("\\", "/")
        decal_id = decal.get("id") or image_name
        if not image_name or not carrier:
            continue
        source = os.path.join(images_folder, image_name)
        if not os.path.isfile(source):
            continue
        destination = os.path.join(target_root, *carrier.split("/"))
        parent = os.path.dirname(destination)
        if not os.path.isdir(parent):
            os.makedirs(parent)
        shutil.copy2(source, destination)
        installed.append(destination)
        print("Декаль %s -> %s" % (decal_id, destination))
    return installed


CEF_FLAG = b"\x45\x32\xF6\xEB\x03\x41\xB6\x01"
CEF_FLAG_OFF = b"\x45\x32\xF6\xEB\x03\x41\xB6\x00"


def _cef_exe(root):
    return os.path.join(root, "win64", "cef_browser_process.exe")


def _patch_cef_whitelist(root):
    path = _cef_exe(root)
    if not os.path.isfile(path):
        print("Браузер клиента не найден: " + path)
        return
    with open(path, "rb") as handle:
        data = handle.read()
    if data.count(CEF_FLAG_OFF) == 1 and data.count(CEF_FLAG) == 0:
        print("Проверка адресов встроенного браузера уже снята")
        return
    if data.count(CEF_FLAG) != 1:
        raise RuntimeError("Не найден флаг белого списка встроенного браузера")
    backup = path + ".streaming_decals.bak"
    if not os.path.isfile(backup):
        with open(backup, "wb") as handle:
            handle.write(data)
    with open(path, "wb") as handle:
        handle.write(data.replace(CEF_FLAG, CEF_FLAG_OFF, 1))
    print("Снята проверка адресов встроенного браузера")


def _restore_cef_whitelist(root):
    path = _cef_exe(root)
    backup = path + ".streaming_decals.bak"
    if not os.path.isfile(backup):
        return
    with open(backup, "rb") as handle:
        data = handle.read()
    with open(path, "wb") as handle:
        handle.write(data)
    os.remove(backup)
    print("Возвращён исходный браузер клиента")


def install():
    root = game_dir()
    if not os.path.isdir(root):
        raise RuntimeError("Клиент не найден: " + root)
    version = client_version(root)
    packages = build()
    target_mods = mods_dir(root, version)
    if not os.path.isdir(target_mods):
        os.makedirs(target_mods)

    previous = _read_manifest()
    if previous and previous.get("gameVersion") != version:
        _remove_installed(previous)

    installed = []
    for mod, package_path in zip(MODS, packages):
        destination = os.path.join(target_mods, mod["package"])
        shutil.copy2(package_path, destination)
        installed.append(destination)
        config_folder = os.path.join(configs_dir(root), mod["config_name"])
        if not os.path.isdir(config_folder):
            os.makedirs(config_folder)
        config_target = os.path.join(config_folder, "config.json")
        config_source = os.path.join(_mod_dir(mod), "config.json")
        if not os.path.isfile(config_target):
            if mod["id"] == "streaming-svetofor":
                _seed_svetofor_config(config_target)
            else:
                shutil.copy2(config_source, config_target)
            installed.append(config_target)
        elif previous:
            for path in previous.get("files") or []:
                if path == config_target:
                    installed.append(config_target)
        print("Установлен " + destination)

    installed = _install_decals_assets(root, version, installed)
    _cleanup_decals_legacy_ui(root, version)
    _patch_cef_whitelist(root)
    disabled_original = _disable_original_svetofor(target_mods)

    _write_manifest(
        {
            "gameDir": root,
            "gameVersion": version,
            "files": installed,
            "disabledOriginal": disabled_original,
        }
    )
    print("Версия клиента: " + version)
    print("Перезапустите клиент, чтобы мод загрузился.")


def update():
    root = game_dir()
    version = client_version(root)
    manifest = _read_manifest()
    if manifest and manifest.get("gameVersion") == version:
        print("Клиент уже " + version + ", переустанавливаю текущие моды.")
    else:
        print(
            "Версия клиента сменилась: %s -> %s"
            % ((manifest or {}).get("gameVersion") or "нет", version)
        )
    install()


def uninstall():
    manifest = _read_manifest()
    _remove_installed(manifest)
    _restore_original_svetofor(manifest)
    root = (manifest or {}).get("gameDir") or game_dir()
    try:
        version = (manifest or {}).get("gameVersion") or client_version(root)
        _cleanup_decals_legacy_ui(root, version)
    except Exception:
        pass
    _restore_cef_whitelist(root)
    if os.path.isfile(MANIFEST_PATH):
        os.remove(MANIFEST_PATH)
    print("Свои моды удалены. Оригинальный светофор возвращён, если он был отключён.")


def status():
    root = game_dir()
    version = client_version(root) if os.path.isdir(root) else None
    manifest = _read_manifest()
    print("Клиент: " + root)
    print("Версия сейчас: " + (version or "не найдена"))
    if not manifest:
        print("Моды ещё не устанавливались.")
        return
    print("Установлено для версии: " + str(manifest.get("gameVersion")))
    if version and manifest.get("gameVersion") != version:
        print("Нужно обновление: выполните python tools/build.py update")
    for path in manifest.get("files") or []:
        print(("есть " if os.path.isfile(path) else "нет  ") + path)


def main(argv):
    command = argv[1] if len(argv) > 1 else "status"
    commands = {
        "build": build,
        "install": install,
        "update": update,
        "uninstall": uninstall,
        "status": status,
    }
    if command not in commands:
        print("Команды: build, install, update, uninstall, status")
        return 1
    commands[command]()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception as error:
        print(str(error))
        sys.exit(1)
