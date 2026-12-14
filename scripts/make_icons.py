#!/usr/bin/env python3
"""Render the toolbar icons (a white envelope on a rounded square) as PNGs, stdlib only."""
import struct
import sys
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "icons"
SIZES = (16, 32, 48, 128)
SS = 4  # supersampling per axis

THEMES = {
    "icon": (59, 91, 219),      # indigo
    "icon-off": (128, 134, 139),  # grey, shown when signed out
}


def rounded_square(x, y, r=0.22):
    """Point in the unit square with rounded corners of radius r."""
    cx = min(max(x, r), 1 - r)
    cy = min(max(y, r), 1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return ((px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2) ** 0.5


def shade(x, y, bg):
    """RGBA for a point in unit coordinates."""
    if not rounded_square(x, y):
        return (0, 0, 0, 0)
    l, t, r, b = 0.18, 0.28, 0.82, 0.74
    if l <= x <= r and t <= y <= b:
        flap = min(seg_dist(x, y, l, t, 0.5, 0.53), seg_dist(x, y, r, t, 0.5, 0.53))
        if flap < 0.045:
            return (*bg, 255)
        return (255, 255, 255, 255)
    return (*bg, 255)


def render(size, bg):
    rows = []
    for py in range(size):
        row = bytearray([0])  # PNG filter: none
        for px in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(SS):
                for sx in range(SS):
                    c = shade((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size, bg)
                    # premultiply so edges blend cleanly
                    a = c[3]
                    acc[0] += c[0] * a
                    acc[1] += c[1] * a
                    acc[2] += c[2] * a
                    acc[3] += a
            n = SS * SS
            a = acc[3]
            if a:
                row += bytes((acc[0] // a, acc[1] // a, acc[2] // a, a // n))
            else:
                row += bytes(4)
        rows.append(bytes(row))
    return png(size, size, b"".join(rows))


def png(w, h, raw):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def main():
    OUT.mkdir(exist_ok=True)
    for name, bg in THEMES.items():
        for size in SIZES:
            path = OUT / f"{name}-{size}.png"
            path.write_bytes(render(size, bg))
            print(path.relative_to(OUT.parent), file=sys.stderr)


if __name__ == "__main__":
    main()
