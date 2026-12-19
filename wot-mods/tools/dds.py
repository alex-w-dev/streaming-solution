# -*- coding: utf-8 -*-
"""Конвертация изображений в DDS DXT5 с mipmaps для декалей WoT."""

from __future__ import print_function

import argparse
import os
import struct
import sys

from PIL import Image


def rgb565(r, g, b):
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)


def encode_dxt1_block(pixels):
    opaque = [p for p in pixels if p[3] > 0]
    if not opaque:
        return struct.pack("<HHI", 0, 0, 0xFFFFFFFF)
    min_c = [255, 255, 255]
    max_c = [0, 0, 0]
    for r, g, b, _a in opaque:
        for i, value in enumerate((r, g, b)):
            if value < min_c[i]:
                min_c[i] = value
            if value > max_c[i]:
                max_c[i] = value
    c0 = rgb565(*max_c)
    c1 = rgb565(*min_c)
    if c0 < c1:
        c0, c1 = c1, c0
        max_c, min_c = min_c, max_c
    if c0 == c1:
        c0 = (c0 + 1) & 0xFFFF
    r0, g0, b0 = max_c
    r1, g1, b1 = min_c
    palette = [
        max_c,
        min_c,
        ((2 * r0 + r1) // 3, (2 * g0 + g1) // 3, (2 * b0 + b1) // 3),
        ((r0 + 2 * r1) // 3, (g0 + 2 * g1) // 3, (b0 + 2 * b1) // 3),
    ]
    bits = 0
    for i, (r, g, b, _a) in enumerate(pixels):
        best = 0
        best_d = 1 << 30
        for idx, (pr, pg, pb) in enumerate(palette):
            distance = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
            if distance < best_d:
                best_d = distance
                best = idx
        bits |= best << (i * 2)
    return struct.pack("<HHI", c0, c1, bits)


def encode_dxt5_alpha_block(alphas):
    a0 = max(alphas)
    a1 = min(alphas)
    if a0 == a1:
        if a0 < 255:
            a0 = a0 + 1
        else:
            a1 = max(0, a1 - 1)
    if a0 < a1:
        a0, a1 = a1, a0
    table = [a0, a1]
    for i in range(1, 7):
        table.append(((7 - i) * a0 + i * a1) // 7)
    bits = 0
    for i, alpha in enumerate(alphas):
        best = 0
        best_d = 1 << 30
        for idx, value in enumerate(table):
            distance = abs(alpha - value)
            if distance < best_d:
                best_d = distance
                best = idx
        bits |= best << (i * 3)
    data = bytearray(8)
    data[0] = a0
    data[1] = a1
    for offset in range(6):
        data[2 + offset] = (bits >> (offset * 8)) & 0xFF
    return bytes(data)


def encode_dxt5_level(image):
    width, height = image.size
    raw = image.tobytes("raw", "RGBA")
    out = bytearray()
    for y in range(0, height, 4):
        for x in range(0, width, 4):
            block = []
            alphas = []
            for by in range(4):
                for bx in range(4):
                    px = min(x + bx, width - 1)
                    py = min(y + by, height - 1)
                    index = (py * width + px) * 4
                    pixel = (
                        raw[index],
                        raw[index + 1],
                        raw[index + 2],
                        raw[index + 3],
                    )
                    block.append(pixel)
                    alphas.append(pixel[3])
            out.extend(encode_dxt5_alpha_block(alphas))
            out.extend(encode_dxt1_block(block))
    return bytes(out)


def write_dxt5_mip_dds(path, image):
    levels = []
    current = image
    while True:
        levels.append(encode_dxt5_level(current))
        width, height = current.size
        if width == 1 and height == 1:
            break
        current = current.resize(
            (max(1, width // 2), max(1, height // 2)),
            Image.Resampling.LANCZOS,
        )

    # CAPS|HEIGHT|WIDTH|PIXELFORMAT|MIPMAPCOUNT|LINEARSIZE — как у штатных декалей WoT
    flags = 0x1 | 0x2 | 0x4 | 0x1000 | 0x20000 | 0x80000
    caps = 0x1000 | 0x400000 | 0x8
    header = bytearray(128)
    header[0:4] = b"DDS "
    struct.pack_into("<I", header, 4, 124)
    struct.pack_into("<I", header, 8, flags)
    struct.pack_into("<I", header, 12, image.size[1])
    struct.pack_into("<I", header, 16, image.size[0])
    struct.pack_into(
        "<I",
        header,
        20,
        max(1, image.size[0] // 4) * max(1, image.size[1] // 4) * 16,
    )
    struct.pack_into("<I", header, 28, len(levels))
    struct.pack_into("<I", header, 76, 32)
    struct.pack_into("<I", header, 80, 0x4)
    header[84:88] = b"DXT5"
    struct.pack_into("<I", header, 108, caps)
    parent = os.path.dirname(path)
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    with open(path, "wb") as handle:
        handle.write(header)
        for level in levels:
            handle.write(level)
    return path


def convert_image(source, destination, size=512):
    image = Image.open(source).convert("RGBA")
    image = image.resize((size, size), Image.Resampling.LANCZOS)
    # Полностью прозрачные пиксели оставляем; полупрозрачные делаем плотнее для видимости на броне.
    pixels = image.load()
    width, height = image.size
    for y in range(height):
        for x in range(width):
            r, g, b, a = pixels[x, y]
            if a > 0 and a < 255:
                pixels[x, y] = (r, g, b, 255)
    write_dxt5_mip_dds(destination, image)
    preview = os.path.splitext(destination)[0] + ".png"
    image.save(preview, "PNG")
    return destination, preview


def main(argv):
    parser = argparse.ArgumentParser(description="Convert image to WoT DXT5 DDS")
    parser.add_argument("source")
    parser.add_argument("destination")
    parser.add_argument("--size", type=int, default=512)
    args = parser.parse_args(argv[1:])
    dds_path, preview = convert_image(args.source, args.destination, args.size)
    print(dds_path)
    print(preview)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
