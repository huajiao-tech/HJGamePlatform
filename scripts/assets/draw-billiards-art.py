#!/usr/bin/env python3
"""Draw the empty billiards HUD slot from geometry."""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw


ASSETS = Path(__file__).resolve().parents[2] / "game/assets/resources"
SLOT_SIZE = (256, 256)


def empty_slot():
    # Preserve the existing sprite's trim bounds and shadow margin.
    scale = 4
    slot = Image.new("RGBA", tuple(value * scale for value in SLOT_SIZE))
    draw = ImageDraw.Draw(slot)

    def ellipse(box, fill):
        draw.ellipse(tuple(value * scale for value in box), fill=fill)

    ellipse((20, 40, 235, 240), (5, 12, 15, 144))
    ellipse((28, 24, 227, 223), (20, 32, 37, 255))
    ellipse((33, 29, 222, 218), (120, 93, 65, 255))
    ellipse((37, 33, 218, 214), (14, 37, 39, 255))
    ellipse((47, 43, 208, 204), (41, 68, 70, 255))
    ellipse((51, 47, 204, 200), (22, 47, 51, 255))
    draw.arc((58 * scale, 54 * scale, 197 * scale, 193 * scale), 200, 340,
             fill=(54, 84, 84, 255), width=2 * scale)
    slot = slot.resize(SLOT_SIZE, Image.Resampling.LANCZOS)
    trimmed = Image.new("RGBA", SLOT_SIZE)
    trimmed.paste(slot.crop((20, 24, 236, 241)), (20, 24))
    return trimmed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare decoded pixels with checked-in files")
    args = parser.parse_args()
    path = ASSETS / "hud-balls/slot-empty.png"
    image = empty_slot()
    if args.check:
        with Image.open(path) as current:
            if current.mode != "RGBA" or current.size != image.size or current.tobytes() != image.tobytes():
                raise SystemExit(f"Artwork differs: {path}")
    else:
        image.save(path, optimize=True)
    print(path.relative_to(ASSETS))


if __name__ == "__main__":
    main()
