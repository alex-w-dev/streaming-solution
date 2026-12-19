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
)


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
            shutil.copy2(config_source, config_target)
            installed.append(config_target)
        elif previous:
            for path in previous.get("files") or []:
                if path == config_target:
                    installed.append(config_target)
        print("Установлен " + destination)

    installed = _install_decals_assets(root, version, installed)

    _write_manifest(
        {
            "gameDir": root,
            "gameVersion": version,
            "files": installed,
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
    if os.path.isfile(MANIFEST_PATH):
        os.remove(MANIFEST_PATH)
    print("Свои моды удалены. Чужие файлы не трогал.")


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
