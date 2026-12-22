"""Shared Word typography, page, heading, TOC and table primitives."""
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor


DEFAULT_HEADING_SIZES = (16, 14, 13, 12, 11, 10.5)


def insert_property(parent, element, following):
    tags = {qn(f'w:{name}') for name in following}
    index = next((i for i, child in enumerate(parent) if child.tag in tags), len(parent))
    parent.insert(index, element)


def property_node(parent, tag, *, following=(), **attrs):
    node = parent.find(qn(f'w:{tag}'))
    if node is None:
        node = OxmlElement(f'w:{tag}')
        insert_property(parent, node, following)
    for key, value in attrs.items():
        node.set(qn(f'w:{key}'), str(value))
    return node


def apply_font_spec(font, name, size_pt, *, color_rgb=(0, 0, 0), bold=None, italic=False):
    """Apply explicit font slots. None preserves an existing color or emphasis setting."""
    font.name = name
    font.size = Pt(size_pt)
    props = font._element.rPr
    for slot in ('ascii', 'hAnsi', 'eastAsia', 'cs'):
        props.rFonts.set(qn(f'w:{slot}'), name)
    for key in ('asciiTheme', 'hAnsiTheme', 'eastAsiaTheme', 'cstheme', 'csTheme'):
        props.rFonts.attrib.pop(qn(f'w:{key}'), None)
    property_node(props, 'szCs', val=round(size_pt * 2), following=(
        'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang',
        'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange'))
    if color_rgb is not None:
        font.color.rgb = RGBColor(*color_rgb)
        for key in ('themeTint', 'themeShade'):
            props.color.attrib.pop(qn(f'w:{key}'), None)
    if bold is not None:
        font.bold = font.cs_bold = bold
    if italic is not None:
        font.italic = font.cs_italic = italic


def create_standard_document(*, page_mm=(210, 297), margins_mm=(21, 21, 22, 22), body_font='宋体',
                             body_size_pt=12, line_spacing=1.5, heading_sizes=DEFAULT_HEADING_SIZES):
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = map(Mm, page_mm)
    section.top_margin, section.bottom_margin, section.left_margin, section.right_margin = map(Mm, margins_mm)
    normal = doc.styles['Normal']
    apply_font_spec(normal.font, body_font, body_size_pt)
    normal.paragraph_format.line_spacing = line_spacing
    normal.paragraph_format.space_after = Pt(0)
    for level, size in enumerate(heading_sizes, 1):
        heading = doc.styles[f'Heading {level}']
        apply_font_spec(heading.font, '黑体' if level <= 2 else body_font, size)
        heading.next_paragraph_style = normal
        heading.paragraph_format.keep_with_next = True
        heading.paragraph_format.space_before = Pt(12 if level == 1 else 6)
        heading.paragraph_format.space_after = Pt(0)
    return doc


def add_center_page_number(section):
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    number = OxmlElement('w:fldSimple')
    number.set(qn('w:instr'), 'PAGE')
    footer._p.append(number)
    return footer


def apply_heading_level(doc, paragraph, level, *, ensure_style=True):
    if type(level) is not int or not 1 <= level <= 6:
        raise ValueError('标题级别须为 1..6')
    name = f'Heading {level}'
    if ensure_style and name not in doc.styles:
        doc.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
    if name in doc.styles:
        paragraph.style = name
    paragraph.paragraph_format.keep_with_next = True
    props = paragraph._p.get_or_add_pPr()
    property_node(props, 'outlineLvl', val=level - 1, following=('divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'))


def toc_instruction(depth):
    if type(depth) is not int or not 1 <= depth <= 6:
        raise ValueError('目录 depth 为 1..6')
    return f' TOC \\o "1-{depth}" \\h \\u '


def add_toc_field(doc, depth=2, placeholder='请更新目录域以显示实际页码'):
    instruction = toc_instruction(depth)
    p = doc.add_paragraph()
    property_node(doc.settings.element, 'updateFields', val='true')
    for kind in ('begin', 'separate', 'end'):
        tag = OxmlElement('w:fldChar')
        tag.set(qn('w:fldCharType'), kind)
        p.add_run()._r.append(tag)
        if kind == 'begin':
            tag.set(qn('w:dirty'), 'true')
            field = OxmlElement('w:instrText')
            field.set(qn('xml:space'), 'preserve')
            field.text = instruction
            p.add_run()._r.append(field)
        elif kind == 'separate' and placeholder:
            p.add_run(placeholder)
    return p


def table_rows(table):
    return (row for row in table.iter(qn('w:tr')) if next(row.iterancestors(qn('w:tbl')), None) is table)


def table_properties(table):
    props = table.find(qn('w:tblPr'))
    if props is None:
        props = OxmlElement('w:tblPr')
        table.insert(0, props)
    return props


def ensure_table_grid_style(table, *, border_sz=4, color='auto', repeat_header=True, keep_rows=True, center_table=False):
    """Apply explicit table borders and row flags. None preserves the corresponding row flags."""
    table = getattr(table, '_tbl', table)
    props = table_properties(table)
    borders = props.find(qn('w:tblBorders'))
    standard = OxmlElement('w:tblBorders')
    for name in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        edge = OxmlElement(f'w:{name}')
        for key, value in (('val', 'nil' if border_sz is None else 'single'), ('sz', str(border_sz or 0)),
                           ('space', '0'), ('color', color)):
            edge.set(qn(f'w:{key}'), value)
        standard.append(edge)
    changed = borders is None or [(edge.tag, dict(edge.attrib)) for edge in borders] != [
        (edge.tag, dict(edge.attrib)) for edge in standard]
    if changed:
        if borders is None:
            insert_property(props, standard, ('shd', 'tblLayout', 'tblCellMar', 'tblLook', 'tblCaption',
                                              'tblDescription', 'tblPrChange'))
        else:
            props.replace(borders, standard)
    if center_table:
        jc = props.find(qn('w:jc'))
        if jc is None or jc.get(qn('w:val')) != 'center':
            property_node(props, 'jc', val='center', following=(
                'tblCellSpacing', 'tblInd', 'tblBorders', 'shd', 'tblLayout', 'tblCellMar', 'tblLook',
                'tblCaption', 'tblDescription', 'tblPrChange'))
            changed = True
    aligned = 0
    for index, row in enumerate(table_rows(table)):
        if repeat_header is not None or keep_rows is not None:
            tr_pr = row.find(qn('w:trPr'))
            if tr_pr is None:
                tr_pr = OxmlElement('w:trPr')
                row.insert(int(row.find(qn('w:tblPrEx')) is not None), tr_pr)
            trailing = ('tblCellSpacing', 'jc', 'hidden', 'ins', 'del', 'trPrChange')
            if keep_rows is not None:
                changed |= _row_flag(tr_pr, 'cantSplit', keep_rows, ('trHeight', 'tblHeader', *trailing))
            if repeat_header is not None:
                changed |= _row_flag(tr_pr, 'tblHeader', index == 0 and repeat_header, trailing)
        for cell in row.findall(qn('w:tc')):
            tc_pr = cell.find(qn('w:tcPr'))
            if tc_pr is None:
                tc_pr = OxmlElement('w:tcPr')
                cell.insert(0, tc_pr)
            align = tc_pr.find(qn('w:vAlign'))
            if align is None:
                align = OxmlElement('w:vAlign')
                insert_property(tc_pr, align, ('hideMark', 'headers', 'cellIns', 'cellDel', 'cellMerge', 'tcPrChange'))
            if align.get(qn('w:val')) != 'center':
                align.set(qn('w:val'), 'center')
                aligned += 1
    return changed or bool(aligned), aligned


def _row_flag(props, tag, enabled, following):
    node = props.find(qn(f'w:{tag}'))
    if node is not None and node.get(qn('w:val')) == str(int(enabled)):
        return False
    property_node(props, tag, val=int(enabled), following=following)
    return True


def relax_exact_layout(root):
    counts = []
    for tag, attr in (('spacing', 'lineRule'), ('trHeight', 'hRule')):
        matches = [node for node in root.iter(qn(f'w:{tag}')) if node.get(qn(f'w:{attr}')) == 'exact']
        for node in matches:
            node.set(qn(f'w:{attr}'), 'atLeast')
        counts.append(len(matches))
    return counts


def word_int(element, name, default=0):
    if element is None:
        return default
    try:
        return int(element.get(qn(f'w:{name}'), default))
    except ValueError:
        return default


def section_width_twips(section):
    size = section.find(qn('w:pgSz')) if section is not None else None
    margins = section.find(qn('w:pgMar')) if section is not None else None
    return max(1, word_int(size, 'w', 11906) - sum(word_int(margins, side, default)
                  for side, default in (('left', 1440), ('right', 1440), ('gutter', 0))))


def _set_width(element, width):
    values = {qn('w:w'): str(width), qn('w:type'): 'dxa'}
    if all(element.get(key) == value for key, value in values.items()):
        return False
    element.attrib.update(values)
    return True


def fit_table_width(table, available, *, fixed=False):
    """Clamp the preferred width and keep the grid and cell widths in agreement (twips)."""
    table = getattr(table, '_tbl', table)
    props = table_properties(table)
    indent = props.find(qn('w:tblInd'))
    changed = indent is not None and _set_width(indent, 0)
    grid = table.find(qn('w:tblGrid'))
    columns = [] if grid is None else grid.findall(qn('w:gridCol'))
    widths = [max(1, word_int(col, 'w')) for col in columns]
    total = sum(widths)
    preferred = props.find(qn('w:tblW'))
    if preferred is None:
        preferred = OxmlElement('w:tblW')
        insert_property(props, preferred, ('jc', 'tblCellSpacing', 'tblInd', 'tblBorders', 'shd', 'tblLayout',
                                          'tblCellMar', 'tblLook', 'tblCaption', 'tblDescription', 'tblPrChange'))
    kind = preferred.get(qn('w:type'))
    requested = word_int(preferred, 'w')
    if kind == 'pct':
        requested = available * requested // 5000
    elif kind != 'dxa':
        requested = 0
    width = min(available, max(0, requested) or total or available)
    changed |= _set_width(preferred, width)
    resized = total > width
    if resized:
        # Round using cumulative edges so the final column ends exactly at the requested width.
        previous = edge = 0
        for index, col in enumerate(columns):
            edge += widths[index]
            end = max(0, width - len(columns)) * edge // total + index + 1
            widths[index] = max(1, end - previous)
            col.set(qn('w:w'), str(widths[index]))
            previous = end
        changed = True
    for row in table_rows(table):
        tr_pr = row.find(qn('w:trPr'))
        col = max(0, word_int(tr_pr.find(qn('w:gridBefore')) if tr_pr is not None else None, 'val'))
        for cell in row.findall(qn('w:tc')):
            tc_pr = cell.find(qn('w:tcPr'))
            if tc_pr is None:
                col += 1
                continue
            span = max(1, word_int(tc_pr.find(qn('w:gridSpan')), 'val', 1))
            cell_w = tc_pr.find(qn('w:tcW'))
            limit = sum(widths[col:col + span]) or width
            preferred_cell = word_int(cell_w, 'w')
            if cell_w is not None and cell_w.get(qn('w:type')) == 'pct':
                preferred_cell = width * preferred_cell // 5000
            if cell_w is not None and (resized or preferred_cell > limit):
                changed |= _set_width(cell_w, limit)
                fixed = True
            col += span
    if fixed or resized or requested > available or len(columns) >= 9:
        layout = props.find(qn('w:tblLayout'))
        if layout is None:
            layout = OxmlElement('w:tblLayout')
            insert_property(props, layout, ('tblCellMar', 'tblLook', 'tblCaption', 'tblDescription', 'tblPrChange'))
        if layout.get(qn('w:type')) != 'fixed':
            layout.set(qn('w:type'), 'fixed')
            changed = True
    return changed



