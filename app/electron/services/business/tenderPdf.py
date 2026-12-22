"""Read a local tender PDF; leave image-only documents to the OCR pipeline."""
import json
import sys
from pathlib import Path

import pdfplumber
import pymupdf


def page_text(page, layout):
    flags = pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES
    blocks = page.get_text('dict', flags=flags)['blocks']
    if not blocks:
        return ''

    items = []
    tables = []
    for table in layout.find_tables():
        rows = [[' '.join((cell or '').split()) for cell in row] for row in table.extract()]
        if not any(any(row) for row in rows):
            continue
        # Preserve empty columns, including those covered by merged headers.
        body = '\n'.join(' | '.join(row) for row in rows)
        box = pymupdf.Rect(table.bbox)
        tables.append(box)
        items.append((box.y0, box.x0, f'【表格{len(tables)}】\n{body}'))

    # PyMuPDF uses unrotated crop coordinates; pdfplumber uses the displayed media box.
    offset = pymupdf.Point(layout.cropbox[:2])
    rotation = page.rotation_matrix
    for block in blocks:
        for line in block['lines']:
            parts = []
            for span in line['spans']:
                rect = pymupdf.Rect(span['bbox']) * rotation
                center = (rect.tl + rect.br) * 0.5 + offset
                if not any(center in box for box in tables):
                    parts.append(span['text'])
            text = ''.join(parts).strip()
            if text:
                pos = (pymupdf.Rect(line['bbox']) * rotation).tl + offset
                items.append((pos.y, pos.x, text))
    return '\n'.join(text for _, _, text in sorted(items, key=lambda item: item[:2]))


def extract(path):
    if not path.is_file():
        raise ValueError('招标文件不存在或不是本地文件')
    pages = []
    has_scan = False
    with pymupdf.open(path) as doc:
        if not doc.is_pdf or doc.needs_pass:
            raise ValueError('请提供未加密的 PDF 文件')
        with pdfplumber.open(path) as pdf:
            for number, page in enumerate(doc, 1):
                layout = pdf.pages[number - 1]
                try:
                    text = page_text(page, layout)
                    if not text and not has_scan and layout.images:
                        has_scan = True
                finally:
                    layout.close()
                if text:
                    pages.append(f'【第{number}页】\n{text}')
    result = {'text': '\n\n'.join(pages)}
    if pages and has_scan:
        result['needsOcr'] = True
    return result


if __name__ == '__main__':
    payload = json.load(sys.stdin)
    json.dump(extract(Path(payload['path'])), sys.stdout, ensure_ascii=False)
