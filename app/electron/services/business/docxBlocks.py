"""Positioned edits against the original body; never resolve indexes after insertion."""
from copy import deepcopy
from io import BytesIO
from pathlib import Path
import sys

from docx.enum.text import WD_BREAK
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor, Twips
from docx.table import Table
from docx.text.paragraph import Paragraph

sys.path.append(str(Path(__file__).resolve().parent.parent / 'export'))
from paragraphFormat import apply_style, validate_style
from wordCore import (
    add_toc_field, ensure_table_grid_style, fit_table_width, insert_property, relax_exact_layout,
    section_width_twips, table_properties, table_rows, word_int,
)


def structure(doc):
    items = []
    pi = ti = 0
    for node in doc.iter_inner_content():
        if isinstance(node, Paragraph):
            items.append(dict(paragraph=pi, text=node.text, style=node.style.name,
                              pictures=len(node._p.xpath('.//w:drawing'))))
            pi += 1
        else:
            items.append(dict(table=ti, rows=[[c.text for c in row.cells] for row in node.rows]))
            ti += 1
    return items


def at(items, index, kind):
    if type(index) is not int or not 0 <= index < len(items):
        raise ValueError(f'{kind}索引越界：{index}，共 {len(items)} 项，索引从 0 起')
    return items[index]


def styled(p, style):
    validate_style(style)
    apply_style(p, style)
    return p


def heading_style(paragraph, level, overrides):
    name = f'Heading {level}'
    if name in paragraph.part.document.styles:
        paragraph.style = name
        if paragraph.style.font.color.rgb == RGBColor(0, 0, 0):
            return overrides
        return {'color_hex': '000000', **overrides}
    return {'color_hex': '000000', 'keep_with_next': True, **overrides, 'outline_level': level - 1}


def replace_text(p, value):
    if p._p.xpath('.//w:drawing|.//w:pict|.//w:fldChar|.//w:hyperlink|.//w:fldSimple'):
        raise ValueError('不直接覆盖含图片、域或链接的段落，请改用前后插入')
    if not isinstance(value, str):
        raise ValueError('text 须为字符串')
    runs = p.runs
    if not runs:
        p.add_run(value)
    else:
        runs[0].text = value
        for run in runs[1:]:
            run.clear()


def fill_cells(table, changes):
    touched = set()
    for change in changes:
        row = at(table.rows, change['row'], '行')
        cell = at(row.cells, change['col'], '列')
        p = at(cell.paragraphs, change.get('paragraph', 0), '单元格段落')
        if p._p in touched:
            raise ValueError('重复写入同一单元格段落，请检查合并单元格')
        touched.add(p._p)
        if 'text' in change:
            replace_text(p, change['text'])
        styled(p, change.get('style', {}))


def toc(doc, depth):
    return add_toc_field(doc, depth)


def bind_values(spec, fields, record=None):
    """Resolve explicit field references on reassembly, leaving literal tender text alone."""
    def value(text):
        if not isinstance(text, dict):
            return text
        if set(text) == {'field'}:
            key, values = text['field'], fields
        elif set(text) == {'record_field'} and record is not None:
            key, values = text['record_field'], record
        else:
            raise ValueError('text 引用须指定 field 或当前记录的 record_field')
        if values.get(key) is None or not str(values[key]).strip():
            raise ValueError(f'没有可用的字段值：{key}')
        return str(values[key])

    result = dict(spec)
    if 'text' in spec:
        result['text'] = value(spec['text'])
    if 'cells' in spec:
        result['cells'] = [bind_values(cell, fields, record) for cell in spec['cells']]
    if 'rows' in spec:
        result['rows'] = [[value(text) for text in row] for row in spec['rows']]
    return result


def expand_blocks(blocks, data):
    for block in blocks:
        if block['type'] != 'records':
            yield bind_values(block, data['fields'])
            continue
        key, items = block['table'], block['items']
        records = data.get('records', {}).get(key)
        if not records or not isinstance(items, dict) or not items:
            raise ValueError(f'records 缺少已选台账或按编号分组的内容：{key}')
        pending = set(items)
        for row in records:
            rid = row['id']
            if rid not in items:
                continue
            if rid not in pending or not isinstance(items[rid], list) or not items[rid]:
                raise ValueError(f'记录重复或缺少内容：{rid}')
            pending.remove(rid)
            for entry in items[rid]:
                yield bind_values(entry, data['fields'], row['fields'])
        if pending:
            raise ValueError(f'未选入台账：{sorted(pending)}')


class BlockEditor:
    def __init__(self, doc, edits, picture, data):
        self.doc = doc
        self.data = data
        self.picture = picture
        self.tables = doc.tables
        self.prototypes = {}
        self.actions = []
        self.controlled = set()
        paragraphs = doc.paragraphs
        for edit in edits:
            if ('paragraph' in edit) == ('table' in edit):
                raise ValueError('edit 须用 paragraph 或 table 定位一个原始对象')
            if 'paragraph' in edit:
                target = at(paragraphs, edit['paragraph'], '段落')
                if 'expect' in edit and edit['expect'] != target.text:
                    raise ValueError(f"段落 {edit['paragraph']} 与 expect 不符，请重新 inspect")
            else:
                target = at(self.tables, edit['table'], '表格')
            self.queue(target, edit)

    def queue(self, target, edit):
        mode = edit.get('mode', 'after')
        if mode not in ('set', 'before', 'after', 'replace'):
            raise ValueError('mode 须为 set、before、after 或 replace')
        if mode != 'set' and (not isinstance(edit.get('blocks'), list) or not edit['blocks']):
            raise ValueError('插入或替换须提供非空 blocks')
        if mode == 'set' and 'blocks' in edit:
            raise ValueError('set 只修改目标，插入 blocks 请使用 before、after 或 replace')
        edit = bind_values(edit, self.data['fields'])
        if mode == 'set' and isinstance(target, Table) and not edit.get('cells'):
            raise ValueError('set 表格须提供非空 cells')
        if 'blocks' in edit:
            edit['blocks'] = list(expand_blocks(edit['blocks'], self.data))
        if mode == 'replace' or (mode == 'set' and ('text' in edit or 'cells' in edit)):
            if target._element in self.controlled:
                raise ValueError('同一位置只能接管一次')
            self.controlled.add(target._element)
        for block in edit.get('blocks', []):
            if block.get('type') == 'table' and 'template' in block:
                index = block['template']
                if index not in self.prototypes:
                    self.prototypes[index] = deepcopy(at(self.tables, index, '原型表')._tbl)
        self.actions.append((target, mode, edit))

    def block(self, spec):
        kind = spec['type']
        if kind == 'table':
            if 'template' in spec:
                if 'rows' in spec:
                    raise ValueError('原型表用 cells 填写，新表用 rows')
                clone = deepcopy(self.prototypes[spec['template']])
                for mark in clone.xpath('.//w:bookmarkStart|.//w:bookmarkEnd'):
                    mark.getparent().remove(mark)
                table = Table(clone, self.doc._body)
            else:
                rows = spec['rows']
                if not rows or not all(isinstance(row, list) and row and len(row) == len(rows[0]) for row in rows):
                    raise ValueError('rows 须为非空等宽二维数组')
                table = self.doc.add_table(rows=len(rows), cols=len(rows[0]))
                if 'Table Grid' in self.doc.styles:
                    table.style = 'Table Grid'
                for row, values in zip(table.rows, rows):
                    for cell, text in zip(row.cells, values):
                        cell.text = str(text)
                width = section_width_twips(self.doc.sections[-1]._sectPr)
                count = len(table.columns)
                edges = [width * i // count for i in range(count + 1)]
                widths = [Twips(end - start) for start, end in zip(edges, edges[1:])]
                for column, column_width in zip(table.columns, widths):
                    column.width = column_width
                for row in table.rows:
                    for cell, column_width in zip(row.cells, widths):
                        cell.width = column_width
                fit_table_width(table._tbl, width, fixed=True)
                ensure_table_grid_style(table._tbl, repeat_header=True, keep_rows=True, center_table=True)
            fill_cells(table, spec.get('cells', []))
            if 'template' not in spec:
                size = Pt(9 if len(table.columns) >= 8 else 10.5)
                for row in table.rows:
                    for cell in row.cells:
                        for paragraph in cell.paragraphs:
                            for run in paragraph.runs:
                                if run.font.size is None:
                                    run.font.size = size
                relax_exact_layout(table._tbl)
            return table._tbl
        if kind == 'toc':
            return toc(self.doc, spec.get('depth', 2))._p
        p = self.doc.add_paragraph()
        style = spec.get('style', {})
        if kind in ('heading', 'paragraph'):
            if not isinstance(spec['text'], str):
                raise ValueError('段落 text 必须是字符串')
            p.add_run(spec['text'])
            if kind == 'heading':
                level = spec.get('level', 2)
                if type(level) is not int or not 1 <= level <= 6 or not spec['text'].strip():
                    raise ValueError('标题须有文字，level 为 1..6')
                style = heading_style(p, level, style)
        elif kind == 'page_break':
            p.add_run().add_break(WD_BREAK.PAGE)
        elif kind == 'image':
            blob, width, height = self.picture(spec)
            angle = spec.get('rotate', 0)
            if angle not in (0, 90, 180, 270):
                raise ValueError('图片顺时针旋转角度须为 0、90、180 或 270')
            if angle:
                from PIL import Image
                with Image.open(BytesIO(blob)) as src:
                    rotated = src.rotate(-angle, expand=True)
                    output = BytesIO()
                    rotated.save(output, format='PNG')
                    blob, (width, height) = output.getvalue(), rotated.size
            section = self.doc.sections[-1]
            scale = min(((section.page_width - section.left_margin - section.right_margin) / 36000 - 2) / width,
                        ((section.page_height - section.top_margin - section.bottom_margin) / 36000 - 38) / height)
            for key, length in (('max_width_mm', width), ('max_height_mm', height)):
                if key in spec:
                    if type(spec[key]) not in (int, float) or not spec[key] > 0:
                        raise ValueError(f'{key} 须为正数')
                    scale = min(scale, spec[key] / length)
            p.add_run().add_picture(BytesIO(blob), width=Mm(width*scale), height=Mm(height*scale))
            style = {'align': 'center', 'line_spacing': 1.0, 'space_before_pt': 0, 'space_after_pt': 0,
                     'keep_with_next': False, **style}
        else:
            raise ValueError(f'未知内容块类型：{kind}')
        return styled(p, style)._p

    def apply(self):
        tails = {}
        remove = []
        for target, mode, edit in self.actions:
            node = target._element
            if mode == 'set':
                if isinstance(target, Table):
                    fill_cells(target, edit['cells'])
                else:
                    if 'text' in edit:
                        replace_text(target, edit['text'])
                    styled(target, edit.get('style', {}))
                continue
            for spec in edit['blocks']:
                block = self.block(spec)
                if mode == 'after':
                    tails.get(node, node).addnext(block)
                    tails[node] = block
                else:
                    node.addprevious(block)
            if mode == 'replace':
                if node.xpath('.//w:sectPr'):
                    raise ValueError('替换位置含分节符，请改用前后插入')
                remove.append(node)
        for node in remove:
            node.getparent().remove(node)
