"""Analyze copied templates, assemble in place and merge Word volumes."""
import argparse
import base64
from hashlib import sha256
from io import BytesIO
import json
import os
import re
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent))
from docxTemplate import analyze, assemble, image_source, word_image
from mergeDocx import compose_volumes
from templateStyle import apply
from paragraphFormat import format_file, load_rules

ROOT = Path(__file__).resolve().parents[1]
INPUTS = ROOT / 'inputs'
WORK = ROOT / 'work'
MERGED = '合并投标文件.docx'
CHECKLIST = '装配核验清单.json'


def win_long(path):
    text = str(path)
    if os.name == 'nt' and len(text) >= 240 and not text.startswith('\\\\?\\'):
        return Path('\\\\?\\' + text)
    return path


def read(path):
    return win_long(path).read_text(encoding='utf-8-sig')


def load(path):
    return json.loads(read(path))


def write(path, obj):
    target = win_long(path)
    if target.is_symlink():
        raise ValueError(f'不支持符号链接：{path.name}')
    target.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding='utf-8')


def inside(value):
    path = Path(value)
    path = (path if path.is_absolute() else WORK / path).resolve()
    if WORK not in path.parents:
        raise ValueError('输出和装配方案必须位于商务标工作目录内')
    return path


def inside_regular(value, *, label='文件'):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'{label}路径不能为空')
    raw = Path(value)
    candidate = raw if raw.is_absolute() else WORK / raw
    resolved = candidate.resolve()
    if WORK not in resolved.parents:
        raise ValueError(f'{label}必须位于商务标工作目录内')
    # Reject symlinks along the path inside WORK and on the file itself.
    cur = candidate
    while True:
        if win_long(cur).is_symlink():
            raise ValueError(f'{label}不支持符号链接：{value}')
        if cur.resolve() == WORK:
            break
        parent = cur.parent
        if parent == cur:
            break
        cur = parent
    info = win_long(resolved)
    if not info.exists() or not info.is_file() or info.stat().st_nlink != 1:
        raise ValueError(f'{label}不存在或不是普通文件：{value}')
    return resolved


def relative_work_file(value, label):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'{label}须指定相对文件路径')
    relative = Path(value)
    if relative.anchor or not relative.parts or '..' in relative.parts or ':' in value:
        raise ValueError(f'{label}须是商务标工作目录内的相对文件路径')
    candidate = WORK
    for part in relative.parts:
        candidate /= part
        item = win_long(candidate)
        if item.is_symlink() or getattr(item, 'is_junction', lambda: False)():
            raise ValueError(f'{label}不支持符号链接或目录联接')
    return inside(value)


def rules(action, **payload):
    env = os.environ.copy()
    executable = load(INPUTS / 'env.json').get('nodeExecutable', 'node')
    env['ELECTRON_RUN_AS_NODE'] = '1'
    result = subprocess.run([executable, str(Path(__file__).with_name('business_rules.cjs'))],
                            input=json.dumps({'action': action, **payload}, ensure_ascii=True), text=True,
                            encoding='utf-8', stdout=subprocess.PIPE, env=env, check=True)
    return json.loads(result.stdout)


def templates():
    return sorted((INPUTS / 'templates').glob('*.docx'), key=lambda p: p.name)


def analyze_templates():
    selected = templates()
    volumes = []
    for i, template in enumerate(selected, 1):
        print(f'识别槽位 {i}/{len(selected)} · {template.name}', file=sys.stderr, flush=True)
        volumes.append({'template': template.name, 'slots': analyze(template.read_bytes(), template.name)})
    return {'volumes': volumes}


def inspect_project(template, find, start, length):
    from docx import Document
    from docxTemplate import project_paragraphs
    tender = read(INPUTS / 'tender.txt')
    # The final heading is usually the chapter itself, not its TOC entry.
    headings = [m.start() for m in re.finditer(r'第[一二三四五六七八九十\d]+章\s*投标文件\s*格式', tender)]
    if not headings:
        headings = [m.start() for m in re.finditer(r'投标文件\s*格式', tender)]
    if start is None:
        start = headings[-1] if headings else 0
    if start < 0 or length < 1:
        raise ValueError('start 须非负，length 须为正数')
    result = dict(format_offsets=headings, start=start, tender_length=len(tender),
                  excerpt=tender[start:start+length])
    if template:
        pattern = re.compile(r'项目名称|招标人|招标编号|标段|采购人|工程名称|致[:：]|投标函|招标代理')
        hits = []
        for (part, p), text, _ in project_paragraphs(Document(template)):
            if find:
                if find not in text:
                    continue
            elif part == '/word/document.xml' and not pattern.search(re.sub(r'\s+', '', text)):
                continue
            hits.append(dict(part=part, p=p, expect=text))
        result.update(template=template.name, locations=hits)
    return result


def tender_original(page, table):
    if page is not None and table is not None:
        from tenderFormat import pdf_grids
        grids = pdf_grids(INPUTS / 'tender.pdf', page)
        if table == -1:
            return dict(tables=[dict(table=i, rows=len(g['ys'])-1, cols=len(g['xs'])-1)
                                for i, g in enumerate(grids)])
        if not 0 <= table < len(grids):
            raise ValueError('此页未找到指定网格表，请查看原页')
        return grids[table]
    if page is None and table is None:
        raise ValueError('PDF 指定 --page，Word 指定 --table')
    if page is not None:
        import fitz
        from uuid import uuid4
        with fitz.open(str(win_long(INPUTS / 'tender.pdf'))) as pdf:
            if not 1 <= page <= len(pdf):
                raise ValueError(f'招文共 {len(pdf)} 页，从 1 起计')
            sheet = pdf[page - 1]
            scale = 1600 / max(sheet.rect.width, sheet.rect.height)
            name = f'tender-{page}-{uuid4().hex}.png'
            with win_long(inside(name)).open('xb') as out:
                out.write(sheet.get_pixmap(matrix=fitz.Matrix(scale, scale)).tobytes('png'))
            return dict(page=page, pages=len(pdf), path=name)
    from docx import Document
    doc = Document(win_long(INPUTS / 'tender.docx'))
    if table == -1:
        return dict(tables=[dict(table=i, rows=len(t.rows), header=[c.text[:60] for c in t.rows[0].cells])
                            for i, t in enumerate(doc.tables) if t.rows])
    if not 0 <= table < len(doc.tables):
        raise ValueError('请用 --table -1 查看招文表格索引')
    return dict(table=table, rows=[[c.text for c in r.cells] for r in doc.tables[table].rows])


def selected_templates(plan, tender_mode, independent_master=False):
    rows = plan.get('volumes')
    available = {item.name: item for item in templates()}
    if independent_master and rows is None:
        rows = []
    if not isinstance(rows, list) or (not independent_master and not rows):
        raise ValueError('assembly_plan.json 必须包含分册及槽位列表')
    ordered = []
    seen = set()
    for row in rows:
        name = row.get('template') if isinstance(row, dict) else None
        if tender_mode:
            if (not isinstance(name, str) or not safe_output_name(name) or name.casefold() in seen
                    or row.get('edits') or row.get('project_edits') or row.get('slots')):
                raise ValueError('按招文编排须使用唯一的 docx 文件名和 blocks，不能混用旧分册槽位')
            seen.add(name.casefold())
            ordered.append((Path(name), [], [], [], row.get('blocks')))
            continue
        if not isinstance(name, str) or not safe_output_name(name) or name not in available or name in seen:
            raise ValueError(f'装配方案指定了无效或重复的分册：{name}')
        actual = {slot['id']: slot for slot in analyze(available[name].read_bytes(), name)}
        slots = row.get('slots')
        if slots is None and independent_master:
            slots = list(actual.values())
        if not isinstance(slots, list):
            raise ValueError(f'{name} 缺少 slots 槽位列表')
        if any(not isinstance(slot, dict) or slot.get('id') not in actual or
               any(slot.get(key) != actual[slot['id']].get(key) for key in ('kind', 'label')) for slot in slots):
            raise ValueError(f'{name} 的槽位与原始模板分析结果不一致')
        # Rediscover all slots so omissions are reported rather than hidden.
        ordered.append((available[name], list(actual.values()), row.get('edits', []), row.get('project_edits', []), None))
        seen.add(name)
    if independent_master:
        for item in templates():
            if item.name in seen:
                continue
            actual = analyze(item.read_bytes(), item.name)
            ordered.append((item, actual, [], [], None))
            seen.add(item.name)
    elif not tender_mode and seen != set(available):
        raise ValueError('装配方案须覆盖当前选择的全部分册')
    return ordered


def safe_output_name(name):
    return (Path(name).name == name and name.casefold() != MERGED.casefold()
            and not name.startswith('~$') and not Path(name).is_reserved()
            and re.fullmatch(r'[^/\\:*?"<>|\x00-\x1f]+\.docx', name, re.I))


def render_audit():
    audit_file = WORK / 'render-audit.jsonl'
    audit = {}
    if audit_file.is_file():
        for line in read(inside_regular(audit_file.name, label='高清渲染审计记录')).splitlines():
            try:
                row = json.loads(line)
                if not isinstance(row, dict) or ('source_supplement' in row) == ('doc_id' in row):
                    continue
                source = row.get('source_supplement', row.get('doc_id'))
                if type(source) is (str if 'source_supplement' in row else int) and type(row['page']) is int:
                    audit[(source, row['page'], row['path'])] = row.get('sha256')
            except (ValueError, KeyError, TypeError):
                continue
    return audit


def verified_page(slot, page, audit, lazy=True):
    source = image_source(page)
    if source is None:
        raise ValueError(f'{slot} 须指定唯一有效的原件编号或补件相对路径及页码')
    number, path = page['source_page'], page.get('path')
    if not isinstance(path, str) or not path.strip():
        raise ValueError(f'{slot} 须指定高清渲染文件路径')
    expected = audit.get((source, number, path))
    error = f'{slot} 的原件页 {source}/{number} 缺少匹配的高清渲染记录'
    if not expected:
        raise ValueError(error)

    def read_verified():
        image = inside_regular(path, label='高清渲染文件')
        if image.parent != WORK / 'renders' or win_long(image).stat().st_size > 40 * 1024**2:
            raise ValueError(f'{slot} 的原件页不在渲染目录或大小异常')
        blob = win_long(image).read_bytes()
        if sha256(blob).hexdigest() != expected or not blob.startswith((b'\x89PNG\r\n\x1a\n', b'\xff\xd8\xff')):
            raise ValueError(error)
        return blob

    if lazy:
        return {**page, 'data': read_verified}
    blob = read_verified()
    mime = 'image/png' if blob.startswith(b'\x89PNG') else 'image/jpeg'
    return {**page, 'data': f'data:{mime};base64,' + base64.b64encode(blob).decode('ascii')}


def evidence(plan, *, audit=None):
    lazy = audit is not None
    if audit is None:
        audit = render_audit()
    return {slot: [verified_page(slot, page, audit, lazy) for page in pages]
            for slot, pages in (plan.get('images') or {}).items()}


def write_document(target, buffer):
    target = win_long(target)
    if target.is_symlink() or (target.exists() and (not target.is_file() or target.stat().st_nlink != 1)):
        raise ValueError('成品须为输出目录内的普通文件')
    target.write_bytes(buffer)


def assemble_volumes(plan_file, target):
    plan = load(plan_file)
    if plan.get('version') != 1:
        raise ValueError('assembly_plan.json 须声明 version: 1')
    master = plan.get('master') or {'mode': 'merge'}
    master_mode = master.get('mode') if isinstance(master, dict) else None
    if not isinstance(master, dict) or master_mode not in ('merge', 'tender', 'ooxml'):
        raise ValueError('master.mode 须为 merge、tender 或 ooxml')
    if master_mode != 'tender' and (INPUTS / 'tender.pdf').is_file() and not any(
            (INPUTS / name).is_file() for name in ('tender-format.docx', 'tender.docx')):
        raise ValueError('纯 PDF 招文须使用 master.mode="tender" 按 blocks 生成总册')
    independent_master = master_mode in ('tender', 'ooxml')
    tender_mode = not independent_master and plan.get('format_mode') == 'tender'
    selected = selected_templates(plan, tender_mode, independent_master)
    input_data = load(INPUTS / 'input.json')
    registry = load(INPUTS / 'registry.json')
    plan_tables = plan.get('tables') or {}
    tables = {}
    for kind in ('people', 'finance', 'performance', 'equipment'):
        rows = {row['id']: row for row in registry['tables'][kind]}
        tables[kind] = []
        for row in plan_tables.get(kind, []):
            if isinstance(row, str):
                if row not in rows:
                    raise ValueError(f'台账未找到 {kind} 编号 {row}')
                row = rows[row]
            tables[kind].append(row)
    prepared = rules('prepare', input=input_data, registry=registry,
                     plan={'fields': plan.get('fields') or {}, 'tables': tables, 'sections': plan.get('sections') or {}})
    data = prepared['data']
    data['records'] = {**tables, 'people': data['people']}
    for kind in ('deviation', 'litigation'):
        if kind in plan_tables:
            data['tables'][kind] = plan_tables[kind]
    audit = render_audit()
    data['images'] = evidence(plan, audit=audit)
    formats = plan.get('format_rules') or []
    if not isinstance(formats, (dict, list)):
        raise ValueError('format_rules 须为规则数组或按分册文件名映射的规则数组')
    sources, documents, files = [], [], []
    exceptions = prepared['exceptions'] + (plan.get('exceptions') or [])
    style = input_data.get('stylePreset')
    data['stylePreset'] = style
    target.mkdir(parents=True, exist_ok=True)
    def record(entry, sid, label):
        key = 'source_supplement' if 'source_supplement' in entry else 'source_doc_id'
        sources.append(dict(slotId=sid, label=label, source_page=entry['source_page'], **{key: entry[key]}))
        if entry.get('note'):
            exceptions.append(dict(code='evidence-note', slotId=sid, label=label, detail=entry['note'],
                                   status='inserted-review'))

    def block_picture(spec):
        sid = f'{document_name}#block-{len(sources)+1}'
        picture = word_image(verified_page(sid, spec, audit))
        if not picture:
            raise ValueError(f'{sid} 原件解码失败')
        record(spec, sid, spec.get('label') or document_name)
        return picture

    if tender_mode and (plan.get('images') or plan.get('sections')):
        raise ValueError('按招文编排的图片和正文须写进 blocks，避免遗漏')
    for template, slots, edits, project_edits, blocks in selected:
        document_name = template.name
        volume_rules = formats.get(template.name, []) if isinstance(formats, dict) else formats
        if tender_mode:
            from tenderFormat import render_volume
            outcome = render_volume(INPUTS, blocks, data, block_picture, volume_rules)
        else:
            outcome = assemble(template.read_bytes(), slots, {**data, 'format_rules': volume_rules, 'edits': edits,
                                                              'project_edits': project_edits},
                               block_picture=block_picture)
        missing = set(outcome['unfilled'])
        empty = 0
        for slot in slots:
            sid, kind, label = slot['id'], slot['kind'], slot['label']
            if sid in missing:
                empty += kind == 'B'
                if not any(i.get('slotId') == sid or i.get('label') == label for i in exceptions):
                    exceptions.append(dict(code='field' if kind == 'A' else 'missing', slotId=sid, label=label,
                                           detail=f'{template.name} · 未填入，需核对或补充'))
            elif kind == 'C':
                for entry in data['images'].get(sid, []):
                    record(entry, sid, label)
        documents.append(dict(name=template.name, text=outcome['text'], emptyTables=empty))
        write_document(target / template.name, apply(outcome['buffer'], style) if style else outcome['buffer'])
        del outcome
        files.append(template.name)
        print(f'原位装配 {len(files)}/{len(selected)} · {template.name}', file=sys.stderr, flush=True)
    if master_mode == 'tender':
        from tenderFormat import render_master
        document_name = MERGED

        def attachment(spec, chapter_titles):
            built = build_evidence_docx(spec, audit, chapter_titles=chapter_titles, default_page_number=not style)
            for entry in built['sources']:
                record(entry, f'{MERGED}#evidence-{len(sources)+1}', entry.get('label') or MERGED)
            return built['buffer']

        outcome = render_master(INPUTS, win_long(target), master.get('blocks'), data, block_picture,
                                master.get('format_rules', []), files, evidence_attachment=attachment)
        write_document(target / MERGED, outcome['buffer'])
        documents.append(dict(name=MERGED, text=outcome['text']))
        files.append(MERGED)
    elif master_mode == 'ooxml':
        from docx import Document
        from docxTemplate import plain_text
        from paragraphFormat import apply_paragraph_rules
        from tenderFormat import ensure_ooxml_tables_and_headings
        master_path = inside_regular(master.get('file'), label='master.file')
        master_bytes = win_long(master_path).read_bytes()
        try:
            master_doc = Document(BytesIO(master_bytes))
        except Exception as error:
            raise ValueError(f'master.file 不是有效的 Word 文档：{master.get("file")}') from error
        master_sources = master.get('sources')
        if master_sources is None:
            master_sources = []
        if not isinstance(master_sources, list):
            raise ValueError('master.sources 须为数组')
        for idx, entry in enumerate(master_sources, 1):
            if not isinstance(entry, dict):
                raise ValueError('master.sources 条目须为对象')
            sid = entry.get('slotId') if isinstance(entry.get('slotId'), str) and entry.get('slotId').strip() else f'{MERGED}#ooxml-{idx}'
            verified = verified_page(sid, entry, audit, lazy=True)
            verified['data']()
            record(entry, sid, entry.get('label') or MERGED)
        master_rules = master.get('format_rules')
        if master_rules:
            if not isinstance(master_rules, list):
                raise ValueError('master.format_rules 须为规则数组')
            apply_paragraph_rules(master_doc, master_rules)
            buf = BytesIO()
            master_doc.save(buf)
            master_bytes = buf.getvalue()
        final_bytes = apply(master_bytes, style) if style else master_bytes
        final_bytes = ensure_ooxml_tables_and_headings(final_bytes)
        final_doc = Document(BytesIO(final_bytes))
        write_document(target / MERGED, final_bytes)
        documents.append(dict(name=MERGED, text=plain_text(final_doc)))
        files.append(MERGED)
    check_data = dict(documents=documents, fields=data['fields'], deadline=input_data.get('deadline', ''),
                      blind=bool(style and style.get('blind')), keywords=[registry['name']])
    write(target / 'documents.json', check_data)
    result = dict(files=files, tender_mode=tender_mode, exceptions=exceptions, sources=sources, companyName=data['fields']['投标人名称'],
                  refresh_toc=plan.get('refresh_toc') is True, blind=check_data['blind'],
                  people=[dict(id=r['id'], name=r['fields'].get('姓名') or r['fields'].get('人员姓名') or r['id'])
                          for r in data['people']])
    if independent_master:
        result['master_mode'] = master_mode
    write(target / CHECKLIST, result)
    return result


def merge_volumes(target, finalize=False):
    from docxLayout import check_layout
    result = load(target / CHECKLIST)
    available = {p.name for p in templates()}
    files = result['files']
    independent_master = result.get('master_mode') in ('tender', 'ooxml')
    if not isinstance(files, list) or files.count(MERGED) > 1 or (independent_master and MERGED not in files):
        raise ValueError('合并清单缺少总册或包含重复总册，请重新装配')
    selected = [name for name in files if name != MERGED]
    if result.get('tender_mode') and all(isinstance(n, str) and safe_output_name(n) for n in selected):
        available = set(selected)
    if (not selected or not all(isinstance(name, str) and safe_output_name(name) for name in selected)
            or len(selected) != len(available) or set(selected) != available):
        raise ValueError('合并清单与已选模板不一致，请先装配分册')
    if any((target / name).is_symlink() or not (target / name).is_file() for name in selected):
        raise ValueError('分册须为普通文件')
    output = win_long(target / (MERGED if independent_master else selected[0]))
    if not independent_master and len(selected) > 1:
        output = win_long(target / MERGED)
        if output.is_symlink():
            raise ValueError('合并成品不能是符号链接')
        compose_volumes([win_long(target / name) for name in selected]).save(output)
        result['files'] = selected + [MERGED]
    result['layout'] = check_layout(output, result['exceptions'], finalize and result.get('refresh_toc'),
                                    result.get('blind', False))
    write(target / CHECKLIST, result)
    return {'files': result['files'], 'layout': result['layout']}


def append_docx_files(base_spec, append_specs, out_spec=None):
    if not append_specs:
        raise ValueError('append-docx 须指定至少一个 --append 文件')
    base_path = inside_regular(base_spec, label='--base')
    append_paths = [inside_regular(spec, label='--append') for spec in append_specs]
    out_path = inside(out_spec) if out_spec else base_path
    if win_long(out_path).is_symlink():
        raise ValueError('输出路径不支持符号链接')
    out_path.parent.mkdir(parents=True, exist_ok=True)
    buffers = [win_long(base_path).read_bytes(), *(win_long(p).read_bytes() for p in append_paths)]
    composer = compose_volumes(buffers, preserve_paragraph_defaults=True)
    buf = BytesIO()
    composer.save(buf)
    tmp = out_path.with_name(f'.{out_path.name}.{uuid4().hex[:8]}.tmp')
    try:
        win_long(tmp).write_bytes(buf.getvalue())
        os.replace(win_long(tmp), win_long(out_path))
    finally:
        if win_long(tmp).exists():
            win_long(tmp).unlink(missing_ok=True)
    return dict(
        path=out_path.relative_to(WORK).as_posix(),
        appended=[p.relative_to(WORK).as_posix() for p in append_paths],
        sections=len(composer.doc.sections),
    )


def build_evidence_docx(spec, audit, *, chapter_titles=(), default_page_number=False):
    from tenderFormat import render_evidence

    spec_path = relative_work_file(spec, '证照清单 spec')
    items = load(inside_regular(str(spec_path), label='证照清单 spec'))
    if isinstance(items, dict):
        items = items.get('items')
    if not isinstance(items, list) or not items or not all(isinstance(item, dict) for item in items):
        raise ValueError('证照清单须为非空数组或包含非空 items 数组的对象')
    sources = []

    def picture(entry, index):
        label = f'证照第 {index} 项'
        image = word_image(verified_page(label, entry, audit))
        if not image:
            raise ValueError(f'{label}的原件解码失败')
        key = 'source_supplement' if 'source_supplement' in entry else 'source_doc_id'
        source = {name: entry[name] for name in ('path', key, 'source_page')}
        if isinstance(entry.get('label'), str) and entry['label'].strip():
            source['label'] = entry['label'].strip()
        sources.append(source)
        return image

    buffer = render_evidence(items, picture, chapter_titles=chapter_titles, default_page_number=default_page_number)
    return dict(buffer=buffer, pages=len(items), sources=sources)


def build_evidence_file(spec, out):
    out_path = relative_work_file(out, '--out')
    if out_path.suffix.lower() != '.docx' or out_path == relative_work_file(spec, '--spec'):
        raise ValueError('--out 须指定与 --spec 不同的 .docx 文件')
    result = build_evidence_docx(spec, render_audit())
    out_path.parent.mkdir(parents=True, exist_ok=True)
    write_document(out_path, result.pop('buffer'))
    return dict(path=out_path.relative_to(WORK).as_posix(), **result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=[
        'analyze', 'inspect', 'inspect-project', 'tender-original', 'assemble', 'merge', 'format',
        'extract-format', 'tender-sheet', 'preview', 'append-docx', 'build-evidence',
    ])
    parser.add_argument('--page', type=int)
    parser.add_argument('--table', type=int)
    parser.add_argument('--find', help='在原分册中定位指定文本')
    parser.add_argument('--start', type=int, help='招文原文的起始字符位置')
    parser.add_argument('--length', type=int, default=1800)
    parser.add_argument('--start-page', type=int, help='提取招文格式底板的起始页码（从 1 起）')
    parser.add_argument('--end-page', type=int, help='提取招文格式底板的结束页码（含）')
    parser.add_argument('--start-para', type=int, help='提取招文 Word 格式底板的起始块索引（从 0 起）')
    parser.add_argument('--end-para', type=int, help='提取招文 Word 格式底板的结束块索引（不含）')
    parser.add_argument('--out', help='输出文件相对 work/ 的路径')
    parser.add_argument('--spec', help='build-evidence 的证照清单 JSON 路径')
    parser.add_argument('--pages', help='视觉预览页码或范围，如 "1,3,5-8"')
    parser.add_argument('--base', help='append-docx 的基础总册路径')
    parser.add_argument('--append', action='append', help='append-docx 待拼接分册路径（可重复指定）')
    parser.add_argument('--file')
    parser.add_argument('--finalize', action='store_true', help='在最终成稿上按方案刷新目录')
    parser.add_argument('--rules', help='JSON 规则数组或工作目录内的 JSON 文件')
    parser.add_argument('--plan', default='assembly_plan.json')
    parser.add_argument('--output-dir', default='draft')
    request = parser.parse_args()
    if request.command == 'tender-original':
        from contextlib import redirect_stdout
        with redirect_stdout(sys.stderr):
            result = tender_original(request.page, request.table)
    elif request.command == 'extract-format':
        if not request.out:
            parser.error('extract-format 需要 --out')
        out_path = inside(request.out)
        if win_long(out_path).is_symlink():
            raise ValueError('extract-format 输出路径不支持符号链接')
        from tenderFormat import extract_format_docx
        result = extract_format_docx(
            INPUTS, win_long(out_path),
            start_page=request.start_page, end_page=request.end_page,
            start_para=request.start_para, end_para=request.end_para,
        )
        result['path'] = out_path.relative_to(WORK).as_posix()
    elif request.command == 'tender-sheet':
        if request.find is not None and request.pages is not None:
            parser.error('tender-sheet 请使用 --find 或 --pages')
        from tenderFormat import tender_sheet
        renders = relative_work_file('renders', '招文拼图目录')
        result = tender_sheet(INPUTS, win_long(renders),
                              find='投标文件格式' if request.find is None else request.find, pages=request.pages)
    elif request.command == 'preview':
        if not request.file:
            parser.error('preview 需要 --file')
        target_docx = inside_regular(request.file, label='preview --file')
        from tenderFormat import preview_docx_pages
        result = preview_docx_pages(win_long(target_docx), win_long(WORK / 'renders'), request.pages)
    elif request.command == 'append-docx':
        if not request.base or not request.append:
            parser.error('append-docx 需要 --base 和 --append')
        result = append_docx_files(request.base, request.append, request.out)
    elif request.command == 'build-evidence':
        if not request.spec or not request.out:
            parser.error('build-evidence 需要 --spec 和 --out')
        result = build_evidence_file(request.spec, request.out)
    elif request.command == 'inspect-project':
        template = next((p for p in templates() if p.name == request.file), None)
        if request.file and not template:
            parser.error('请指定已选分册文件名')
        result = inspect_project(template, request.find, request.start, request.length)
    elif request.command == 'inspect':
        from docx import Document
        from docxBlocks import structure
        template = next((p for p in templates() if p.name == request.file), None)
        if not template:
            parser.error('inspect --file 须指定已选分册文件名')
        doc = Document(template)
        codes = doc.element.body.xpath('.//w:instrText/text()|.//w:fldSimple/@w:instr')
        result = dict(template=template.name, items=structure(doc),
                      has_toc=any(code.strip().upper().split()[:1] == ['TOC'] for code in codes))
    elif request.command == 'format':
        if not request.file or not request.rules:
            parser.error('format 需要 --file 和 --rules')
        result = format_file(win_long(inside(request.file)), load_rules(request.rules, inside))
    elif request.command == 'analyze':
        result = analyze_templates()
    elif request.command == 'assemble':
        result = assemble_volumes(inside(request.plan), inside(request.output_dir))
    else:
        result = merge_volumes(inside(request.output_dir), request.finalize)
    print(json.dumps(result, ensure_ascii=False))
