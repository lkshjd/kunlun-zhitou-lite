"""Build editable tender forms without importing unrelated sections from reference files."""
from contextlib import contextmanager, redirect_stdout
from copy import deepcopy
from io import BytesIO
import math
import os
from pathlib import Path
import re
import shutil
from stat import S_ISREG
import subprocess
import sys
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Mm, Pt
from docx.table import Table
from lxml import etree
from PIL import Image

from docxBlocks import BlockEditor, expand_blocks, fill_cells, heading_style
from docxLayout import safe_to_open
from docxTemplate import plain_text
from mergeDocx import compose_volumes
from paragraphFormat import apply_paragraph_rules, apply_style, validate_style
from templateStyle import apply
from wordCore import (
    DEFAULT_HEADING_SIZES, add_center_page_number, create_standard_document, ensure_table_grid_style, fit_table_width,
    relax_exact_layout, section_width_twips, word_int,
)


def pdf_grids(path, page):
    with redirect_stdout(sys.stderr):
        import fitz
    with redirect_stdout(sys.stderr), fitz.open(str(path)) as pdf:
        if type(page) is not int or not 1 <= page <= len(pdf):
            raise ValueError('请按招文 PDF 的实际页码定位表格')
        result = []
        sheet = pdf[page - 1]
        for table in sheet.find_tables().tables:
            xs = sorted({x for box in table.cells for x in box[::2]})
            ys = sorted({y for box in table.cells for y in box[1::2]})
            cells = []
            for row, values in zip(table.rows, table.extract()):
                for box, text in zip(row.cells, values):
                    if not box:
                        continue
                    x, y, right, bottom = box
                    cells.append(dict(row=ys.index(y), col=xs.index(x), end_row=ys.index(bottom)-1,
                                      end_col=xs.index(right)-1, text=(text or '').replace('\n', '')))
            result.append(dict(xs=xs, ys=ys, cells=cells))
        return result


def grid_table(doc, grid, size):
    xs, ys = grid['xs'], grid['ys']
    rows, cols = len(ys)-1, len(xs)-1
    if not rows or not cols or rows * cols > 10000:
        raise ValueError('招文表格网格异常，请按原页手动指定 rows')
    table = doc.add_table(rows=rows, cols=cols)
    table.style = 'Table Grid'
    table.autofit = False
    section = doc.sections[-1]
    width = section.page_width - section.left_margin - section.right_margin
    original = table._cells
    for col, column in enumerate(table.columns):
        column.width = int(width * (xs[col+1]-xs[col]) / (xs[-1]-xs[0]))
        for cell in original[col::cols]:
            cell.width = column.width
    for i, row in enumerate(table.rows):
        row.height = Pt((ys[i+1]-ys[i]) * .91)
    for box in grid['cells']:
        first = box['row'] * cols + box['col']
        last = box['end_row'] * cols + box['end_col']
        cell = original[first]
        if first != last:
            cell = cell.merge(original[last])
        cell.text = box['text']
        apply_style(cell.paragraphs[0], dict(font='宋体', size_pt=size, align='center',
                                            line_spacing=1.05, space_before_pt=0, space_after_pt=0))
    fit_table_width(table._tbl, width // 635, fixed=True)
    ensure_table_grid_style(table._tbl, center_table=True)
    return table


def _new_bid_document():
    return create_standard_document()


def _add_page_number(section):
    return add_center_page_number(section)


def render_volume(inputs, blocks, data, picture, rules, *, default_page_number=True):
    if not isinstance(blocks, list) or not blocks:
        raise ValueError('按招文编排的分册须提供非空 blocks')
    doc = _new_bid_document()
    if default_page_number:
        _add_page_number(doc.sections[0])
    editor = BlockEditor(doc, [], picture, data)
    grids = {}
    source = None
    for block in expand_blocks(blocks, data):
        if block['type'] != 'tender_table':
            if 'template' in block:
                raise ValueError('按招文编排请使用 tender_table 或 rows')
            editor.block(block)
            continue
        index = block.get('table', 0)
        if type(index) is not int or index < 0:
            raise ValueError('招文表索引从 0 起')
        if 'page' in block:
            page = block['page']
            if page not in grids:
                grids[page] = pdf_grids(inputs / 'tender.pdf', page)
            if index >= len(grids[page]):
                raise ValueError(f'招文第 {page} 页未找到指定网格表，请按原文改用 rows')
            table = grid_table(doc, grids[page][index], block.get('size_pt', 10.5))
        else:
            if source is None:
                source = Document(inputs / 'tender.docx')
            node = deepcopy(source.tables[index]._tbl)
            if node.xpath('.//@r:id|.//@r:embed|.//@r:link|.//w:drawing|.//w:object|.//w:fldChar'):
                raise ValueError('原表含外部关系、图片或域，请按原文改用 rows')
            doc._body._body.insert_element_before(node, 'w:sectPr')
            table = Table(node, doc._body)
        fill_cells(table, block.get('cells', []))
    if rules:
        apply_paragraph_rules(doc, rules)
    relax_exact_layout(doc.element)
    buffer = BytesIO()
    doc.save(buffer)
    return dict(buffer=buffer.getvalue(), text=plain_text(doc), unfilled=[])


@contextmanager
def _sandbox_tempdir(base_dir, prefix='tf-'):
    """Create a temporary directory inheriting parent ACLs (avoids Python 3.12+ 0o700 DACL lockout in Windows sandboxes)."""
    root = Path(base_dir) / 'tmp'
    root.mkdir(parents=True, exist_ok=True)
    path = root / f'{prefix}{uuid4().hex[:10]}'
    path.mkdir(parents=True, exist_ok=False)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


def _prepend_headings_to_docx(docx_bytes, heading_blocks, data, style):
    """Prepend standalone chapter heading(s) into an imported volume to avoid stranding them on a blank page."""
    doc = Document(BytesIO(docx_bytes))
    editor = BlockEditor(doc, [], None, data)
    body = doc.element.body
    insert_at = 0
    for block in expand_blocks(heading_blocks, data):
        node = editor.block(block)
        body.remove(node)
        body.insert(insert_at, node)
        insert_at += 1
    out = BytesIO()
    doc.save(out)
    return out.getvalue()


def render_master(inputs, target, blocks, data, picture, rules, available_volumes, *, evidence_attachment):
    if not isinstance(blocks, list) or not blocks or not all(isinstance(block, dict) for block in blocks):
        raise ValueError('按招文编排的总册须提供非空 blocks')
    if not isinstance(rules, list):
        raise ValueError('master.format_rules 须为规则数组')
    available = set(available_volumes)
    style = data.get('stylePreset')

    def render_segment(segment):
        buffer = render_volume(inputs, segment, data, picture, [], default_page_number=not style)['buffer']
        # Imported volumes already carry the preset. Apply it once to newly rendered sections.
        return apply(buffer, style) if style else buffer

    def segments():
        pending = []
        for block in blocks:
            kind = block.get('type')
            if kind not in ('import_volume', 'evidence'):
                pending.append(block)
                continue
            if kind == 'evidence':
                # A heading immediately before the attachment belongs on its first page.
                headings = []
                while pending and pending[-1].get('type') == 'heading':
                    headings.append(pending.pop())
                if pending:
                    yield render_segment(pending)
                    pending = []
                titles = list(expand_blocks(reversed(headings), data))
                raw_bytes = evidence_attachment(block.get('spec'), titles)
                yield apply(raw_bytes, style) if style else raw_bytes
                continue
            name = block.get('template')
            if (not isinstance(name, str) or name not in available or Path(name).name != name
                    or any(char in name for char in ('/', '\\', ':'))):
                raise ValueError('import_volume 须引用本轮已装配的分册文件名')
            imported = target / name
            try:
                info = imported.lstat()
            except FileNotFoundError as error:
                raise ValueError(f'总册引用的分册尚未装配：{name}') from error
            if not S_ISREG(info.st_mode) or info.st_nlink != 1 or imported.resolve().parent != target.resolve():
                raise ValueError(f'总册引用的分册须为成品目录内的普通文件：{name}')
            raw_bytes = imported.read_bytes()
            if pending:
                if all(item.get('type') == 'heading' for item in pending):
                    raw_bytes = _prepend_headings_to_docx(raw_bytes, pending, data, style)
                else:
                    yield render_segment(pending)
                pending = []
            yield raw_bytes
        if pending:
            yield render_segment(pending)

    composer = compose_volumes(segments(), preserve_paragraph_defaults=True)
    apply_paragraph_rules(composer.doc, rules)
    output = BytesIO()
    composer.save(output)
    return dict(buffer=ensure_ooxml_tables_and_headings(output.getvalue()), text=plain_text(composer.doc))


_TCPR_AFTER_VALIGN = {qn('w:hideMark'), qn('w:headers'), qn('w:tcPrChange')}
_AUTOSPACE_TAGS = (qn('w:autoSpaceDE'), qn('w:autoSpaceDN'))
_COLOR_ATTRS = (qn('w:val'), qn('w:color'), qn('w:fill'))
_FORMAT_HEADING_RE = re.compile(r'第[一二三四五六七八九十\d]+章\s*投标文件\s*格式')
_FORMAT_FALLBACK_RE = re.compile(r'投标文件\s*格式')
_CHAPTER_HEADING_RE = re.compile(r'^第[一二三四五六七八九十\d]+章\b')
_PAGE_NUMBER = re.compile(r'(?:-?\s*\d{1,4}\s*-?|[—–-]\s*\d{1,4}\s*[—–-]|第\s*\d{1,4}\s*页)')
_TOC_LEADER = re.compile(r'(?:\.{3,}|…+|．{3,})\s*\d+$')
_LEVEL_ONE = re.compile(r'^(?:第[一二三四五六七八九十百\d]+章\s*\S+|[一二三四五六七八九十]+、\S+)')
_LEVEL_TWO = re.compile(r'^[（(][一二三四五六七八九十\d]+[）)]\s*[、.]?\s*\S+')
_NON_TEXT = {qn(f'w:{tag}') for tag in ('drawing', 'pict', 'object', 'fldChar', 'fldSimple', 'instrText', 'delInstrText')}
_AFTER_OUTLINE = {qn(f'w:{tag}') for tag in ('divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange')}
_VISIBLE = _NON_TEXT | {qn(f'w:{tag}') for tag in ('sym', 'footnoteReference', 'endnoteReference', 'commentReference')}
_EMPTY_RUN = {qn(f'w:{tag}') for tag in ('rPr', 't', 'tab', 'br', 'lastRenderedPageBreak')}


def _insert_before(parent, element, following):
    index = next((i for i, child in enumerate(parent) if child.tag in following), len(parent))
    parent.insert(index, element)


def _layout_only(paragraph):
    return (paragraph.tag == qn('w:p') and paragraph.find('.//' + qn('w:numPr')) is None and
            all(child.tag == qn('w:pPr') or (child.tag == qn('w:r') and
                all(node.tag in _EMPTY_RUN and (node.tag != qn('w:t') or not (node.text or '').strip())
                    for node in child)) for child in paragraph))


def _section_end(paragraph):
    return paragraph.find(qn('w:pPr') + '/' + qn('w:sectPr'))


def _remove_empty_sections(body):
    empty = []
    previous_end = previous_section = None
    removed = 0
    for node in list(body):
        if node.tag == qn('w:sectPr'):
            if empty is not None and previous_section is not None:
                body.replace(node, previous_section)
                if _layout_only(previous_end):
                    body.remove(previous_end)
                for paragraph in empty:
                    body.remove(paragraph)
                removed += 1
            break
        if empty is not None:
            if _layout_only(node):
                empty.append(node)
            else:
                empty = None
        section = _section_end(node)
        if section is None:
            continue
        if empty is not None:
            for paragraph in empty:
                body.remove(paragraph)
            removed += 1
        else:
            previous_end, previous_section = node, section
        empty = []
    return removed


def _collapse_page_breaks(body):
    # Section properties are stored at the end of their section, including the type that starts it.
    boundaries = {}
    next_type = None
    for node in reversed(list(body)):
        props = node if node.tag == qn('w:sectPr') else _section_end(node)
        if props is not None:
            boundaries[node] = next_type in ('nextPage', 'oddPage', 'evenPage')
            kind = props.find(qn('w:type'))
            next_type = 'nextPage' if kind is None else kind.get(qn('w:val'), 'nextPage')
    separated, pending = True, None
    removed = 0
    emptied = set()

    def remove(marker, paragraph):
        marker.getparent().remove(marker)
        emptied.add(paragraph)

    for node in body:
        if node.tag != qn('w:p'):
            if node.tag != qn('w:sectPr'):
                separated, pending = False, None
            continue
        for marker in list(node.iter()):
            if ((marker.tag == qn('w:br') and marker.get(qn('w:type')) == 'page') or
                    (marker.tag == qn('w:pageBreakBefore') and marker.get(qn('w:val')) not in ('0', 'false', 'off'))):
                if separated:
                    remove(marker, node)
                    removed += 1
                else:
                    separated, pending = True, (marker, node)
            elif marker.tag in _VISIBLE or (marker.tag == qn('w:t') and (marker.text or '').strip()):
                separated, pending = False, None
        if boundaries.get(node):
            if pending:
                remove(*pending)
                removed += 1
            separated, pending = True, None
    if pending:
        remove(*pending)
        removed += 1
    for paragraph in emptied:
        still_breaks = any(node.get(qn('w:type')) in ('page', 'column') for node in paragraph.iter(qn('w:br')))
        before = paragraph.find(qn('w:pPr') + '/' + qn('w:pageBreakBefore'))
        if not still_breaks and before is None and _section_end(paragraph) is None and _layout_only(paragraph):
            body.remove(paragraph)
    return removed


def _visible_borders(borders):
    return borders is not None and any(edge.get(qn('w:val')) not in (None, 'none', 'nil') for edge in borders)


def _bordered_styles(styles):
    if styles is None:
        return {'TableGrid'}
    parents = {}
    bordered = set()
    for style in styles.findall(qn('w:style')):
        if style.get(qn('w:type')) != 'table':
            continue
        name = style.get(qn('w:styleId'))
        base = style.find(qn('w:basedOn'))
        parents[name] = None if base is None else base.get(qn('w:val'))
        if any(_visible_borders(borders) for borders in style.iter(qn('w:tblBorders'))):
            bordered.add(name)
    for style in parents:
        seen, parent = set(), style
        while parent and parent not in seen:
            if parent in bordered:
                bordered.add(style)
                break
            seen.add(parent)
            parent = parents.get(parent)
    return bordered


def _repair_tables(root, body, styles, stats, fallback_width):
    widths = {}
    if body is not None:
        width = fallback_width
        for node in reversed(list(body)):
            section = node if node.tag == qn('w:sectPr') else _section_end(node)
            if section is not None:
                width = section_width_twips(section)
            for table in node.iter(qn('w:tbl')):
                widths[table] = width
    bordered = set()
    for cell_borders in root.iter(qn('w:tcBorders')):
        if _visible_borders(cell_borders):
            table = next(cell_borders.iterancestors(qn('w:tbl')), None)
            if table is not None:
                bordered.add(table)
    changed = False
    for table in root.iter(qn('w:tbl')):
        width = widths.get(table, fallback_width)
        cell = next(table.iterancestors(qn('w:tc')), None)
        if cell is not None:
            preferred = cell.find(qn('w:tcPr') + '/' + qn('w:tcW'))
            if preferred is not None and preferred.get(qn('w:type')) == 'dxa':
                width = min(width, max(1, word_int(preferred, 'w', width)))
        changed |= fit_table_width(table, width)
        props = table.find(qn('w:tblPr'))
        borders = props.find(qn('w:tblBorders'))
        style = props.find(qn('w:tblStyle'))
        inherited = style is not None and style.get(qn('w:val')) in styles
        if table in bordered or _visible_borders(borders) or (borders is None and inherited):
            repaired, aligned = ensure_table_grid_style(table, repeat_header=None, keep_rows=None)
            changed |= repaired
            stats['table_borders_added'] += borders is None
            stats['cells_valigned'] += aligned
    return changed


def _repair_ooxml_structure(root, stats, remove_page_numbers, styles, heading_styles, fallback_width):
    lines, heights = relax_exact_layout(root)
    stats['line_spacing_relaxed'] += lines
    stats['row_heights_relaxed'] += heights
    body = root.find(qn('w:body'))
    changed = _repair_tables(root, body, styles, stats, fallback_width) or bool(lines or heights)

    if body is None:
        return changed
    for paragraph in body.findall(qn('w:p')):
        text_nodes = list(paragraph.iter(qn('w:t')))
        text = ''.join(node.text or '' for node in text_nodes).strip()
        if not text or any(node.tag in _NON_TEXT for node in paragraph.iter()):
            continue
        if remove_page_numbers and _PAGE_NUMBER.fullmatch(text):
            if next(paragraph.iter(qn('w:sectPr')), None) is not None or any(br.get(qn('w:type')) in ('page', 'column')
                                                         for br in paragraph.iter(qn('w:br'))):
                # Keep explicit layout boundaries carried by a page-number paragraph.
                for node in text_nodes:
                    node.getparent().remove(node)
            else:
                body.remove(paragraph)
            stats['page_numbers_removed'] += 1
            changed = True
            continue
        if len(text) > 40 or re.search(r'[。；;]', text) or _TOC_LEADER.search(text):
            continue
        level = '0' if _LEVEL_ONE.match(text) else '1' if _LEVEL_TWO.match(text) else None
        if level is None:
            continue
        props = paragraph.find(qn('w:pPr'))
        style = props.find(qn('w:pStyle')) if props is not None else None
        if style is not None and style.get(qn('w:val')) in heading_styles:
            continue
        if props is None:
            props = etree.Element(qn('w:pPr'))
            paragraph.insert(0, props)
        if props.find(qn('w:outlineLvl')) is None:
            _insert_before(props, etree.Element(qn('w:outlineLvl'), {qn('w:val'): level}), _AFTER_OUTLINE)
            stats['outline_levels_added'] += 1
            changed = True
    sections = _remove_empty_sections(body)
    breaks = _collapse_page_breaks(body)
    stats['empty_sections_removed'] += sections
    stats['page_breaks_removed'] += breaks
    changed |= bool(sections or breaks)
    return changed


def clean_ooxml_bytes(data):
    """Clean legacy converted Word files, including isolated source page numbers."""
    return _rewrite_ooxml(data)


def ensure_ooxml_tables_and_headings(docx_bytes):
    """Repair pagination, table layout and navigation without stripping authored numbers."""
    return _rewrite_ooxml(docx_bytes, structure_only=True)[0]


def _rewrite_ooxml(data, *, structure_only=False):
    stats = dict(colors_fixed=0, sizes_fixed=0, autospace_removed=0, row_heights_relaxed=0, line_spacing_relaxed=0,
                 cells_valigned=0, page_numbers_removed=0, table_borders_added=0, outline_levels_added=0,
                 empty_sections_removed=0, page_breaks_removed=0)
    parser = etree.XMLParser(resolve_entities=False, no_network=True, remove_blank_text=False)
    output = BytesIO()
    with ZipFile(BytesIO(data), 'r') as src:
        def part(name):
            try:
                return etree.fromstring(src.read(name), parser)
            except (KeyError, etree.XMLSyntaxError):
                return None

        style_part = part('word/styles.xml')
        styles = _bordered_styles(style_part)
        heading_styles = {f'Heading{level}' for level in range(1, 10)}
        if style_part is not None:
            heading_styles.update(style.get(qn('w:styleId')) for style in style_part.findall(qn('w:style'))
                                  if style.find(qn('w:pPr') + '/' + qn('w:outlineLvl')) is not None)
        document = part('word/document.xml')
        sections = document.iter(qn('w:sectPr')) if document is not None else ()
        fallback_width = min(map(section_width_twips, sections), default=section_width_twips(None))
        changes = {}
        for info in src.infolist():
            if not (info.filename.startswith('word/') and info.filename.endswith('.xml')):
                continue
            try:
                root = etree.fromstring(src.read(info), parser)
            except etree.XMLSyntaxError:
                continue
            changed = _repair_ooxml_structure(root, stats, not structure_only, styles, heading_styles, fallback_width)
            if structure_only:
                if changed:
                    changes[info.filename] = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
                continue
            for color in root.iter(qn('w:color')):
                val = color.get(qn('w:val'))
                if val and val.startswith('#'):
                    color.set(qn('w:val'), val.lstrip('#'))
                    stats['colors_fixed'] += 1
                    changed = True
            for shd in root.iter(qn('w:shd')):
                for attr in _COLOR_ATTRS:
                    val = shd.get(attr)
                    if val and val.startswith('#'):
                        shd.set(attr, val.lstrip('#'))
                        stats['colors_fixed'] += 1
                        changed = True
            for tag in (qn('w:sz'), qn('w:szCs')):
                for size in root.iter(tag):
                    val = size.get(qn('w:val'))
                    if val and (not val.isdigit() or int(val) <= 0):
                        try:
                            fixed = str(max(2, int(round(float(val)))))
                        except ValueError:
                            continue
                        size.set(qn('w:val'), fixed)
                        stats['sizes_fixed'] += 1
                        changed = True
            for tag in _AUTOSPACE_TAGS:
                for node in list(root.iter(tag)):
                    parent = node.getparent()
                    if parent is not None:
                        parent.remove(node)
                        stats['autospace_removed'] += 1
                        changed = True
            for tc in root.iter(qn('w:tc')):
                tc_pr = tc.find(qn('w:tcPr'))
                if tc_pr is None:
                    tc_pr = etree.Element(qn('w:tcPr'))
                    tc.insert(0, tc_pr)
                    changed = True
                if tc_pr.find(qn('w:vAlign')) is None:
                    valign = etree.Element(qn('w:vAlign'))
                    valign.set(qn('w:val'), 'center')
                    insert_at = next((i for i, child in enumerate(tc_pr) if child.tag in _TCPR_AFTER_VALIGN), len(tc_pr))
                    tc_pr.insert(insert_at, valign)
                    stats['cells_valigned'] += 1
                    changed = True
            if changed:
                changes[info.filename] = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
        if not changes:
            return data, stats
        with ZipFile(output, 'w', compression=ZIP_DEFLATED) as dst:
            for info in src.infolist():
                dst.writestr(info, changes[info.filename] if info.filename in changes else src.read(info))
    return output.getvalue(), stats


def render_evidence(items, picture, *, chapter_titles=(), default_page_number=False):
    """Render one audited image per A4 page, with headings above the image."""
    doc = _new_bid_document()
    section = doc.sections[0]
    if default_page_number:
        _add_page_number(section)
    width = section.page_width - section.left_margin - section.right_margin
    height = section.page_height - section.top_margin - section.bottom_margin
    previous_group = ''
    for index, entry in enumerate(items):
        angle = entry.get('rotate', 0)
        if type(angle) is not int or angle not in (0, 90, 180, 270):
            raise ValueError('证照旋转角度须为 0、90、180 或 270')
        first = None
        title_height = 0
        group = ''
        titles = list(chapter_titles) if index == 0 else []
        for name, level_key, default_level in (('group', 'group_level', 2), ('heading', 'level', 3)):
            title = entry.get(name, '')
            level = entry.get(level_key, default_level)
            if not isinstance(title, str) or type(level) is not int or not 1 <= level <= 6:
                raise ValueError('证照标题须为文字，级别为 1..6')
            title = ' '.join(title.split())
            if name == 'group':
                group = title
                if group == previous_group:
                    continue
            if title:
                titles.append(dict(text=title, level=level))
        for heading in titles:
            title, level, style = heading.get('text'), heading.get('level', 2), heading.get('style', {})
            if not isinstance(title, str) or not title.strip() or type(level) is not int or not 1 <= level <= 6:
                raise ValueError('证照标题须为非空文字，级别为 1..6')
            validate_style(style)
            size = style.get('size_pt', DEFAULT_HEADING_SIZES[level - 1])
            # Fixed line spacing and conservative wraps keep even long group names within the height budget.
            line_chars = max(1, min(30, int(width / Pt(size)) - 1))
            lines = [title[start:start + line_chars] for start in range(0, len(title), line_chars)]
            paragraph = doc.add_paragraph()
            for line_index, line in enumerate(lines):
                if line_index:
                    paragraph.add_run().add_break()
                paragraph.add_run(line)
            fmt = {'space_before_pt': 0, 'space_after_pt': 0, **style, 'keep_with_next': True}
            apply_style(paragraph, heading_style(paragraph, level, fmt))
            paragraph.paragraph_format.line_spacing = Pt(size + 4)
            title_height += len(lines) * Pt(size + 4) + Pt(fmt['space_before_pt'] + fmt['space_after_pt'])
            if first is None:
                first = paragraph
        previous_group = group
        available = height - max(Mm(22), title_height + Mm(8))
        if available <= 0:
            raise ValueError('证照标题过长，单页无法同时容纳标题与图片')
        blob, image_width, image_height = picture(entry, index + 1)
        if angle:
            rotated = BytesIO()
            with Image.open(BytesIO(blob)) as image, image.rotate(-angle, expand=True) as upright:
                upright.save(rotated, format='PNG')
                image_width, image_height = upright.size
            blob = rotated.getvalue()
        scale = min(width / image_width, available / image_height)
        paragraph = doc.add_paragraph()
        apply_style(paragraph, dict(align='center', space_before_pt=0, space_after_pt=0, line_spacing=1,
                                    keep_with_next=False))
        paragraph.add_run().add_picture(BytesIO(blob), width=int(image_width * scale), height=int(image_height * scale))
        if index:
            (paragraph if first is None else first).paragraph_format.page_break_before = True
    buffer = BytesIO()
    doc.save(buffer)
    return buffer.getvalue()


def _atomic_write_bytes(target, data):
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f'.{target.name}.{uuid4().hex[:8]}.tmp')
    try:
        tmp.write_bytes(data)
        os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def _element_text(element):
    return ''.join(element.xpath('.//w:t/text()')).strip()


def _detect_docx_slice(elements, *, start_page=None, end_page=None, start_para=None, end_para=None):
    total = len(elements)
    if start_para is not None or end_para is not None:
        s = max(0, 0 if start_para is None else start_para)
        e = total if end_para is None else min(total, end_para)
        return s, e

    if start_page is not None or end_page is not None:
        page = 1
        ranges = []
        for el in elements:
            has_before = bool(el.xpath('./w:pPr/w:pageBreakBefore[not(@w:val="false" or @w:val="0" or @w:val="off")]'))
            if has_before and ranges:
                page += 1
            start_p = page
            breaks = len(el.xpath('.//w:lastRenderedPageBreak')) + len(el.xpath('.//w:br[@w:type="page"]'))
            has_sect = bool(el.xpath('./w:pPr/w:sectPr'))
            if breaks:
                page += breaks
            elif has_sect:
                page += 1
            ranges.append((start_p, page))
        if page > 1:
            p1 = 1 if start_page is None else start_page
            p2 = page if end_page is None else end_page
            matched = [idx for idx, (a, b) in enumerate(ranges) if b >= p1 and a <= p2]
            if matched:
                return matched[0], matched[-1] + 1

    # Fallback: locate the last "投标文件格式" chapter heading (skipping TOC entries).
    texts = [_element_text(el) for el in elements]
    headings = [i for i, text in enumerate(texts) if _FORMAT_HEADING_RE.search(text) and not re.search(r'\.{3,}\s*\d+$', text)]
    if not headings:
        headings = [i for i, text in enumerate(texts) if _FORMAT_FALLBACK_RE.search(text) and len(text) <= 40]
    if headings:
        s = headings[-1]
        e = total
        for i in range(s + 1, total):
            if _CHAPTER_HEADING_RE.match(texts[i]) and len(texts[i]) <= 50:
                e = i
                break
        return s, e
    return 0, total


def extract_format_docx(inputs, out_path, *, start_page=None, end_page=None, start_para=None, end_para=None):
    """Copy the uploaded format Word file or extract a slice from a Word tender."""
    uploaded = inputs / 'tender-format.docx'
    if uploaded.is_file():
        data = uploaded.read_bytes()
        _atomic_write_bytes(out_path, data)
        return dict(source='tender-format.docx', mode='copy', bytes=len(data))

    tender_docx = inputs / 'tender.docx'
    if tender_docx.is_file():
        doc = Document(str(tender_docx))
        body = doc.element.body
        elements = [el for el in list(body) if el.tag != qn('w:sectPr')]
        s, e = _detect_docx_slice(elements, start_page=start_page, end_page=end_page,
                                  start_para=start_para, end_para=end_para)
        if s >= e:
            raise ValueError('指定的招文 Word 范围为空，请检查段落或页码范围')
        for idx, el in enumerate(elements):
            if idx < s or idx >= e:
                body.remove(el)
        buf = BytesIO()
        doc.save(buf)
        _atomic_write_bytes(out_path, buf.getvalue())
        return dict(source='tender.docx', mode='docx-ooxml', start_index=s, end_index=e,
                    elements=e - s, total_elements=len(elements))

    if (inputs / 'tender.pdf').is_file():
        raise ValueError('纯 PDF 招文请用 tender-sheet --find "投标文件格式" 和 --pages 查看原页，再从零新建 master.docx。')
    raise ValueError('extract-format 需要招文格式 Word 或招文 Word 原件（tender-format.docx / tender.docx）')


_WORD_EXPORT_PDF = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$progIds = @('Word.Application', 'KWPS.Application', 'wps.Application')
$exported = $false
$used = ''
$errors = @()
foreach ($progId in $progIds) {
    $app = $null
    $doc = $null
    try {
        $app = New-Object -ComObject $progId
        if ($app.Documents.Count -ne 0) {
            $errors += "$progId already in use"
            $app = $null
            continue
        }
        $app.Visible = $false
        $app.DisplayAlerts = 0
        try { $app.AutomationSecurity = 3 } catch {}
        $doc = $app.Documents.Open($env:BID_PREVIEW_DOCX, $false, $true, $false)
        $doc.ExportAsFixedFormat($env:BID_PREVIEW_PDF, 17)
        $used = $progId
        $exported = $true
        break
    } catch {
        $errors += "${progId}: $($_.Exception.Message)"
    } finally {
        if ($null -ne $doc) { try { $doc.Close([ref]0) } catch {} }
        if ($null -ne $app) { try { if ($app.Documents.Count -eq 0) { $app.Quit([ref]0) } } catch {} }
    }
}
if (-not $exported) {
    [Console]::Error.WriteLine(($errors -join '; '))
    exit 1
}
Write-Output $used
"""


def _parse_pages_spec(spec, *, limit=16, strict=False):
    if not spec or not str(spec).strip():
        if strict:
            raise ValueError('请指定至少一个预览页码')
        return [1, 2, 3, 4]
    pages = []
    seen = set()
    for token in str(spec).split(','):
        part = token.strip()
        if not part:
            continue
        if '-' in part:
            bounds = part.split('-', 1)
            a, b = int(bounds[0].strip()), int(bounds[1].strip())
            if strict and b - a >= limit:
                raise ValueError(f'一次最多指定 {limit} 页')
            if a < 1 or b < a or b - a > 32:
                raise ValueError(f'无效的预览页码范围：{part}')
            seq = range(a, b + 1)
        else:
            num = int(part)
            if num < 1:
                raise ValueError(f'预览页码须从 1 起：{part}')
            seq = (num,)
        for p in seq:
            if p not in seen:
                seen.add(p)
                pages.append(p)
                if strict and len(pages) > limit:
                    raise ValueError(f'一次最多指定 {limit} 页')
                if not strict and len(pages) >= limit:
                    return pages
    if not pages:
        raise ValueError('请指定至少一个预览页码')
    return pages


def tender_sheet(inputs, renders_dir, *, find='投标文件格式', pages=None):
    pdf_path = inputs / 'tender.pdf'
    if not pdf_path.is_file():
        raise ValueError('tender-sheet 需要招文 PDF 原件（tender.pdf）')
    with redirect_stdout(sys.stderr):
        import fitz
        with fitz.open(str(pdf_path)) as pdf:
            if pages is not None:
                requested = _parse_pages_spec(pages, limit=6, strict=True)
                if any(page > len(pdf) for page in requested):
                    raise ValueError(f'招文 PDF 共 {len(pdf)} 页，请指定 1..{len(pdf)} 内的页码')
                return _pdf_sheet(pdf, requested, renders_dir, 'tender-sheet')
            query = ''.join(find.split())
            if not query:
                raise ValueError('--find 关键词不能为空')
            pattern = re.compile(r'\s*'.join(re.escape(char) for char in query), re.I)
            matches = []
            for page in pdf:
                text = page.get_text()
                match = pattern.search(text)
                if match:
                    prefix = text[max(0, match.start() - 48):match.start()]
                    suffix = text[match.end():match.end() + 64]
                    snippet = ' '.join((prefix + match[0] + suffix).split())
                    matches.append(dict(page=page.number + 1, snippet=snippet))
            return dict(total_pages=len(pdf), matches=matches)


def _find_soffice():
    for name in ('soffice.exe', 'soffice', 'libreoffice'):
        found = shutil.which(name)
        if found:
            candidate = Path(found)
            if os.name == 'nt' and candidate.suffix.lower() == '.com':
                exe = candidate.with_suffix('.exe')
                if exe.is_file():
                    return str(exe)
            return found
    for candidate in (
        r'C:\Program Files\LibreOffice\program\soffice.exe',
        r'C:\Program Files (x86)\LibreOffice\program\soffice.exe',
    ):
        if Path(candidate).is_file():
            return candidate
    return None


def _export_docx_to_pdf(docx_path, pdf_path):
    tmp_dir = pdf_path.parent
    src_copy = tmp_dir / 'preview-input.docx'
    shutil.copyfile(docx_path, src_copy)

    if os.name == 'nt':
        allow_com = False
        try:
            with ZipFile(src_copy) as pkg:
                allow_com = safe_to_open(pkg)
        except Exception:
            allow_com = False
        if allow_com:
            executable = Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
            if executable.is_file():
                proc = subprocess.run(
                    [str(executable), '-NoProfile', '-NonInteractive', '-Command', _WORD_EXPORT_PDF],
                    env={**os.environ, 'BID_PREVIEW_DOCX': str(src_copy), 'BID_PREVIEW_PDF': str(pdf_path)},
                    capture_output=True, text=True, encoding='utf-8', errors='replace',
                    creationflags=subprocess.CREATE_NO_WINDOW, timeout=180,
                )
                if proc.returncode == 0 and pdf_path.is_file() and pdf_path.stat().st_size > 0:
                    engine = (proc.stdout.strip().splitlines() or ['Word.Application'])[-1]
                    return engine

    soffice = _find_soffice()
    if soffice:
        profile = (tmp_dir / 'lo-profile').as_uri()
        flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
        proc = subprocess.run(
            [soffice, f'-env:UserInstallation={profile}', '--headless', '--convert-to', 'pdf',
             '--outdir', str(tmp_dir), str(src_copy)],
            capture_output=True, text=True, encoding='utf-8', errors='replace',
            creationflags=flags, timeout=180,
        )
        converted = tmp_dir / 'preview-input.pdf'
        if proc.returncode == 0 and converted.is_file() and converted.stat().st_size > 0:
            os.replace(converted, pdf_path)
            return 'libreoffice'

    raise RuntimeError('无法导出预览 PDF：未检测到可用的本机 Word/WPS COM 或 LibreOffice')


def preview_docx_pages(docx_path, renders_dir, pages_spec=None):
    """Export docx to temporary PDF and render requested pages into a 2x2 contact sheet PNG."""
    requested = _parse_pages_spec(pages_spec)
    renders_dir.mkdir(parents=True, exist_ok=True)
    with _sandbox_tempdir(renders_dir.parent, prefix='preview-') as tmp:
        pdf_path = tmp / 'preview.pdf'
        preview_path = tmp / 'preview.docx'
        original = docx_path.read_bytes()
        repaired = ensure_ooxml_tables_and_headings(original)
        if repaired is not original:
            preview_path.write_bytes(repaired)
            docx_path = preview_path
        engine = _export_docx_to_pdf(docx_path, pdf_path)
        with redirect_stdout(sys.stderr):
            import fitz
        with redirect_stdout(sys.stderr), fitz.open(str(pdf_path)) as pdf:
            total_pages = len(pdf)
            if total_pages < 1:
                raise RuntimeError('导出的预览 PDF 不含任何页面')
            valid_pages = [p for p in requested if 1 <= p <= total_pages]
            if not valid_pages:
                valid_pages = list(range(1, min(4, total_pages) + 1))
            return {**_pdf_sheet(pdf, valid_pages, renders_dir, 'preview'), 'engine': engine}


def _pdf_sheet(pdf, pages, renders_dir, prefix):
    import fitz
    from PIL import ImageDraw, ImageFont

    tiles = []
    for number in pages:
        page = pdf[number - 1]
        scale = min(2.0, 900 / max(page.rect.width, 1), 1350 / max(page.rect.height, 1))
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False, colorspace=fitz.csRGB)
        tiles.append(Image.frombytes('RGB', (pix.width, pix.height), pix.samples))

    cols = 2 if len(tiles) > 1 else 1
    rows = math.ceil(len(tiles) / cols)
    cell_w = max(180, *(img.width for img in tiles))
    cell_h = max(img.height for img in tiles)
    pad, header_h = 20, 34
    canvas = Image.new('RGB', (cols * cell_w + (cols + 1) * pad,
                               rows * (cell_h + header_h) + (rows + 1) * pad), (242, 245, 249))
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default(size=17)
    for index, (page_num, img) in enumerate(zip(pages, tiles, strict=True)):
        row, col = divmod(index, cols)
        x = pad + col * (cell_w + pad)
        y = pad + row * (cell_h + header_h + pad)
        draw.rectangle([x - 1, y - 1, x + cell_w, y + header_h + cell_h], outline=(190, 200, 214), width=1)
        draw.rectangle([x, y, x + cell_w - 1, y + header_h - 1], fill=(24, 50, 74))
        draw.text((x + 12, y + 8), f'Page {page_num} / {len(pdf)}', fill='white', font=font)
        canvas.paste(img, (x + (cell_w - img.width) // 2, y + header_h))
    name = f'{prefix}-{uuid4().hex[:12]}.png'
    renders_dir.mkdir(parents=True, exist_ok=True)
    with (renders_dir / name).open('xb') as out:
        canvas.save(out, format='PNG')
    return dict(path=f'renders/{name}', pages=pages, total_pages=len(pdf))
