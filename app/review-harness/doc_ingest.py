"""Prepare searchable PDF and DOCX originals for a native review session."""

import json
from pathlib import Path
import posixpath
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))


W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"


def xml(archive, part):
    return ET.fromstring(archive.read(part)) if part in archive.namelist() else None


def attr(node, key, default=None):
    return node.get(W + key, default) if node is not None else default


def toc_ranges(entries, count):
    stack = []
    for item in entries:
        while stack and item["level"] <= stack[-1]["level"]:
            previous = stack.pop()
            previous["end"] = max(previous["start"], item["start"] - 1)
        stack.append(item)
    for item in stack:
        item["end"] = max(item["start"], count)
    return entries


def ingest_word(source, out):
    media = out / "media"
    media.mkdir(exist_ok=True)
    images = []
    used = set()
    toc = []
    with ZipFile(source) as archive:
        members = set(archive.namelist())
        styles = xml(archive, "word/styles.xml")
        style_map = {attr(style, "styleId"): style for style in list(styles or [])}
        numbering = xml(archive, "word/numbering.xml")
        nums = {attr(node, "numId"): attr(node.find(W + "abstractNumId"), "val")
                for node in list(numbering or []) if node.tag == W + "num"}
        abstracts = {attr(node, "abstractNumId"): node
                     for node in list(numbering or []) if node.tag == W + "abstractNum"}
        counters = {}

        def heading(paragraph):
            properties = paragraph.find(W + "pPr")
            if properties is None:
                return 0
            outline = properties.find(W + "outlineLvl")
            style_id = attr(properties.find(W + "pStyle"), "val", "")
            seen = set()
            while outline is None and style_id and style_id not in seen:
                seen.add(style_id)
                style = style_map.get(style_id)
                name = attr(style.find(W + "name"), "val", "") if style is not None else ""
                match = re.fullmatch(r"(?:heading|标题)\s*([1-9])", name or style_id, re.I)
                if match:
                    return int(match[1])
                if style is None:
                    break
                outline = style.find(f"{W}pPr/{W}outlineLvl")
                style_id = attr(style.find(W + "basedOn"), "val")
            return int(attr(outline, "val", "9")) + 1 if int(attr(outline, "val", "9")) < 9 else 0

        def paragraph(node, relations):
            chunks = []
            for child in node.iter():
                if child.tag == W + "t":
                    chunks.append(child.text or "")
                elif child.tag == W + "tab":
                    chunks.append("\t")
                elif child.tag in (W + "br", W + "cr"):
                    chunks.append("\n")
                elif child.tag == A + "blip" or child.tag.endswith("}imagedata"):
                    part = relations.get(child.get(R + "embed") or child.get(R + "id"))
                    if part:
                        chunks.append(" " + save_media(part) + " ")
            text = "".join(chunks).strip()
            num = node.find(f"{W}pPr/{W}numPr")
            if num is not None and text:
                num_id = attr(num.find(W + "numId"), "val")
                level = int(attr(num.find(W + "ilvl"), "val", "0"))
                abstract = abstracts.get(nums.get(num_id))
                definition = next((item for item in list(abstract or []) if attr(item, "ilvl") == str(level)), None)
                fmt = attr(definition.find(W + "numFmt"), "val") if definition is not None else None
                start = int(attr(definition.find(W + "start"), "val", "1")) if definition is not None else 1
                counters[num_id, level] = counters.get((num_id, level), start - 1) + 1
                prefix = "-" if fmt in (None, "bullet") else f"{counters[num_id, level]}."
                text = "  " * level + prefix + " " + text
            return text

        def save_media(part, referenced=True):
            suffix = Path(part).suffix.lower() or ".bin"
            name = f"img_{len(images) + 1:04d}{suffix}"
            (media / name).write_bytes(archive.read(part))
            images.append(name)
            used.add(part)
            return f"[IMG: media/{name}]" if referenced else ""

        def relations_for(part):
            folder, filename = posixpath.split(part)
            rels = xml(archive, posixpath.join(folder, "_rels", filename + ".rels"))
            result = {}
            for rel in list(rels or []):
                target = rel.get("Target", "")
                if rel.get("TargetMode") == "External":
                    continue
                full = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(folder, target))
                if full.startswith("word/media/") and full in members:
                    result[rel.get("Id")] = full
            return result

        def blocks(container, relations):
            for element in container:
                if element.tag == W + "p":
                    text = paragraph(element, relations)
                    level = heading(element)
                    if text:
                        yield ("#" * level + " " + text if level else text), level, text
                elif element.tag == W + "tbl":
                    rows = []
                    for row in element.findall(W + "tr"):
                        cells = ["<br>".join(text.strip() for text, _, _ in blocks(cell, relations))
                                 for cell in row.findall(W + "tc")]
                        values = []
                        for cell, value in zip(row.findall(W + "tc"), cells):
                            span = int(attr(cell.find(f"{W}tcPr/{W}gridSpan"), "val", "1"))
                            values.extend([value.replace("|", r"\|").replace("\n", "<br>")] + [""] * (span - 1))
                        rows.append(values)
                    if rows and (width := max(map(len, rows))):
                        delimiter = " | ".join(["---"] * width)
                        lines = ["| " + " | ".join(row + [""] * (width - len(row))) + " |" for row in rows]
                        header = [lines[0], "| " + delimiter + " |"]
                        for start in range(1, max(2, len(lines)), 32):
                            yield "\n".join(header + lines[start:start + 32]), 0, ""
                elif element.tag in (W + "sdt", W + "sdtContent", W + "customXml", W + "footnote", W + "endnote"):
                    yield from blocks(element, relations)

        part = "word/document.xml"
        document = xml(archive, part)
        offsets = []
        image_blocks = {}
        with (out / "content.md").open("wb") as stream:
            def write_block(text, level, title):
                block = len(offsets) + 1
                if level:
                    toc.append(dict(title=title, level=level, start=block))
                for name in re.findall(r"\[IMG: media/([^\]]+)\]", text):
                    image_blocks[name] = block
                encoded = f"=== BLOCK {block} ===\n{text}\n\n".encode("utf-8")
                offsets.append([stream.tell(), len(encoded)])
                stream.write(encoded)

            if document is None:
                raise ValueError('DOCX has no word/document.xml')
            for entry in blocks(document.find(W + "body"), relations_for(part)):
                write_block(*entry)
            for part in sorted(archive.namelist()):
                if re.fullmatch(r"word/(?:header\d+|footer\d+|footnotes|endnotes)\.xml", part):
                    body = list(blocks(xml(archive, part), relations_for(part)))
                    if body:
                        title = Path(part).stem
                        write_block("## " + title, 2, title)
                        for entry in body:
                            write_block(*entry)
            for part in archive.namelist():
                if part.startswith("word/media/") and not part.endswith("/") and part not in used:
                    save_media(part, referenced=False)
    (out / "blocks.json").write_text(json.dumps(dict(offsets=offsets, image_blocks=image_blocks)), encoding="utf-8")
    return dict(toc=toc_ranges(toc, len(offsets)), unit_count=len(offsets), image_count=len(images), images=images)


def ingest_pdf(source, out):
    from pdf_tools import pymupdf
    with pymupdf.open(source) as document, (out / "content.md").open("w", encoding="utf-8", newline="\n") as stream:
        for page in document:
            body = page.get_text().strip()
            stream.write(f"=== PAGE {page.number + 1} ===\n{body or '[IMAGE_ONLY_PAGE]'}\n\n")
        toc = [dict(level=level, title=title, start=page) for level, title, page in document.get_toc() if page > 0]
        return dict(toc=toc_ranges(toc, len(document)), unit_count=len(document), image_count=0)


def ingest(workspace, entries):
    documents = []
    for entry in entries:
        out = workspace / "work" / entry["role"] / entry["doc_id"]
        out.mkdir(parents=True, exist_ok=True)
        source = workspace / entry["source"]
        parse = ingest_pdf if entry["type"] == "pdf" else ingest_word
        documents.append({**entry, "content": (out / "content.md").relative_to(workspace).as_posix(), **parse(source, out)})
    target = workspace / "work" / "manifest.json"
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps({"version": 1, "documents": documents}, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(target)
    return documents


if __name__ == "__main__":
    workspace = Path.cwd()
    ingest(workspace, json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")))
