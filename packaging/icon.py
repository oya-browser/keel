#!/usr/bin/env python3
"""Render Oya Factory's app icon: Oya's overlapping pair, drawn as two rounded squares.

Oya Browser's icon is the two rings, and the two apps sat side by side in the Dock looking the
same. Factory keeps the ink tile, the paper front and lime back, the size and the offset, and
changes the shape — so it reads as a sibling, and as itself. Supersampling
keeps the vector geometry smooth at Dock sizes without a new rendering dependency.
Usage: python3 packaging/icon.py <out-dir> [--full-bleed]

--full-bleed writes the phone's master instead: an opaque square edge to edge, because iOS and
Android cut their own corners and App Store Connect rejects an icon with transparency.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

INK = (26, 26, 26, 255)
PAPER = (247, 245, 240, 255)
LIME = (205, 240, 30, 255)
OUT = 1024
SS = 4
CANVAS = OUT * SS
INSET = 100 * SS
# The phone launcher's mask cuts about a fifth off each corner; the rings stay clear of it.
PHONE_INSET = 170 * SS
TILE_RADIUS = 185 * SS
MARK_VIEWBOX = 512
# Half the side of each square and its corner radius, measured on the stroke's centre line,
# the stroke, and where the front (paper) and back (lime) squares sit: lighter than the rings,
# with the tile showing around them, as the preview chosen on 12 Dec 2026 drew them.
SQUARE_HALF = 124
SQUARE_CORNER = 60
RING_STROKE = 52
FRONT = 219
BACK = 293
ICON_SIZES = (16, 32, 128, 256, 512)


def ring(draw, center, color, inset=INSET):
    """One rounded square, its stroke centred on the outline as the SVG mark draws it, while
    Pillow draws strokes inward."""
    scale = (CANVAS - 2 * inset) / MARK_VIEWBOX
    half = (SQUARE_HALF + RING_STROKE / 2) * scale
    point = inset + center * scale
    bounds = (point - half, point - half, point + half, point + half)
    corner = (SQUARE_CORNER + RING_STROKE / 2) * scale
    draw.rounded_rectangle(bounds, radius=corner, outline=color, width=round(RING_STROKE * scale))


def render() -> Image.Image:
    """Use the shared rings on an ink tile so native launch surfaces match the workspace."""
    image = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    bounds = (INSET, INSET, CANVAS - INSET, CANVAS - INSET)
    draw.rounded_rectangle(bounds, radius=TILE_RADIUS, fill=INK)
    ring(draw, BACK, LIME)
    ring(draw, FRONT, PAPER)
    return image.resize((OUT, OUT), Image.Resampling.LANCZOS)


def render_full_bleed() -> Image.Image:
    """The same tile filling the square, opaque: the phone's launcher draws the corners."""
    image = Image.new("RGB", (CANVAS, CANVAS), INK[:3])
    draw = ImageDraw.Draw(image)
    ring(draw, BACK, LIME, inset=PHONE_INSET)
    ring(draw, FRONT, PAPER, inset=PHONE_INSET)
    return image.resize((OUT, OUT), Image.Resampling.LANCZOS)


def main() -> None:
    """Write one reproducible master plus native iconset sizes for installed tooling."""
    out = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
    if "--full-bleed" in sys.argv:
        out.mkdir(parents=True, exist_ok=True)
        render_full_bleed().save(out / "icon-phone-1024.png")
        print(out / "icon-phone-1024.png")
        return
    iconset = out / "OyaFactory.iconset"
    iconset.mkdir(parents=True, exist_ok=True)
    icon = render()
    for size in ICON_SIZES:
        icon.resize((size, size), Image.Resampling.LANCZOS).save(iconset / f"icon_{size}x{size}.png")
        doubled = icon.resize((size * 2, size * 2), Image.Resampling.LANCZOS)
        doubled.save(iconset / f"icon_{size}x{size}@2x.png")
    icon.save(out / "icon-1024.png")
    print(iconset)


if __name__ == "__main__":
    main()
