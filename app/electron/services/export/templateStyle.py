"""Apply only running furniture to a completed business volume, via python-docx."""
import base64
import json
import re
import sys
from io import BytesIO

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt
from lxml import etree

ALIGN = {'left': WD_ALIGN_PARAGRAPH.LEFT, 'center': WD_ALIGN_PARAGRAPH.CENTER,
         'right': WD_ALIGN_PARAGRAPH.RIGHT}
VARIANTS = ('', 'first_page_', 'even_page_')


def field(paragraph, name):
    # python-docx has no high-level PAGE/NUMPAGES field API.
    element = OxmlElement('w:fldSimple')
    element.set(qn('w:instr'), name)
    element.set(qn('w:dirty'), 'true')
    paragraph._p.append(element)


def watermark(paragraph, text):
    # Word stores text watermarks as a floating VML text path in the header.
    vml = '{urn:schemas-microsoft-com:vml}'
    pict = OxmlElement('w:pict')
    office = 'urn:schemas-microsoft-com:office:office'
    shape_type = etree.SubElement(pict, vml + 'shapetype', id='_x0000_t136',
                                  nsmap={'v': vml[1:-1], 'o': office}, coordsize='21600,21600',
                                  path='m0,0l21600,0m0,21600l21600,21600e')
    shape_type.set('{' + office + '}spt', '136')
    etree.SubElement(shape_type, vml + 'path', textpathok='t')
    etree.SubElement(shape_type, vml + 'textpath', on='t', fitshape='t')
    shape = etree.SubElement(pict, vml + 'shape', id='PowerPlusWaterMarkObject1',
                             type='#_x0000_t136', fillcolor='#d9d9d9', stroked='f',
                             style='position:absolute;width:350pt;height:72pt;rotation:315;'
                                   'z-index:-251654144;mso-position-horizontal:center;'
                                   'mso-position-horizontal-relative:page;mso-position-vertical:center;'
                                   'mso-position-vertical-relative:page')
    etree.SubElement(shape, vml + 'fill', opacity='0.42')
    etree.SubElement(shape, vml + 'path', textpathok='t')
    etree.SubElement(shape, vml + 'textpath', on='t', fitshape='t', string=text, style='font-family:宋体;font-size:1pt')
    paragraph.add_run()._r.append(pict)


def anonymize(document):
    # Drop even dormant first/even-page parts and their private images.
    for section in reversed(list(document.sections)):
        for prefix in VARIANTS:
            for side in ('header', 'footer'):
                getattr(section, prefix + side).is_linked_to_previous = True
    package = document.part.package
    for rid, rel in list(package.rels.items()):
        if rel.reltype.endswith(('/core-properties', '/extended-properties', '/custom-properties', '/thumbnail')):
            del package.rels[rid]
    for part in list(package.parts):
        for rid, rel in list(part.rels.items()):
            kind = rel.reltype.rsplit('/', 1)[-1]
            if kind in ('header', 'footer', 'comments', 'commentsExtended', 'commentsIds', 'commentsExtensible',
                        'people', 'customXml', 'attachedTemplate'):
                del part.rels[rid]
            elif rel.is_external or kind in ('oleObject', 'package', 'vbaProject'):
                raise ValueError('暗标包含外部链接或嵌入对象，请先核验并移除。')
    for part in package.parts:
        root = getattr(part, 'element', None)
        if root is None:
            continue
        for node in list(root.iter()):
            if not isinstance(node.tag, str):
                continue
            name = etree.QName(node).localname
            if name in ('commentRangeStart', 'commentRangeEnd', 'commentReference', 'attachedTemplate', 'docVars'):
                node.getparent().remove(node)
            elif (name in ('ins', 'del', 'moveFrom', 'moveTo') or qn('w:author') in node.attrib
                  or (name in ('vanish', 'webHidden', 'specVanish')
                      and node.get(qn('w:val')) not in ('0', 'false', 'off'))):
                raise ValueError('暗标含修订或隐藏内容，请先核验并清除。')
            elif name in ('docPr', 'cNvPr'):
                node.set('name', 'Image')
                for attr in ('descr', 'title'):
                    node.attrib.pop(attr, None)


def has_page_number(story):
    instructions = story._element.xpath('.//w:fldSimple/@w:instr | .//w:instrText/text()')
    return any(re.match(r'\s*PAGE\b', code, re.I) for code in instructions)


def apply(buffer, style):
    document = Document(BytesIO(buffer))
    if style['blind']:
        anonymize(document)
    processed = set()
    for section in document.sections:
        for prefix in VARIANTS:
            if prefix == 'first_page_' and not section.different_first_page_header_footer:
                continue
            if prefix == 'even_page_' and not document.settings.odd_and_even_pages_header_footer:
                continue
            for side in ('header', 'footer'):
                text = '' if style['blind'] else style[side]
                mark = side == 'header' and not style['blind'] and style['watermark']
                pages = side == 'footer' and style['pageNumber'] != 'none'
                if not (text or mark or pages):
                    continue
                story = getattr(section, prefix + side)
                if story.part in processed:
                    continue
                processed.add(story.part)
                if pages and has_page_number(story):
                    # Preserve an existing page field and its original position in the form.
                    pages = False
                    if not text:
                        continue
                # Retain the original letterhead and any tables. Reuse only an empty paragraph.
                paragraph = story.paragraphs[-1] if story.paragraphs else story.add_paragraph()
                if any(child.tag != qn('w:pPr') for child in paragraph._p):
                    paragraph = story.add_paragraph()
                paragraph.alignment = ALIGN[style['pageAlign']] if pages else WD_ALIGN_PARAGRAPH.CENTER
                if text:
                    paragraph.add_run(text).font.size = Pt(10)
                if mark:
                    watermark(paragraph, mark)
                if pages:
                    if text:
                        paragraph.add_run('　')
                    field(paragraph, 'PAGE')
                    if style['pageNumber'] == 'pageTotal':
                        paragraph.add_run(' / ')
                        field(paragraph, 'NUMPAGES')
    output = BytesIO()
    document.save(output)
    return output.getvalue()


if __name__ == '__main__':
    request = json.loads(sys.stdin.buffer.read().decode('utf-8'))
    result = apply(base64.b64decode(request['buffer'], validate=True), request['style'])
    sys.stdout.write(json.dumps({'buffer': base64.b64encode(result).decode('ascii')}))
