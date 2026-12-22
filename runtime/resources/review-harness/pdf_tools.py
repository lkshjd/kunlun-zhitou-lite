"""Read PDF text or render evidence without OCR or an index."""

import argparse
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import unicodedata

os.environ.setdefault("PYMUPDF_MESSAGE", "fd:2")
packages = os.environ.get("KUNLUN_PDF_PACKAGES")
if packages:
    sys.path.insert(0, packages)

import pymupdf


def raster(page, dpi, bounds=None, max_side=4400):
    from PIL import Image

    area = page.rect
    if bounds:
        x1, y1, x2, y2 = bounds
        if not (0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1):
            raise ValueError("Crop must be ordered coordinates between 0 and 1.")
        area = pymupdf.Rect(x1 * area.width, y1 * area.height, x2 * area.width, y2 * area.height)
    if area.is_empty:
        raise ValueError("The page or crop is empty.")
    scale = min(dpi / 72, max_side / max(area.width, area.height))
    pixels = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=area, alpha=False)
    return Image.frombytes("RGB", (pixels.width, pixels.height), pixels.samples)


def page_range(args, pdf, limit=None):
    if not 1 <= args.start <= args.end or args.start > pdf.page_count:
        raise ValueError(f"Page range must start in 1–{pdf.page_count} and be ordered.")
    last = min(args.end, pdf.page_count)
    if limit and last - args.start + 1 > limit:
        raise ValueError(f"This sheet fits {limit} pages. Use an end page at or before {args.start + limit - 1}.")
    return range(args.start, last + 1)


def make_sheet(args, pdf):
    from PIL import Image, ImageDraw, ImageFont

    if not 1 <= args.cols <= 6 or not 1 <= args.rows <= 4:
        raise ValueError("Sheet supports 1–6 columns and 1–4 rows.")
    pages = page_range(args, pdf, args.cols * args.rows)
    width, height = 366, 510
    sheet = Image.new("RGB", (args.cols * width, args.rows * height), "#e9ecf0")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=24)
    for index, number in enumerate(pages):
        thumb = raster(pdf[number - 1], args.dpi, max_side=720)
        thumb.thumbnail((width - 14, height - 42))
        x, y = index % args.cols * width, index // args.cols * height
        sheet.paste(thumb, (x + (width - thumb.width) // 2, y + 34))
        draw.text((x + 10, y + 3), f"PAGE {number:04d}", fill="#b51822", font=font)
    return sheet


def crop(value):
    try:
        values = tuple(float(part) for part in value.split(","))
        if len(values) == 4 and all(math.isfinite(part) for part in values):
            return values
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("Expected x1,y1,x2,y2.")


def save_image(image, args):
    if args.output:
        destination = Path(args.output).resolve()
    else:
        asset = f"{Path(args.pdf).stem}-{args.command}"
        label = f"{args.start:04d}-{args.end:04d}" if args.command == "sheet" else f"{args.page:04d}"
        variant = f"-{args.cols}x{args.rows}" if args.command == "sheet" else (
            "-crop-" + "_".join(map(str, args.crop)) if args.crop else "")
        destination = (Path("review/evidence") / f"{asset}-{label}-{args.dpi}{variant}.jpg").resolve()
    destination.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, suffix=".jpg", delete=False) as stream:
        temporary = Path(stream.name)
    try:
        image.save(temporary, "JPEG", quality=88 if args.command == "page" else 78, optimize=True)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    print(destination)


def compact(text):
    return "".join(unicodedata.normalize("NFKC", text).casefold().split())


def export_text(pdf, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    stream = tempfile.NamedTemporaryFile(mode="w", dir=destination.parent, encoding="utf-8",
                                         errors="replace", newline="\n", delete=False)
    temporary = Path(stream.name)
    try:
        with stream:
            for page in pdf:
                body = page.get_text().strip()
                stream.write(f"=== PAGE {page.number + 1} ===\n{body or '[IMAGE_ONLY_PAGE]'}\n\n")
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("sheet", "sheets", "page", "text", "search", "star-pages", "export-text"):
        command = commands.add_parser(name)
        command.add_argument("pdf")
        if name in ("sheet", "sheets", "text"):
            command.add_argument("start", type=int)
            command.add_argument("end", type=int)
        if name in ("sheet", "page"):
            command.add_argument("--dpi", type=int, default=96 if name == "sheet" else 180)
            command.add_argument("--output")
        if name == "sheets":
            command.add_argument("--dpi", type=int, default=96)
        if name == "sheet":
            command.add_argument("--cols", type=int, default=4)
            command.add_argument("--rows", type=int, default=2)
        elif name == "page":
            command.add_argument("page", type=int)
            command.add_argument("--crop", type=crop)
        elif name == "search":
            command.add_argument("keyword")
            command.add_argument("--limit", type=int, default=20)
        elif name == "export-text":
            command.add_argument("destination", type=Path)
    args = parser.parse_args()

    with pymupdf.open(args.pdf) as pdf:
        if not pdf.is_pdf or pdf.needs_pass or pdf.page_count < 1:
            raise ValueError("The source must be an unencrypted, readable PDF.")
        if args.command in ("page", "sheet", "sheets") and not 36 <= args.dpi <= 450:
            raise ValueError("DPI must be between 36 and 450.")
        if args.command == "export-text":
            export_text(pdf, args.destination)
        elif args.command == "sheet":
            save_image(make_sheet(args, pdf), args)
        elif args.command == "sheets":
            pages = page_range(args, pdf, 128)
            for start in range(pages.start, pages.stop, 8):
                sheet = argparse.Namespace(command="sheet", pdf=args.pdf, dpi=args.dpi, cols=4, rows=2,
                                           start=start, end=min(start + 7, pages.stop - 1), output=None)
                save_image(make_sheet(sheet, pdf), sheet)
        elif args.command == "page":
            if not 1 <= args.page <= pdf.page_count:
                raise ValueError(f"Page must be between 1 and {pdf.page_count}.")
            save_image(raster(pdf[args.page - 1], args.dpi, args.crop), args)
        elif args.command == "text":
            print(f"PDF pages: {pdf.page_count}")
            pages = page_range(args, pdf)
            for number in pages:
                print(f"\n--- Page {number} ---")
                text = pdf[number - 1].get_text(sort=True).strip()
                print(text or "[No text layer]")
        elif args.command == "star-pages":
            markers = ("★", "▲", "废标", "无效投标")
            pages = []
            image_only_pages = []
            for page in pdf:
                text = compact(page.get_text())
                if any(marker in text for marker in markers):
                    pages.append(page.number + 1)
                if not text:
                    image_only_pages.append(page.number + 1)
            print(json.dumps({"star_pages": pages, "image_only_pages": image_only_pages, "total_pages": pdf.page_count}))
        else:
            keyword = compact(args.keyword)
            if not keyword or not 1 <= args.limit <= 200:
                raise ValueError("Provide a non-empty keyword and a limit from 1 to 200.")
            print(f"PDF pages: {pdf.page_count}")
            matches = []
            for page in pdf:
                text = compact(page.get_text(sort=True))
                position = text.find(keyword)
                if position == -1:
                    continue
                print(f"Page {page.number + 1}: {text[max(0, position - 65):position + len(keyword) + 115]}")
                matches.append(page.number + 1)
                if len(matches) >= args.limit:
                    break
            if not matches:
                print("No matches in the text layer. Image pages may still contain evidence.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, RuntimeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
