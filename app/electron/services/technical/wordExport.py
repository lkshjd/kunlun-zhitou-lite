"""Create editable chapters and compose edited DOCX volumes in memory."""
import base64
import json
import re
import sys
from io import BytesIO
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor
from docx.text.paragraph import Paragraph
from docx.text.run import Run
from docxcompose.composer import Composer

services = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(services / 'business'), str(services / 'export')]
from templateStyle import ALIGN, VARIANTS, apply as apply_furniture
from wordCore import (
    add_toc_field, apply_font_spec, apply_heading_level, create_standard_document, ensure_table_grid_style,
    fit_table_width, property_node, section_width_twips, toc_instruction,
)

PARAGRAPH_ALIGN = {**ALIGN, 'both': WD_ALIGN_PARAGRAPH.JUSTIFY}


def save(doc):
    output = BytesIO()
    doc.save(output)
    return output.getvalue()


def set_heading(doc, paragraph, level):
    apply_heading_level(doc, paragraph, level)
    props = paragraph._p.pPr
    if props.numPr is not None:
        props.numPr.get_or_add_ilvl().val = level - 1


def volume_doc(item):
    doc = Document(BytesIO(base64.b64decode(item['buffer'], validate=True)))
    first = next(doc.iter_inner_content(), None)
    if not isinstance(first, Paragraph) or not heading_level(first):
        first = doc.add_paragraph()
        doc._element.body.insert(0, first._p)
    # Keep drawings, bookmarks, and section properties of the existing title.
    text = first._p.xpath('./w:r/w:t | ./w:hyperlink/w:r/w:t')
    if text:
        text[0].text = item['title']
        for part in text[1:]:
            part.getparent().remove(part)
    else:
        first.add_run(item['title'])
    set_heading(doc, first, item['level'])
    return doc


def volume(item):
    return save(volume_doc(item))


def compose_chapters(items, *, break_h1=True):
    if not items:
        raise ValueError('请至少提供一个章节')
    docs = [volume_doc(item) for item in items]
    master = docs[0]
    composer = Composer(master)
    for item, doc in zip(items[1:], docs[1:]):
        if break_h1 and item['level'] == 1:
            first = next((part for part in doc.iter_inner_content() if isinstance(part, Paragraph)), None)
            if first is not None:
                first.paragraph_format.page_break_before = True
        composer.append(doc, remove_property_fields=False)
    composer.renumber_docpr_ids()
    composer.renumber_nvpicpr_ids()
    return composer.doc


def heading_level(p):
    direct = p._p.xpath('./w:pPr/w:outlineLvl/@w:val')
    if direct:
        return int(direct[0]) + 1 if re.fullmatch('[0-5]', direct[0]) else None
    match = re.fullmatch(r'heading ?([1-6])', p.style.name, re.I) if p.style else None
    return int(match[1]) if match else None


def format_runs(paragraph, row, heading=False, strict=False, preview=False):
    elements = paragraph._p.xpath('.//w:r' if strict else './w:r | ./w:hyperlink/w:r')
    for element in elements:
        run = Run(element, paragraph)
        if not strict and not run.text:
            continue
        set_font(run.font, row)
        if strict:
            props = run._r.rPr
            for node in props.xpath('./w:rStyle | ./w:w | ./w:spacing | ./w:shd | ./w:highlight'):
                props.remove(node)
            black_font(run.font, row)
        elif heading:
            run.font.color.rgb = RGBColor(0, 0, 0)
            run.bold = row['bold']
        else:
            if preview:
                run.font.color.rgb = RGBColor(0, 0, 0)
            if row.get('bold'):
                run.bold = True


def set_font(font, row):
    apply_font_spec(font, row['font'], row['size'], color_rgb=None, italic=None)


def black_font(font, row):
    font.color.rgb = RGBColor(0, 0, 0)
    font.bold = font.cs_bold = row.get('bold', False)
    font.italic = font.cs_italic = False


def exact_spacing(fmt, points):
    fmt.line_spacing_rule = None
    fmt.line_spacing = Pt(points)


def first_line(fmt, row, strict=False):
    fmt.first_line_indent = Pt(row.get('indent', 0) * row['size'])
    indent = fmt._element.pPr.ind
    for attr in ('firstLineChars', 'hangingChars'):
        indent.attrib.pop(qn('w:' + attr), None)
    if strict:
        for attr in ('left', 'right', 'start', 'end', 'leftChars', 'rightChars', 'startChars', 'endChars'):
            indent.attrib.pop(qn('w:' + attr), None)


def line_spacing(fmt, body):
    if body['lineRule'] == 'exact':
        exact_spacing(fmt, body['line'])
    else:
        fmt.line_spacing = float(body['line'])


def sync_builtin_styles(doc, style):
    if 'Normal' not in doc.styles:
        doc.styles.add_style('Normal', WD_STYLE_TYPE.PARAGRAPH)
    normal = doc.styles['Normal']
    body = style['body']
    for level, row in enumerate([body, *style['headings']]):
        name = f'Heading {level}' if level else 'Normal'
        if name not in doc.styles:
            doc.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
        target = doc.styles[name]
        if level:
            target.next_paragraph_style = normal
        if style['strictBlind']:
            row = {**row, 'bold': level == 1}
        set_font(target.font, row)
        black_font(target.font, row)
        fmt = target.paragraph_format
        fmt.alignment = PARAGRAPH_ALIGN[row['align']]
        fmt.space_before, fmt.space_after = Pt(row['before']), Pt(row['after'])
        first_line(fmt, row, style['strictBlind'])
        line_spacing(fmt, body)


WRITTEN_NUMBER = re.compile(
    r'^\s*(?:第\s*[零〇一二三四五六七八九十百千万两0-9０-９]+\s*[章节篇部分][、.．:：]?'
    r'|[零〇一二三四五六七八九十百千万两]+[、.．]'
    r'|\d+(?:[.．]\d+)*(?:[、.．)）](?!\d)|(?=\s)))\s*'
)


def chinese_number(value):
    if value >= 100:
        return str(value)
    digits = '零一二三四五六七八九'
    tens, ones = divmod(value, 10)
    if not tens:
        return digits[ones]
    return (digits[tens] if tens > 1 else '') + '十' + (digits[ones] if ones else '')


def number_heading(p, level, counts):
    counts[level - 1] += 1
    counts[level:] = [0] * (len(counts) - level)
    # Fill implicit parents when an imported chapter skips a heading level.
    for i in range(level - 1):
        counts[i] = counts[i] or 1
    prefix = (chinese_number(counts[0]) if level == 1 else '.'.join(map(str, counts[1:level]))) + '、'
    nodes = p._p.xpath('.//w:t[not(ancestor::w:drawing or ancestor::w:pict or ancestor::w:object)]')
    text = ''.join(node.text or '' for node in nodes)
    if not nodes:
        p.add_run(prefix)
        return
    match = WRITTEN_NUMBER.match(text)
    remaining = match.end() if match else len(text) - len(text.lstrip())
    for node in nodes:
        value = node.text or ''
        node.text = value[remaining:]
        remaining -= min(remaining, len(value))
        if not remaining:
            break
    nodes[0].text = prefix + (nodes[0].text or '')


def format_paragraph(doc, p, style, num_id, counts, strict, preview):
    level = heading_level(p)
    body = style['body']
    row = style['headings'][level - 1] if level else body
    if strict:
        props = p._p.get_or_add_pPr()
        for node in props.xpath('./w:numPr | ./w:outlineLvl | ./w:shd'):
            props.remove(node)
        if level == 1:
            set_heading(doc, p, level)
        else:
            p.style = 'Normal'
            p.paragraph_format.keep_with_next = False
    elif level:
        set_heading(doc, p, level)
        props = p._p.pPr
        if not preview and (num_id is not None or style['numbering'] in ('none', 'blind_dunhao')):
            if props.numPr is not None:
                props.remove(props.numPr)
            if num_id is not None:
                num = props.get_or_add_numPr()
                num.get_or_add_ilvl().val = level - 1
                num.get_or_add_numId().val = num_id
    if level and counts is not None:
        number_heading(p, level, counts)
    fmt = p.paragraph_format
    fmt.space_before, fmt.space_after = Pt(row['before']), Pt(row['after'])
    strict_format = style['strictBlind']
    if strict_format:
        clear_auto_spacing(p)
    line_spacing(fmt, body)
    if strict_format or level or (not p._p.xpath('./w:pPr/w:numPr | .//w:drawing') and (preview or p.text.strip())):
        fmt.alignment = PARAGRAPH_ALIGN[row['align']]
        first_line(fmt, row, strict_format)
    if strict_format:
        row = {**row, 'bold': level == 1}
    format_runs(p, row, bool(level), strict_format, preview)


def clear_auto_spacing(p):
    spacing = p._p.pPr.spacing
    for attr in ('beforeLines', 'afterLines', 'beforeAutospacing', 'afterAutospacing'):
        spacing.attrib.pop(qn('w:' + attr), None)


def format_table(table, style, strict, preview=False):
    if strict:
        for node in table._tbl.xpath('.//w:shd | .//w:tcBorders | .//w:tblPrEx/w:tblBorders | ./w:tblPr/w:tblStyle | ./w:tblPr/w:tblBorders'):
            node.getparent().remove(node)
    ensure_table_grid_style(table._tbl, border_sz=round(style['border'] * 8) if style['border'] else None, color='000000',
                            repeat_header=style['repeatHeader'], keep_rows=style['keepRows'], center_table=style['center'])
    for element in table._tbl.xpath('.//w:p'):
        p = Paragraph(element, table)
        if style['linePt']:
            exact_spacing(p.paragraph_format, style['linePt'])
            p.paragraph_format.space_before = p.paragraph_format.space_after = Pt(0)
            clear_auto_spacing(p)
        if strict and not preview:
            p.style = 'Normal'
            for node in element.xpath('./w:pPr/w:outlineLvl'):
                node.getparent().remove(node)
        format_runs(p, style, strict=strict, preview=preview)


def clean_blind_body(doc):
    body = doc._element.body
    # The composer inserts section breaks between independently edited chapters.
    # All chapters share one page setup in a strict export.
    for node in body.xpath('.//w:pPr/w:sectPr | .//w:pPr/w:pageBreakBefore | .//w:br[@w:type="page"] | .//w:lastRenderedPageBreak'):
        node.getparent().remove(node)
    for node in doc.styles.element.xpath('.//w:pPr/w:pageBreakBefore'):
        node.getparent().remove(node)
    for p in doc.paragraphs:
        for node in p._p.xpath('.//w:t[not(ancestor::w:tbl)]'):
            node.text = re.sub(r'\s+', '', node.text or '')
        for node in p._p.xpath('.//w:tab[not(ancestor::w:tbl)]'):
            node.getparent().remove(node)
        if not p._p.xpath('.//w:drawing | .//w:pict | .//w:object') and not p._p.xpath('.//w:t[text()]'):
            p._p.getparent().remove(p._p)


def grayscale_images(doc):
    try:
        from PIL import Image
    except ImportError:
        return
    for part in set(doc.part.related_parts.values()):
        if part.content_type not in ('image/png', 'image/jpeg'):
            continue
        with Image.open(BytesIO(part.blob)) as source:
            output = BytesIO()
            source.convert('L').save(output, format=source.format)
            part._blob = output.getvalue()


def add_cover(first, cover):
    title = first.insert_paragraph_before(re.sub(r'\s+', '', cover['text']), 'Normal')
    fmt = title.paragraph_format
    fmt.alignment = WD_ALIGN_PARAGRAPH.CENTER
    fmt.space_before = fmt.space_after = Pt(0)
    fmt.keep_with_next = False
    first_line(fmt, cover, strict=True)
    exact_spacing(fmt, cover['linePt'])
    format_runs(title, cover, strict=True)
    first.paragraph_format.page_break_before = True


def style_book(doc, request):
    style = request['style']
    full_book = 'chapters' in request
    strict = full_book and style['strictBlind']
    sync_builtin_styles(doc, style)
    page = style['page']
    width, height = request['paper']
    for section in reversed(list(doc.sections)):
        section.orientation = WD_ORIENT.LANDSCAPE if page['landscape'] else WD_ORIENT.PORTRAIT
        section.page_width = Mm(height if page['landscape'] else width)
        section.page_height = Mm(width if page['landscape'] else height)
        for edge in ('top', 'bottom', 'left', 'right'):
            setattr(section, edge + '_margin', Mm(page[edge]))
        section.header_distance, section.footer_distance = Mm(page['header']), Mm(page['footer'])
        if full_book:
            for prefix in VARIANTS:
                for side in ('header', 'footer'):
                    getattr(section, prefix + side).is_linked_to_previous = True
            for restart in section._sectPr.xpath('./w:pgNumType'):
                restart.attrib.pop(qn('w:start'), None)

    # Copy the M2 list once after composition so all chapters share one counter.
    num_id = None
    ref = None
    if request.get('reference'):
        ref = Document(BytesIO(base64.b64decode(request['reference'])))
        if style['numbering'] in ('decimal', 'chinese'):
            sample = ref.paragraphs[-1]._p
            Composer(doc).add_numberings(ref, sample)
            num_id = sample.pPr.numPr.numId.val
    counts = [0] * 6 if full_book and style['numbering'] == 'blind_dunhao' else None
    for p in doc.paragraphs:
        if not full_book or p.text.strip() or heading_level(p) or strict:
            format_paragraph(doc, p, style, num_id, counts, strict, preview=not full_book)
    available = section_width_twips(doc.sections[-1]._sectPr)
    for table in doc.tables:
        format_table(table, style['table'], style['strictBlind'], preview=not full_book)
        fit_table_width(table._tbl, available, fixed=True)
    if not full_book:
        return save(doc)
    if strict:
        clean_blind_body(doc)
        grayscale_images(doc)
        style = {**style, 'blind': True, 'pageNumber': 'none'}
    if style['toc'] and not strict:
        first = doc.paragraphs[0]
        title = first.insert_paragraph_before('目录')
        title.alignment = WD_ALIGN_PARAGRAPH.CENTER
        cached = ref._element.body.xpath('./w:sdt') if ref is not None else []
        if cached:
            # Preserve the cached entries and their links from the technical export reference.
            for field in cached[0].iter(qn('w:instrText')):
                if re.match(r'^\s*TOC\b', field.text or '', re.I):
                    field.text = toc_instruction(style['tocDepth'])
            first._p.addprevious(cached[0])
            property_node(doc.settings.element, 'updateFields', val='true')
        else:
            first._p.addprevious(add_toc_field(doc, style['tocDepth'])._p)
        first.paragraph_format.page_break_before = True
    if full_book and style['cover']['enabled']:
        add_cover(doc.paragraphs[0], style['cover'])
    return apply_furniture(save(doc), style)


BOLD = re.compile(r'(?<!\\)\*\*([^*\s](?:[^*]*?[^*\s])?)\*\*')
SUBHEADING = re.compile(r'^(#{1,6})\s+(\S.*?)\s*$')
LIST_ITEM = re.compile(r'^([-*+]|\d+[.)])[^\S\r\n]+(.*)$')
PIPE = re.compile(r'(?<!\\)\|')
DIVIDER = re.compile(r':?-{3,}:?')


def inline(paragraph, text, bold=False):
    start = 0
    for match in BOLD.finditer(text):
        if match.start() > start:
            paragraph.add_run(text[start:match.start()]).bold = True if bold else None
        paragraph.add_run(match[1]).bold = True
        start = match.end()
    if start < len(text):
        paragraph.add_run(text[start:]).bold = True if bold else None


def cells(line):
    parts = PIPE.split(line.strip())
    if len(parts) == 1:
        return None
    if not parts[-1]:
        parts.pop()
    if parts and not parts[0]:
        parts.pop(0)
    return [part.strip().replace(r'\|', '|') for part in parts]


def table_block(lines, start):
    if start + 2 >= len(lines):
        return None
    headers = cells(lines[start])
    divider = cells(lines[start + 1]) or [lines[start + 1].strip()]
    if not headers or len(divider) != len(headers) or not all(DIVIDER.fullmatch(mark) for mark in divider):
        return None
    rows = [headers]
    end = start + 2
    while end < len(lines):
        line = lines[end]
        row = cells(line)
        if not row or SUBHEADING.match(line) or LIST_ITEM.match(line):
            break
        # Leave a subsequent table's header for the next block even without a blank separator.
        if len(rows) > 1 and end + 1 < len(lines):
            marks = cells(lines[end + 1]) or [lines[end + 1].strip()]
            if len(marks) == len(row) and all(DIVIDER.fullmatch(mark) for mark in marks):
                break
        rows.append(row)
        end += 1
    return (rows, divider, end) if len(rows) > 1 else None


def add_markdown_table(doc, rows, divider):
    columns = len(divider)
    table = doc.add_table(rows=len(rows), cols=columns)
    ensure_table_grid_style(table._tbl, color='000000')
    fit_table_width(table._tbl, section_width_twips(doc.sections[-1]._sectPr), fixed=True)
    for index, (row, values) in enumerate(zip(table.rows, rows)):
        for col, (cell, mark) in enumerate(zip(row.cells, divider)):
            p = cell.paragraphs[0]
            p.alignment = (WD_ALIGN_PARAGRAPH.CENTER if mark.startswith(':') and mark.endswith(':') else
                           WD_ALIGN_PARAGRAPH.RIGHT if mark.endswith(':') else WD_ALIGN_PARAGRAPH.LEFT)
            inline(p, values[col] if col < len(values) else '', bold=index == 0)


def add_chapter_body(doc, item):
    lines = re.split(r'\r\n?|\n', item['text'])
    index = 0
    while index < len(lines):
        line = lines[index]
        index += 1
        if match := SUBHEADING.fullmatch(line):
            heading = re.sub(r'\s+#+\s*$', '', match[2])
            if BOLD.sub(r'\1', heading).strip() == item['title'].strip():
                continue
            p = doc.add_paragraph()
            inline(p, heading, bold=item['level'] == 6)
            if item['level'] < 6:
                set_heading(doc, p, min(6, max(item['level'] + 1, len(match[1]))))
        elif match := LIST_ITEM.fullmatch(line):
            prefix = '•' if match[1] in '-*+' else match[1]
            inline(doc.add_paragraph(), prefix + ' ' + match[2])
        elif block := table_block(lines, index - 1):
            rows, divider, index = block
            add_markdown_table(doc, rows, divider)
        else:
            inline(doc.add_paragraph(), line)


def execute(request):
    if 'restyle' in request:
        doc = Document(BytesIO(base64.b64decode(request['restyle'], validate=True)))
    elif 'chapter' in request:
        item = request['chapter']
        doc = create_standard_document()
        set_heading(doc, doc.add_paragraph(item['title']), item['level'])
        add_chapter_body(doc, item)
    else:
        style = request.get('style')
        strict_blind = bool(style and style.get('strictBlind'))
        doc = compose_chapters(request['chapters'], break_h1=not strict_blind)
    return style_book(doc, request) if request.get('style') else save(doc)


if __name__ == '__main__':
    result = execute(json.load(sys.stdin))
    json.dump({'buffer': base64.b64encode(result).decode('ascii')}, sys.stdout)
