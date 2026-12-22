"""Business templates: discover and fill existing python-docx objects, never rebuild a document."""
import base64
from copy import deepcopy
from io import BytesIO
from pathlib import Path
import re
import sys

from docx import Document
from docx.shared import Mm
from docx.table import Table, _Cell, _Row
from docx.text.paragraph import Paragraph
from PIL import Image

# In the sandbox the shared modules live beside this file.
sys.path.append(str(Path(__file__).resolve().parent.parent / 'export'))
from paragraphFormat import apply_paragraph_rules, apply_style


def compact(text):
    return re.sub(r'\s+', '', text)


def cells(row):
    # Physical cells, not the repeated references returned for merged grid spans.
    return [_Cell(tc, row.table) for tc in row._tr.tc_lst]


def labels(row):
    return [compact(c.text) for c in cells(row)]


def replace_span(p, start, end, value):
    """Edit only affected runs; offsets are applied from the end of a paragraph."""
    offset = 0
    for run in p.runs:
        text = run.text
        right = offset + len(text)
        if start == end and offset < start <= right:
            run.text = text[:start-offset] + value + text[start-offset:]
            return
        if text and start < right and end > offset:
            run.text = text[:max(0, start-offset)] + value + text[max(0, end-offset):]
            value = ''
        offset = right
    if value:
        p.add_run(value)


def write_cell(cell, value):
    if not value:
        return False
    p = next((p for p in cell.paragraphs if p.text.strip()), cell.paragraphs[0])
    replace_span(p, 0, len(p.text), value)
    return True


ALIASES = {
    '姓名': ('人员姓名',), '证书编号': ('注册号',),
    '投标人名称': ('公司名称', '投标人', '单位名称', '企业名称'), '招标人名称': ('招标人',),
    '法定代表人': ('法定代表人姓名', '法人姓名'), '委托代理人': ('委托代理人姓名', '代理人姓名'),
    '法定代表人或其委托代理人': ('签字人', '法定代表人或授权代表'), '投标日期': ('日期',),
    '地址': ('注册地址', '通讯地址'), '邮编': ('邮政编码',), '电话': ('联系电话',),
    '银行帐号': ('银行账号', '账号'), '开户名称': ('账户名称',), '投标保证金': ('投标保证金金额',),
    '年度': ('年份', '财务年度', '会计年度'), '总资产': ('资产总额',), '注册资金': ('注册资本',),
    '营业执照号': ('统一社会信用代码',), '工程名称': ('项目名称', '合同名称'), '建设单位（业主）': ('建设单位', '业主'),
    '完成日期（年/月/日）': ('完成日期', '竣工日期'), '拟任职务': ('岗位', '职务', '拟在本合同任职'),
    '名称及编号': ('名称', '设备名称'), '设备名称': ('名称',), '含税金额': ('含税价', '投标报价', '报价'),
    '增值税税额': ('税额',), '税率': ('增值税率',), '投标文件与招标文件规定的偏差描述': ('偏差描述', '偏差'),
}


def get(row, key, *extra):
    for name in (key, *ALIASES.get(key, ()), *extra):
        value = row.get(name)
        if value is not None and str(value).strip():
            return str(value).strip()
    return ''


FIELD = re.compile(r'(投标人名称(?:（盖公章）)?|投标人|法定代表人或其委托代理人|法定代表人或授权代表|法定代表人|委托代理人|身份证号码|'
                   r'姓名|性别|年龄|职务|单位性质|地址|经营期限|委托期限|邮编|电话|手机|传真|电子邮箱|网址|联系人|项目名称|招标编号|招标人名称)[：:]([ \t＿_　]*)')
PLACEHOLDER = re.compile(r'[\t _＿　]*[（(](项目名称|招标人名称|招标人|投标人名称|招标代理机构名称|姓名|其他补充说明)[）)]|'
                         r'\{\{([^{}]+)\}\}|\$\{([^{}]+)\}')


def spans(text):
    for match in PLACEHOLDER.finditer(text):
        key = next(v.strip() for v in match.groups() if v)
        if key == '姓名':
            key = '委托代理人' if text[:match.start()].endswith('委托') else '法定代表人'
        yield match.span(), '招标人名称' if key == '招标人' else key
    for m in FIELD.finditer(text):
        key = m[1]
        tail = text[m.end():]
        if PLACEHOLDER.match(tail) or (tail and not FIELD.match(tail) and not re.match(r'（(?:签字|盖)|成立时间：|[。；，]|系\s*（', tail)):
            continue
        if key.startswith('投标人'):
            key = '投标人名称'
        elif key == '法定代表人或授权代表':
            key = '法定代表人或其委托代理人'
        elif key == '姓名':
            key = '法定代表人'
        elif key in ('性别', '年龄', '职务'):
            key = '法定代表人' + key
        elif key == '身份证号码':
            key = ('委托代理人' if '委托代理人' in text[:m.start()] else '法定代表人') + key
        yield m.span(2), key
    for m in re.finditer(r'[\t _＿　]*年[\t _＿　]*月[\t _＿　]*日', text):
        yield m.span(), '成立时间' if text[:m.start()].endswith('成立时间：') else '投标日期'
    for m in re.finditer(r'投标有效期([ \t_　]+)天', text):
        yield m.span(1), '投标有效期'
    for m in re.finditer(r'(?:(第[一二三]+标段)：)?[￥¥]([\s_]*?)（大写：(?:人民币)?([\s_]*)）(?:，税率：([\s_]*)%)?', text):
        key = m[1] + '报价' if m[1] else '投标保证金'
        yield m.span(2), key
        yield m.span(3), key + '大写'
        if m[4] is not None:
            yield m.span(4), m[1] + '税率'
    for m in re.finditer(r'第\*标段', text):
        yield m.span(), '标段'


def classify(table, title):
    head = ''.join(labels(table.rows[0])) if table.rows else ''
    if not head:
        return None
    for token, key, mode in [
        ('投标人名称', 'company', 'company'), ('序号项目年', 'finance', 'finance'),
        ('建设单位', 'performance', 'performance'), ('拟任职务', 'people', 'team'),
        ('姓名年龄学历', 'people', 'resume'), ('案由', 'litigation', 'rows'),
        ('偏差描述', 'deviation', 'rows'), ('标段名称', 'quote', 'summary'),
        ('项目内容金额', 'quote', 'cost'), ('岗位设置', 'quote', 'posts'),
        ('项目或费用名称', 'quote', 'salary'), ('名称及编号', 'equipment', 'rows'),
        ('设备名称', 'equipment', 'vehicle'), ('岗位人数', 'quote', 'travel'),
        ('序号项目内容备注', 'quote', 'appendix'), ('序号名称内容', 'company', 'bank'),
        ('姓名', 'people', 'rows'), ('合同编号', 'performance', 'rows'), ('年度', 'finance', 'rows'),
    ]:
        if token in head:
            return key, mode, title or head
    if labels(table.rows[0])[0].rstrip(':：') in ('企业名称', '公司名称', '单位名称'):
        return 'company', 'company', title or head
    return None


def attachments(text):
    if '本表后应附企业法人营业执照' in text:
        return ['营业执照']
    if '资格要求中相关资质证书' in text:
        return ['企业资质证书']
    if '随此表附' in text and '财务' in text:
        return ['财务审计报告', '资产负债表', '现金流量表', '利润表']
    if '附合同关键页' in text:
        return ['业绩合同关键页']
    if '应附项目组成员' in text:
        return ['人员身份证', '学历证明', '职业资格证书', '职称证书', '注册监理工程师证书查证截图',
                '人员业绩证明', '劳动合同', '养老保险证明']
    if '须提供网页打印件' in text:
        return ['国家企业信用信息公示系统', '信用中国', '中国裁判文书网', '应急管理部网站']
    if '判决、裁决等有关法律文书复印件' in text:
        return ['诉讼仲裁法律文书']
    if '基本帐户证明材料' in text or '基本账户证明材料' in text:
        return ['投标人基本账户证明材料']
    return []


def discover(doc, filename):
    """Private targets stay local. Public IDs can round-trip through the JS bridge."""
    targets = []

    def add(kind, label, target, context, table=None):
        slot = dict(id=f'{filename}#{kind}{len(targets)+1}', kind=kind, label=label, context=context[:300])
        if table:
            slot['table'] = table
        targets.append((slot, target))

    def add_table(tables, title):
        spec = classify(tables[0], title)
        if spec:
            key, mode, label = spec
            add('B', label, (mode, tables), label + '：' + ' | '.join(labels(tables[0].rows[0])), key)

    title = ''
    for block in doc.iter_inner_content():
        if isinstance(block, Table):
            add_table([block], title)
            continue
        text = block.text
        clean = text.strip()
        if clean and len(clean) < 54 and not re.search(r'[。；：]', clean):
            title = clean
        for interval, key in sorted(spans(text)):
            add('A', key, (block, interval), text)
        # Floating text boxes are not in Document.tables. Word stores modern and
        # legacy versions; edit both through Table / Paragraph, expose one slot.
        boxes = block._p.xpath('.//w:txbxContent')
        if boxes:
            nested = [Table(t, doc) for box in boxes for t in box.xpath('./w:tbl', namespaces=NS)]
            if nested:
                add_table(nested, title)
            else:
                groups = [[Paragraph(p, doc) for p in box.xpath('./w:p', namespaces=NS)] for box in boxes]
                prompt = ''.join(p.text for p in groups[0])
                if '身份证' in prompt:
                    owner = '委托代理人' if '委托代理人' in prompt else '法定代表人'
                    for side in ('正面', '反面'):
                        add('C', owner + '身份证' + side, (block, groups, side), prompt)
                elif '保证金' in prompt:
                    add('C', '投标保证金凭证', (block, groups, ''), prompt)
        for label in attachments(clean):
            add('C', label, (block, None, ''), clean)
        if '由投标人根据' in clean and '自行编写' in clean or clean == '投标人认为需要提供的其他材料。':
            add('D', title, block, clean)
    return targets


NS = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}


def analyze(buffer, filename):
    return [slot for slot, _ in discover(Document(BytesIO(buffer)), filename)]


def fill_company(table, row):
    changed = False
    for tr in table.rows:
        cs = cells(tr)
        keys = [key.rstrip(':：') for key in labels(tr)]
        owner = keys[0] if keys[0] in ('法定代表人', '技术负责人') else ''
        for i, key in enumerate(keys[:-1]):
            if not key or keys[i+1]:
                continue
            if owner:
                value = get(row, owner if key in ('姓名', owner) else owner + key, owner + key)
            elif key == '注册地址':
                value = get(row, key, '地址')
            elif key == '邮政编码':
                value = get(row, key, '邮编')
            elif key == '账号':
                value = get(row, key, '银行账号', '银行帐号')
            else:
                value = get(row, key)
            changed |= write_cell(cs[i+1], value)
        if keys[-1] == '员工总人数' and get(row, '员工总人数'):
            cs[-1].paragraphs[-1].add_run(get(row, '员工总人数'))
            changed = True
        if keys[-1] == '等级：证书号':
            grade, number = (get(row, keys[0] + k) for k in ('等级', '证书号'))
            if grade or number:
                changed |= write_cell(cs[-1], f'等级：{grade}　证书号：{number}')
    return changed


def fill_resume(table, row):
    changed = False
    for i, tr in enumerate(table.rows):
        cs = cells(tr)
        if i == 2:
            year, school, major = (get(row, key) for key in ('毕业年份', '毕业学校', '专业'))
            if year or school or major:
                changed |= write_cell(cs[1], (year.removesuffix('年') + '年毕业于' if year else '') + school + ' ' + major)
        elif i < 6:
            for j in range(0, len(cs)-1, 2):
                key = compact(cs[j].text)
                if key == '拟在本合同任职':
                    value = get(row, key) or get(row, '拟任职务')
                elif i >= 3:
                    base = '证书名称' if j == 0 else '证书编号'
                    value = get(row, key, base + str(i-2), base if i == 3 else key)
                else:
                    value = get(row, key)
                changed |= write_cell(cs[j+1], value)
        elif i == 9:
            for c, key in zip(cs, labels(table.rows[8])):
                value = get(row, key, '主要工作经历', '工作经历') if key == '参加过的相关项目' else get(row, key)
                changed |= write_cell(c, value)
    return changed


def expand_rows(table, start, records, headers):
    if not records or len(table.rows) <= start:
        return False
    rows = list(table.rows)[start:]
    prototype = deepcopy(rows[0]._tr)
    if all(v in ('', '…', '……') for v in labels(rows[-1])) and '…' in labels(rows[-1]):
        rows.pop()
    while len(rows) < len(records):
        clone = deepcopy(prototype)
        rows[-1]._tr.addnext(clone)
        rows.append(_Row(clone, table))
    changed = False
    for n, (tr, record) in enumerate(zip(rows, records), 1):
        for cell, key in zip(cells(tr), headers):
            if key == '序号':
                write_cell(cell, str(n))
                continue
            value = get(record, key, re.sub(r'（元[^）]*）', '', key))
            if not cell.text.strip():
                changed |= write_cell(cell, value)
    return changed


def lot_values(fields, quotes, number):
    prefix = '第' + '一二三'[number] + '标段'
    row = next((r for r in quotes if get(r, '标段名称', '标段').startswith(prefix)), {})
    if not row and number < len(quotes) and not get(quotes[number], '标段名称', '标段'):
        row = quotes[number]
    values = {k: get(fields, prefix+k) or get(row, k, *aliases) for k, aliases in {
        '报价': ('含税金额', '含税金额（元）', '投标报价'), '报价大写': ('大写', '含税金额大写'),
        '税率': (), '计划服务时间': ('服务时间',), '不含税价': ('不含税价（元）',), '增值税税额': ('增值税税额（元）',),
    }.items()}
    values['税率'] = values['税率'].rstrip('%％')
    return values


def fill_fixed(table, mode, fields, records):
    changed = False
    for i, tr in enumerate(table.rows[1:], 1):
        cs = cells(tr)
        key = compact(cs[1].text)
        if mode == 'bank':
            if key == '投标保证金金额':
                amount, upper = get(fields, '投标保证金'), get(fields, '投标保证金大写')
                if amount or upper:
                    changed |= write_cell(cs[2], f'合计：￥{amount}（大写：{upper}）')
            else:
                changed |= write_cell(cs[2], get(fields, '项目名称' if key == '招标项目名称' else key))
        elif mode in ('summary', 'appendix'):
            lot = re.match(r'第([一二三])标段', key)
            if not lot:
                if not cs[2].text.strip():
                    changed |= write_cell(cs[2], get(fields, key))
                continue
            values = lot_values(fields, records, '一二三'.index(lot[1]))
            if mode == 'summary':
                for cell, name in zip(cs[2:5], ('不含税价', '增值税税额', '报价')):
                    changed |= write_cell(cell, values[name])
            elif cs[0].text.strip().startswith('4.'):
                changed |= write_cell(cs[2], values['计划服务时间'] or get(fields, '计划服务时间'))
                continue
            elif values['报价'] or values['报价大写']:
                changed |= write_cell(cs[2], f"大写：人民币{values['报价大写']}；小写：¥{values['报价']}")
            if values['税率']:
                for p in cs[-1].paragraphs:
                    m = re.search(r'税率：(\s*)%', p.text)
                    if m:
                        replace_span(p, *m.span(1), values['税率'])
                        changed = True
        else:
            match = next((r for r in records if get(r, '岗位设置' if mode == 'posts' else '项目内容') == key
                          or (mode == 'cost' and get(r, '项号') == cs[0].text.strip())), {})
            if '第*标段项目名称' in key:
                changed |= write_cell(cs[1], get(fields, '标段项目名称', '项目名称'))
            if mode == 'posts':
                for c, name in zip(cs[2:5], ('人月费', '人月数', '合计')):
                    changed |= write_cell(c, get(match, name, name+'（元）'))
            else:
                changed |= write_cell(cs[2], get(match, '金额', '金额（元）') or get(fields, key+'金额'))
    return changed


def fill_table(slot, target, fields, tables):
    mode, copies = target
    records = tables.get(slot['table'], [])
    changed = False
    for table in copies:
        if mode in ('company', 'bank'):
            company = {**(records[0] if records else {}), **{k: v for k, v in fields.items() if v}}
            changed |= fill_company(table, company) if mode == 'company' else fill_fixed(table, mode, company, [])
        elif mode in ('appendix', 'summary', 'cost', 'posts'):
            changed |= fill_fixed(table, mode, fields, records)
        elif mode == 'finance':
            for column, record in enumerate(records[:len(cells(table.rows[0]))-2], 2):
                year = get(record, '年度')
                if year:
                    changed |= write_cell(cells(table.rows[0])[column], year.removesuffix('年') + '年')
                for tr in table.rows[1:]:
                    cs = cells(tr)
                    changed |= write_cell(cs[column], get(record, compact(cs[1].text)))
        elif mode == 'performance':
            width = len(cells(table.rows[0])) - 1
            for n, record in enumerate(records):
                if n % width == 0:
                    if n == 0:
                        prototype = deepcopy(table._tbl)
                    else:
                        clone = deepcopy(prototype)
                        table._tbl.addnext(clone)
                        table = Table(clone, table._parent)
                for tr in table.rows:
                    cs = cells(tr)
                    changed |= write_cell(cs[1+n % width], get(record, compact(cs[0].text)))
        elif mode == 'resume':
            prototype = deepcopy(table._tbl)
            for n, record in enumerate(records):
                if n:
                    clone = deepcopy(prototype)
                    table._tbl.addnext(clone)
                    table = Table(clone, table._parent)
                changed |= fill_resume(table, record)
        elif mode == 'team':
            headers = [compact(c.text) for c in table.rows[1].cells]
            changed |= expand_rows(table, 2, records, headers)
        else:
            if mode == 'salary':
                records = [r for r in records if get(r, '项目或费用名称') and get(r, '岗位', '岗位设置')
                           and get(r, '岗位', '岗位设置') + '月工资分析表' in slot['label']]
            elif mode == 'travel':
                records = [r for r in records if get(r, '岗位人数', '合价')]
            elif mode == 'vehicle':
                records = [r for r in records if get(r, '设备名称', '租赁单价') and not get(r, '名称及编号')]
            elif slot['table'] == 'equipment':
                records = [r for r in records if get(r, '名称及编号', '使用费用') and not get(r, '租赁单价')]
            changed |= expand_rows(table, 1, records, labels(table.rows[0]))
    return changed


def image_source(entry):
    if not isinstance(entry, dict) or type(entry.get('source_page')) is not int or entry['source_page'] < 1:
        return None
    if 'source_supplement' in entry:
        name = entry['source_supplement']
        if ('source_doc_id' in entry or not isinstance(name, str) or not name.strip() or ':' in name or
                '\\' in name or any(not part or part.startswith('.') for part in name.split('/'))):
            return None
        return name
    doc_id = entry.get('source_doc_id')
    return doc_id if type(doc_id) is int and doc_id > 0 else None


def word_image(entry):
    if image_source(entry) is None:
        return None
    url = entry.get('data')
    if callable(url):
        return compress_picture(url())
    if not isinstance(url, str):
        return None
    prefix, _, data = url.partition(',')
    format = {'data:image/png;base64': 'PNG', 'data:image/jpeg;base64': 'JPEG'}.get(prefix)
    if not format:
        return None
    try:
        blob = base64.b64decode(data, validate=True)
        if format == 'PNG' and (not blob.startswith(b'\x89PNG\r\n\x1a\n') or not blob.endswith(b'IEND\xaeB`\x82')):
            return None
        if format == 'JPEG' and (not blob.startswith(b'\xff\xd8\xff') or not blob.endswith(b'\xff\xd9')):
            return None
        return compress_picture(blob)
    except (ValueError, OSError):
        return None


def compress_picture(blob):
    try:
        with Image.open(BytesIO(blob), formats=['PNG', 'JPEG']) as image:
            image.thumbnail((1800, 1800), Image.Resampling.LANCZOS)
            output = BytesIO()
            with Image.new('RGB', image.size, 'white') as rgb:
                if 'A' in image.getbands() or 'transparency' in image.info:
                    with image.convert('RGBA') as rgba, rgba.getchannel('A') as alpha:
                        rgb.paste(rgba, mask=alpha)
                else:
                    rgb.paste(image)
                rgb.save(output, format='JPEG', quality=85, optimize=True)
                return output.getvalue(), rgb.width, rgb.height
    except (ValueError, IndexError, OSError, EOFError, Image.DecompressionBombError):
        return None


def image_heading(doc, anchor, text, level, is_group=False):
    if type(level) is not int or not 1 <= level <= 6:
        raise ValueError('图片标题级别须为 1..6')
    p = doc.add_paragraph(text)
    anchor._p.addnext(p._p)
    apply_style(p, dict(outline_level=level - 1, font='黑体', size_pt=14 if is_group else 12,
                        space_before_pt=12 if is_group else 6, keep_with_next=True))
    return p


def insert_images(target, entries, doc, prepared):
    anchor, groups, side = target
    if not entries:
        return False
    # Keep all-or-nothing handling for direct, unaudited bridge calls.
    lazy = all(isinstance(e, dict) and callable(e.get('data')) for e in entries)
    pictures = map(word_image, entries) if lazy else [word_image(e) for e in entries]
    if not lazy and not all(pictures):
        return False
    if groups:
        # Keep both AlternateContent branches and their original anchored geometry.
        if anchor._p not in prepared:
            for group in groups:
                for p in group:
                    p.clear()
            prepared.add(anchor._p)
        destinations = [g[0] for g in groups]
        max_width, max_height = (47, 34) if side else (120, 56)
    else:
        section = doc.sections[-1]
        max_width = (section.page_width - section.left_margin - section.right_margin) / 36000 - 2
        max_height = (section.page_height - section.top_margin - section.bottom_margin) / 36000 - 10
    seen_groups = set()
    previous = None
    for entry, picture in zip(entries, pictures):
        if not picture:
            raise ValueError('高清原件解码失败，请重新核验')
        blob, width, height = picture
        if not groups:
            group = (entry.get('group') or '').strip()
            heading = (entry.get('heading') or '').strip()
            if group and group not in seen_groups:
                anchor = image_heading(doc, anchor, group, entry.get('group_level', 2), is_group=True)
                seen_groups.add(group)
            if heading and (group, heading) != previous:
                anchor = image_heading(doc, anchor, heading, entry.get('level', 3))
            previous = (group, heading)
            p = doc.add_paragraph()
            anchor._p.addnext(p._p)
            anchor = p
            destinations = [p]
            if group or heading:
                apply_style(p, dict(align='center', line_spacing=1.0, space_before_pt=0,
                                    space_after_pt=0, keep_with_next=False))
        reserve = 28 if not groups and (group or heading) else 0
        scale = min(max_width / (len(entries) if groups else 1) / width, (max_height-reserve) / height)
        for p in destinations:
            p.add_run().add_picture(BytesIO(blob), width=Mm(width * scale), height=Mm(height * scale))
    return True


def plain_text(doc):
    lines = []
    for block in doc.iter_inner_content():
        if isinstance(block, Paragraph):
            lines.append(block.text)
            tables = [Table(t, doc) for t in block._p.xpath('.//w:txbxContent')[:1] for t in t.xpath('./w:tbl', namespaces=NS)]
        else:
            tables = [block]
        for table in tables:
            for tr in table.rows:
                lines.append(' | '.join(c.text.strip().replace('\n', '') for c in cells(tr)))
    return '\n'.join(lines)


def project_paragraphs(doc):
    """Stable coordinates in the original OOXML, including tables and text boxes."""
    from docx.opc.constants import RELATIONSHIP_TYPE as RT
    parts = [doc.part] + [rel.target_part for rel in doc.part.rels.values()
                          if not rel.is_external and rel.reltype in (RT.HEADER, RT.FOOTER)]
    for part in parts:
        for index, p in enumerate(part.element.xpath('.//w:p')):
            # A drawing can contain a separate paragraph. Never merge it with its anchor.
            nodes = p.xpath('./w:r/w:t|./w:hyperlink/w:r/w:t')
            text = ''.join(node.text or '' for node in nodes)
            if text.strip():
                yield (str(part.partname), index), text, nodes


def apply_project_edits(doc, edits):
    targets = {key: (text, nodes) for key, text, nodes in project_paragraphs(doc)}
    for edit in edits:
        key = (edit.get('part'), edit.get('p'))
        original, nodes = targets.pop(key, ('', []))
        old, new = edit.get('find'), edit.get('replace')
        if (not nodes or type(key[1]) is not int or original != edit.get('expect') or
                not isinstance(old, str) or not old.strip() or original.count(old) != 1 or
                not isinstance(new, str) or not new.strip()):
            raise ValueError(f'{key} 原文不一致、重复定位或替换内容不明确，请重新 inspect-project')
        start = original.index(old)
        end = start + len(old)
        offset = 0
        for node in nodes:
            value = node.text or ''
            right = offset + len(value)
            if offset < end and right > start:
                node.text = value[:max(start-offset, 0)] + (new if offset <= start else '') + value[end-offset:]
                if node.text and node.text.strip() != node.text:
                    node.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
            offset = right


def assemble(buffer, slots, data, *, block_picture=None):
    doc = Document(BytesIO(buffer))
    if data.get('project_edits'):
        apply_project_edits(doc, data['project_edits'])
    requested = {s['id']: s for s in slots}
    filename = slots[0]['id'].rsplit('#', 1)[0] if slots else ''
    fields = data.get('fields', {})
    tables = data.get('tables', {})
    filled, prepared = set(), set()
    targets = discover(doc, filename)
    sections = data.get('sections', {})
    editor = None
    if data.get('edits') or any(isinstance(sections.get(s['id']), list) for s in slots if s['kind'] == 'D'):
        from docxBlocks import BlockEditor

        def picture(spec):
            image = block_picture(spec) if block_picture else word_image(spec)
            if not image:
                raise ValueError('内容块图片缺少有效的原件和页码')
            return image

        editor = BlockEditor(doc, data.get('edits', []), picture, {**data, 'fields': fields})
        for slot, target in targets:
            sid = slot['id']
            if slot['kind'] == 'D' and sid in requested and isinstance(sections.get(sid), list):
                editor.queue(target, dict(mode='replace', blocks=sections[sid]))
    # Reverse order keeps split-run offsets and insertion positions stable.
    # In a shared box add_picture appends, so front must precede back.
    boxes = [(s, t) for s, t in targets if s['kind'] == 'C' and t[1]]
    for slot, target in [*reversed([(s, t) for s, t in targets if s['kind'] != 'C' or not t[1]]), *boxes]:
        sid, kind, label = slot['id'], slot['kind'], slot['label']
        if sid not in requested or requested[sid]['label'] != label or requested[sid]['kind'] != kind:
            continue
        if editor:
            original = target[1][0] if kind == 'B' else target if kind == 'D' else target[0]
            if original._element in editor.controlled:
                if kind == 'C':
                    if data.get('images', {}).get(sid):
                        raise ValueError(f'{sid} 不能同时由 edits 和 images 写入')
                    continue
                filled.add(sid)
                continue
        if kind == 'A':
            p, interval = target
            value = get(fields, label) or get(next(iter(tables.get('company', [])), {}), label)
            lot = re.fullmatch(r'第([一二三])标段(报价大写|报价|税率)', label)
            if lot:
                value = lot_values(fields, tables.get('quote', []), '一二三'.index(lot[1]))[lot[2]]
            if not value:
                continue
            if label in ('投标日期', '成立时间'):
                value = re.sub(r'^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$', r'\1年\2月\3日', value)
            if label == '投标有效期':
                value = value.removesuffix('天')
            replace_span(p, *interval, value)
        elif kind == 'B':
            if not fill_table(slot, target, fields, tables):
                continue
        elif kind == 'C':
            if not insert_images(target, data.get('images', {}).get(sid, []), doc, prepared):
                continue
        else:
            body = get(data.get('sections', {}), sid)
            if not body:
                continue
            replace_span(target, 0, len(target.text), body)
        filled.add(sid)
    if editor:
        editor.apply()
    if data.get('format_rules'):
        apply_paragraph_rules(doc, data['format_rules'])
    output = BytesIO()
    doc.save(output)
    return dict(buffer=output.getvalue(), text=plain_text(doc), unfilled=[sid for sid in requested if sid not in filled])
