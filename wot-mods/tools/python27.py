# -*- coding: utf-8 -*-
"""Локальный компилятор Python 2.7 для .pyc клиента. В систему ничего не ставит."""

from __future__ import print_function

import os
import shutil
import subprocess
import sys

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
LOCAL_DIR = os.path.join(ROOT_DIR, ".tools", "python27")
MSI_NAME = "python-2.7.18.amd64.msi"
MSI_URL = "https://www.python.org/ftp/python/2.7.18/python-2.7.18.amd64.msi"


def _candidates():
    env = os.environ.get("PYTHON27")
    if env:
        yield env
    yield os.path.join(LOCAL_DIR, "python.exe")
    yield os.path.join(LOCAL_DIR, "Python", "python.exe")
    for folder in (
        r"C:\Python27\python.exe",
        r"C:\Python27\pythonw.exe",
    ):
        yield folder
    try:
        output = subprocess.check_output(["py", "-2", "-c", "import sys; print(sys.executable)"])
        yield output.decode("utf-8", "replace").strip()
    except (OSError, subprocess.CalledProcessError):
        pass


def find_python27():
    for candidate in _candidates():
        if candidate and os.path.isfile(candidate):
            return candidate
    return None


def _download(url, target):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    if sys.version_info[0] >= 3:
        from urllib.request import urlretrieve
    else:
        from urllib import urlretrieve
    urlretrieve(url, target)


def ensure_python27():
    found = find_python27()
    if found:
        return found

    tools_cache = os.path.join(ROOT_DIR, ".tools")
    os.makedirs(tools_cache, exist_ok=True)
    msi_path = os.path.join(tools_cache, MSI_NAME)
    if not os.path.isfile(msi_path):
        print("Скачиваю Python 2.7.18 для сборки .pyc...")
        _download(MSI_URL, msi_path)

    extract_dir = os.path.join(tools_cache, "python27-msi")
    if os.path.isdir(extract_dir):
        shutil.rmtree(extract_dir)
    os.makedirs(extract_dir)
    print("Распаковываю Python 2.7.18 в локальную папку...")
    subprocess.check_call(
        [
            "msiexec",
            "/a",
            msi_path,
            "/qn",
            "TARGETDIR=%s" % extract_dir,
        ]
    )

    python_exe = None
    for dirpath, _dirnames, filenames in os.walk(extract_dir):
        if "python.exe" in filenames:
            python_exe = os.path.join(dirpath, "python.exe")
            break
    if not python_exe:
        raise RuntimeError("В распакованном Python 2.7 нет python.exe")

    if os.path.isdir(LOCAL_DIR):
        shutil.rmtree(LOCAL_DIR)
    shutil.copytree(os.path.dirname(python_exe), LOCAL_DIR)
    found = os.path.join(LOCAL_DIR, "python.exe")
    if not os.path.isfile(found):
        raise RuntimeError("Не удалось подготовить локальный Python 2.7")
    return found


def compile_pyc(python27, source, target):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    script = (
        "import py_compile, sys\n"
        "py_compile.compile(sys.argv[1], sys.argv[2], doraise=True)\n"
    )
    subprocess.check_call([python27, "-c", script, source, target])
