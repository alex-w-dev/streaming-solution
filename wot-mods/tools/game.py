# -*- coding: utf-8 -*-
"""Поиск клиента «Мир танков» и версии папки модов."""

from __future__ import print_function

import os
import re
import xml.etree.ElementTree as ET

DEFAULT_GAME_DIR = r"C:\Games\Tanki"


def game_dir():
    return os.path.abspath(os.environ.get("WOT_GAME_DIR") or DEFAULT_GAME_DIR)


def _read_text(path):
    with open(path, "rb") as handle:
        raw = handle.read()
    for encoding in ("utf-8-sig", "utf-8", "cp1251"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace")


def client_version(root=None):
    root = root or game_dir()
    paths_xml = os.path.join(root, "paths.xml")
    if os.path.isfile(paths_xml):
        text = _read_text(paths_xml)
        match = re.search(r"\./mods/([0-9]+(?:\.[0-9]+)*)", text)
        if match:
            return match.group(1)
        match = re.search(r"\./res_mods/([0-9]+(?:\.[0-9]+)*)", text)
        if match:
            return match.group(1)
    version_xml = os.path.join(root, "version.xml")
    if os.path.isfile(version_xml):
        tree = ET.parse(version_xml)
        node = tree.find("version")
        if node is not None and node.text:
            found = re.search(r"([0-9]+(?:\.[0-9]+)*)", node.text)
            if found:
                return found.group(1)
    raise RuntimeError("Не удалось прочитать версию клиента из %s" % root)


def mods_dir(root=None, version=None):
    root = root or game_dir()
    version = version or client_version(root)
    return os.path.join(root, "mods", version)


def res_mods_dir(root=None, version=None):
    root = root or game_dir()
    version = version or client_version(root)
    return os.path.join(root, "res_mods", version)


def configs_dir(root=None):
    return os.path.join(root or game_dir(), "mods", "configs")
