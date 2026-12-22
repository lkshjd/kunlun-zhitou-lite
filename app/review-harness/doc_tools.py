"""Evidence tools for both formats. Run from the review workspace."""

import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pdf_tools


def image_path(root, entry, target):
    name = target.removeprefix("img:")
    if name.isdigit():
        name = entry["images"][int(name) - 1] if 1 <= int(name) <= len(entry["images"]) else ""
    elif re.fullmatch(r"img_\d+", name):
        name = next((item for item in entry["images"] if Path(item).stem == name), "")
    if name not in entry["images"]:
        raise ValueError("Unknown image. See the document's images in work/manifest.json.")
    return root / "media" / name


def docx(args, entry):
    from PIL import Image, ImageDraw, ImageFont, ImageOps
    import argparse
    command = args[0]
    parser = argparse.ArgumentParser()
    if command == "sheet":
        parser.add_argument("start", type=int)
        parser.add_argument("end", type=int)
    else:
        parser.add_argument("target")
        parser.add_argument("--crop", type=pdf_tools.crop)
        parser.add_argument("--dpi", type=int, default=180)
    parser.add_argument("--output")
    options = parser.parse_args(args[2:])
    media = Path(entry["content"]).parent
    folder = Path("review/evidence")
    doc_id = entry["doc_id"]
    if command == "image":
        source = image_path(media, entry, options.target)
        if not options.crop:
            if options.output:
                destination = Path(options.output)
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(source.read_bytes())
                source = destination
            print(source.resolve())
            return
        with Image.open(source) as original:
            raster = ImageOps.exif_transpose(original)
            x1, y1, x2, y2 = options.crop
            if not 0 <= x1 < x2 <= 1 or not 0 <= y1 < y2 <= 1:
                raise ValueError("Crop coordinates must be in order and between 0 and 1.")
            image = raster.crop((round(x1 * raster.width), round(y1 * raster.height),
                                 round(x2 * raster.width), round(y2 * raster.height))).convert("RGB")
        variant = "_".join(map(str, options.crop))
        destination = Path(options.output) if options.output else folder / f"{doc_id}-{source.stem}-{variant}.jpg"
    else:
        start = options.start
        end = min(options.end, start + 7, len(entry["images"]))
        if not 1 <= start <= end:
            raise ValueError(f"Choose an image range within 1–{len(entry['images'])}.")
        width, height = 366, 510
        image = Image.new("RGB", (width * 4, height * 2), "#e9ecf0")
        draw = ImageDraw.Draw(image)
        font = ImageFont.load_default(size=24)
        for i, name in enumerate(entry["images"][start - 1:end]):
            x, y = i % 4 * width, i // 4 * height
            try:
                with Image.open(media / "media" / name) as original:
                    tile = ImageOps.exif_transpose(original).convert("RGB")
                    tile.thumbnail((width - 14, height - 44))
                    image.paste(tile, (x + (width - tile.width) // 2, y + 38))
            except OSError:
                draw.text((x + 10, y + 40), "Preview unavailable", fill="#253247")
            draw.text((x + 10, y + 4), Path(name).stem, fill="#b51822", font=font)
        destination = Path(options.output) if options.output else folder / f"{doc_id}-sheet-{start:04d}-{end:04d}.jpg"
    destination.parent.mkdir(parents=True, exist_ok=True)
    image.save(destination, quality=90)
    print(destination.resolve())


def main():
    args = sys.argv[1:]
    if len(args) < 2:
        print("Usage: doc_tools.py sheet DOC_ID START END | image DOC_ID TARGET [--dpi 180 --crop x1,y1,x2,y2]")
        return
    command, requested = args[:2]
    if re.fullmatch(r"(?:bid|rfp)-\d+", requested):
        manifest = json.loads(Path("work/manifest.json").read_text(encoding="utf-8"))
        entry = next((item for item in manifest["documents"] if item["doc_id"] == requested), None)
        if entry is None:
            raise ValueError("Unknown document ID. See work/manifest.json.")
        if entry["type"] == "docx":
            if command not in {"image", "sheet"}:
                raise ValueError("Search DOCX text with rg in work/ and use sheet or image for pictures.")
            docx(args, entry)
            return
        args[1] = entry["source"]
    if command == "image":
        args[0] = "page"
        args[2] = args[2].removeprefix("page:")
    if command == "sheet" and len(args) >= 4:
        args[3] = str(min(int(args[3]), int(args[2]) + 7))
    sys.argv[1:] = args
    pdf_tools.main()


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as error:
        sys.exit(str(error))
