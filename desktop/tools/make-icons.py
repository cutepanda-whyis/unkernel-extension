#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Generate the extension toolbar icons (icons/icon{16,32,48,128}.png) from
# upstream's pixel-art logo (desktop/assets/logo.svg, synced from the
# upstream assets/ tree). Pure stdlib (no Pillow / rsvg needed): the logo is
# a 32x32 grid of crisp <rect>s, so we paint the grid and scale it.
#
# Usage: python3 desktop/tools/make-icons.py [logo.svg] [out-dir] [sizes]
# Defaults: desktop/assets/logo.svg -> unkernel-extension/icons -> 16,32,48,128
# The optional sizes argument is a comma list (e.g. "300" for the store logo).
# Called (non-fatally) by desktop/build.sh so a refreshed upstream logo flows
# into the extension icons.
import os
import struct
import sys
import xml.etree.ElementTree as ET
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTRACT = os.path.dirname(ROOT)
LOGO = os.path.join(ROOT, "assets", "logo.svg")
OUT = os.path.join(EXTRACT, "unkernel-extension", "icons")
SIZES = (16, 32, 48, 128)


def parse_logo(path):
	"""Return ({ (x,y): (r,g,b,a) }, width, height) from <rect>s in document order."""
	root = ET.parse(path).getroot()
	view = [float(v) for v in root.attrib.get("viewBox", "0 0 32 32").split()]
	vw, vh = int(view[2]), int(view[3])
	grid = {}

	def walk(el, fill=None):
		tag = el.tag.split("}")[-1]
		f = el.attrib.get("fill", fill)
		if tag == "rect":
			if not f or f == "none":
				return
			x = int(float(el.attrib.get("x", 0)))
			y = int(float(el.attrib.get("y", 0)))
			w = int(float(el.attrib.get("width", 1)))
			h = int(float(el.attrib.get("height", 1)))
			r, g, b = hex_rgb(f)
			for yy in range(max(0, y), min(vh, y + h)):
				for xx in range(max(0, x), min(vw, x + w)):
					grid[(xx, yy)] = (r, g, b, 255)
		for c in el:
			walk(c, f)

	walk(root)
	return grid, vw, vh


def hex_rgb(s):
	s = s.strip()
	if s.startswith("#"):
		s = s[1:]
		if len(s) == 3:
			s = "".join(c * 2 for c in s)
		if len(s) == 6:
			return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)
	raise ValueError(f"unsupported fill {s!r}")


def render(grid, vw, vh, size):
	"""Pixel-art scaling of the source grid to `size` pixels.

	- Downscale (16 < 32): per-cell majority colour (BOX mode) keeps it crisp
	  instead of blurring the 2x2 blocks together.
	- Upscale / same (32, 48, 128): nearest-neighbour keeps hard pixel edges
	  (centre sampling), so integer multiples reproduce the 32px grid exactly.
	"""
	px = []
	if size < vw:
		import collections

		for dy in range(size):
			row = []
			y0, y1 = dy * vh // size, (dy + 1) * vh // size
			for dx in range(size):
				x0, x1 = dx * vw // size, (dx + 1) * vw // size
				c = collections.Counter(
					grid.get((sx, sy), (0, 0, 0, 0)) for sy in range(y0, y1) for sx in range(x0, x1)
				)
				row.append(c.most_common(1)[0][0])
			px.append(row)
		return px
	for dy in range(size):
		row = []
		sy = min(vh - 1, int((dy + 0.5) * vh / size))
		for dx in range(size):
			sx = min(vw - 1, int((dx + 0.5) * vw / size))
			row.append(grid.get((sx, sy), (0, 0, 0, 0)))
		px.append(row)
	return px


def write_png(path, px, size):
	raw = bytearray()
	for y in range(size):
		raw.append(0)  # filter: none
		for r, g, b, a in px[y]:
			# un-premultiply not needed: we keep straight colour with coverage alpha
			raw.extend((r, g, b, a))

	def chunk(tag, data):
		return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

	png = b"\x89PNG\r\n\x1a\n"
	png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
	png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
	png += chunk(b"IEND", b"")
	with open(path, "wb") as f:
		f.write(png)


def main():
	logo = sys.argv[1] if len(sys.argv) > 1 else LOGO
	out = sys.argv[2] if len(sys.argv) > 2 else OUT
	sizes = tuple(int(s) for s in sys.argv[3].split(",")) if len(sys.argv) > 3 else SIZES
	grid, vw, vh = parse_logo(logo)
	os.makedirs(out, exist_ok=True)
	for size in sizes:
		px = render(grid, vw, vh, size)
		dest = os.path.join(out, f"icon{size}.png")
		write_png(dest, px, size)
		print(f"make-icons: {dest} ({size}x{size})")


if __name__ == "__main__":
	main()
