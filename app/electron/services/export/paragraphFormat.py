"""Apply ordered rules to body paragraphs without replacing text or runs."""
import argparse
import json
from math import isfinite
from pathlib import Path
import re

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
from docx.text.run import Run


ALIGN = {name: getattr(WD_ALIGN_PARAGRAPH, name.upper())
         for name in ('left', 'center', 'right', 'justify')}
SELECTORS = {'indices', 'range', 'contains', 'regex', 'style_name'}
RUN_FIELDS = {'font', 'size_pt', 'bold', 'italic', 'color_hex'}
FLAGS = {'bold', 'italic', 'page_break_before', 'keep_with_next'}
LENGTHS = {'size_pt', 'line_spacing', 'first_line_indent_chars', 'space_before_pt', 'space_after_pt'}
FIELDS = RUN_FIELDS | FLAGS | LENGTHS | {'outline_level', 'align'}


def load_rules(value, resolve=Path):
    if value.lstrip().startswith(('[', '{')):
        return json.loads(value)
    return json.loads(resolve(value).read_text(encoding='utf-8-sig'))


def validate_style(style):
    if not isinstance(style, dict) or style.keys() - FIELDS:
        raise ValueError('style 必须为仅包含支持的格式字段的对象')
    for key, value in style.items():
        if key in FLAGS and type(value) is not bool:
            raise ValueError(f'{key} 必须为布尔值')
        if key in LENGTHS and (type(value) not in (int, float) or not isfinite(value)
                               or (value <= 0 if key in ('size_pt', 'line_spacing') else value < 0)):
            raise ValueError(f'{key} 数值无效')
    level = style.get('outline_level')
    if level is not None and (type(level) is not int or not 0 <= level <= 5):
        raise ValueError('outline_level 须为 0..5 或 null')
    if 'font' in style and (not isinstance(style['font'], str) or not style['font'].strip()):
        raise ValueError('font 须为非空字体名')
    if 'align' in style and style['align'] not in ALIGN:
        raise ValueError('align 须为 left、center、right 或 justify')
    if 'color_hex' in style and not re.fullmatch('[0-9a-fA-F]{6}', str(style['color_hex'])):
        raise ValueError('color_hex 须为六位十六进制颜色')


def apply_style(paragraph, style):
    """Apply an already validated style, also used for inserted headings."""
    if 'outline_level' in style:
        props = paragraph._p.get_or_add_pPr()
        for old in props.findall(qn('w:outlineLvl')):
            props.remove(old)
        if style['outline_level'] is not None:
            node = OxmlElement('w:outlineLvl')
            node.set(qn('w:val'), str(style['outline_level']))
            props.insert_element_before(node, 'w:divId', 'w:cnfStyle', 'w:rPr', 'w:sectPr', 'w:pPrChange')
    fmt = paragraph.paragraph_format
    if 'align' in style:
        fmt.alignment = ALIGN[style['align']]
    for key in ('page_break_before', 'keep_with_next', 'line_spacing'):
        if key in style:
            setattr(fmt, key, style[key])
    for key in ('space_before', 'space_after'):
        if key + '_pt' in style:
            setattr(fmt, key, Pt(style[key + '_pt']))
    if 'first_line_indent_chars' in style:
        fmt.first_line_indent = Pt(style['first_line_indent_chars'] * style.get('size_pt', 12))
        indent = paragraph._p.pPr.ind
        for attr in ('w:firstLineChars', 'w:hangingChars'):
            indent.attrib.pop(qn(attr), None)
    if not RUN_FIELDS.intersection(style):
        return
    for element in paragraph._p.xpath('./w:r | ./w:hyperlink/w:r'):
        font = Run(element, paragraph).font
        if 'font' in style:
            font.name = style['font']
            fonts = element.rPr.rFonts
            fonts.set(qn('w:eastAsia'), style['font'])
            for attr in ('w:asciiTheme', 'w:hAnsiTheme', 'w:eastAsiaTheme'):
                fonts.attrib.pop(qn(attr), None)
        if 'size_pt' in style:
            font.size = Pt(style['size_pt'])
        for key in ('bold', 'italic'):
            if key in style:
                setattr(font, key, style[key])
        if 'color_hex' in style:
            font.color.rgb = RGBColor.from_string(style['color_hex'])


def selected_indices(paragraphs, selector):
    if not isinstance(selector, dict) or not selector or selector.keys() - SELECTORS:
        raise ValueError('selector 至少需要一项有效条件，不能含未知字段')
    for key in ('indices', 'range'):
        values = selector.get(key, [])
        if not isinstance(values, list) or any(type(i) is not int or i < 0 for i in values):
            raise ValueError(f'{key} 须为非负整数数组')
    bounds = selector.get('range', [0, len(paragraphs)])
    if len(bounds) != 2 or bounds[0] > bounds[1]:
        raise ValueError('range 须为 [start, end] 且 start <= end')
    for key in ('contains', 'regex', 'style_name'):
        if key in selector and (not isinstance(selector[key], str) or not selector[key]):
            raise ValueError(f'{key} 须为非空字符串')
    try:
        pattern = re.compile(selector['regex']) if 'regex' in selector else None
    except re.error as error:
        raise ValueError(f'regex 无效：{error}') from error
    indices = set(selector['indices']) if 'indices' in selector else range(bounds[0], min(bounds[1] + 1, len(paragraphs)))
    for i in indices:
        if not bounds[0] <= i <= bounds[1] or i >= len(paragraphs):
            continue
        p = paragraphs[i]
        if 'style_name' in selector and p.style.name != selector['style_name']:
            continue
        if 'contains' in selector and selector['contains'] not in p.text:
            continue
        if pattern and not pattern.search(p.text):
            continue
        yield i


def apply_paragraph_rules(doc, rules):
    if not isinstance(rules, list):
        raise ValueError('规则须为 [{selector, style}, ...] 数组')
    paragraphs = doc.paragraphs
    matched = set()
    for rule in rules:
        if not isinstance(rule, dict) or set(rule) != {'selector', 'style'}:
            raise ValueError('每条规则须包含 selector 和 style')
        validate_style(rule['style'])
        for i in selected_indices(paragraphs, rule['selector']):
            apply_style(paragraphs[i], rule['style'])
            matched.add(i)
    return {'ok': True, 'matched': len(matched)}


def format_file(path, rules):
    if path.suffix.lower() != '.docx' or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError('须指定普通 .docx 文件')
    doc = Document(path)
    result = apply_paragraph_rules(doc, rules)
    if result['matched']:
        doc.save(path)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--file', required=True, type=Path)
    parser.add_argument('--rules', required=True)
    args = parser.parse_args()
    print(json.dumps(format_file(args.file, load_rules(args.rules))))
