"""Edit the current technical-bid workspace, never the project's stored originals."""
import argparse
import base64
from hashlib import sha256
from io import BytesIO
import json
from math import isfinite
import os
from pathlib import Path
import re
import sys
from unicodedata import category, normalize
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
packages = os.getenv('KUNLUN_PDF_PACKAGES')
if packages and Path(packages).is_dir():
    sys.path.append(packages)

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Mm
from docx.text.paragraph import Paragraph
from wordExport import add_chapter_body, execute as export_word, heading_level, save as save_doc

ROOT = TOOLS.parent
WORK = ROOT / 'work'
CHAPTERS = WORK / 'chapters'
BOOK = WORK / 'book.json'
ID = re.compile(r'[A-Za-z0-9_-]{1,80}')
PLACEHOLDERS = re.compile(r'待补充|(?<![A-Za-z])XXX(?![A-Za-z])|【\s*】|\{\{[^{}\r\n]+\}\}', re.I)


def workspace_file(path):
    path = Path(path)
    absolute = Path(os.path.abspath(path if path.is_absolute() else ROOT / path))
    resolved = absolute.resolve()
    if resolved != absolute or not resolved.is_relative_to(WORK) or (resolved.exists() and
            (not resolved.is_file() or resolved.stat().st_nlink != 1)):
        raise ValueError('文件须是 work/ 内的普通文件')
    return resolved


def read_json(path):
    return json.loads(workspace_file(path).read_text(encoding='utf-8-sig'))


def write_bytes(path, data):
    target = workspace_file(path)
    target.parent.mkdir(exist_ok=True)
    temp = target.with_name('.' + uuid4().hex + '.tmp')
    try:
        with temp.open('xb') as handle:
            handle.write(data)
        os.replace(temp, target)
    finally:
        if temp.exists():
            temp.unlink()


def write_book(book):
    write_bytes(BOOK, json.dumps(book, ensure_ascii=False).encode('utf-8'))


def chapter_file(chapter_id):
    if not isinstance(chapter_id, str) or not ID.fullmatch(chapter_id):
        raise ValueError('章节 ID 无效')
    return workspace_file(CHAPTERS / (chapter_id + '.docx'))


def chapter_for(book, chapter_id, editable=False):
    chapter = next((c for c in book['chapters'] if c['id'] == chapter_id), None)
    if not chapter:
        raise ValueError('未找到章节，请先查看 status')
    if editable and chapter['mode'] == 'manual':
        raise ValueError('该章为 manual 手写锁定，不能由 AI 覆写')
    return chapter


def document_text(doc, include_title=False):
    parts = []
    for index, part in enumerate(doc.iter_inner_content()):
        if isinstance(part, Paragraph):
            if include_title or index or not heading_level(part):
                parts.append(part.text)
        else:
            parts.extend('\t'.join(cell.text for cell in row.cells) for row in part.rows)
    return '\n'.join(parts)


def document_metrics(doc, text):
    return (sum(not char.isspace() for char in text), len(doc.element.xpath('.//w:tbl')),
            len(doc.element.xpath('.//a:blip')))


def chapter_text(chapter_id, include_title=False):
    file = chapter_file(chapter_id)
    return document_text(Document(file), include_title) if file.exists() else ''


def summary_cache():
    file = workspace_file(WORK / 'chapter_summaries.json')
    if file.exists():
        try:
            data = read_json(file)
            if isinstance(data, dict):
                return file, data
        except ValueError:
            # Only a derived cache. The current Word chapters remain authoritative.
            pass
    return file, {}


def inspect_summary(chapter_id, cache):
    file = chapter_file(chapter_id)
    if not file.exists():
        return None
    with file.open('rb') as stream:
        digest = sha256()
        for chunk in iter(lambda: stream.read(1024**2), b''):
            digest.update(chunk)
        fingerprint = digest.hexdigest()
        existing = cache.get(chapter_id)
        if isinstance(existing, dict) and existing.get('sha256') == fingerprint:
            return existing
        stream.seek(0)
        return summarize_document(Document(stream), fingerprint)


def summarize_document(doc, fingerprint):
    paras = doc.paragraphs
    if paras and heading_level(paras[0]):
        paras = paras[1:]
    headings = [p.text.strip() for p in paras if heading_level(p) and p.text.strip()]
    first = next((p.text.strip() for p in paras if not heading_level(p) and p.text.strip()), '')
    words, tables, images = document_metrics(doc, document_text(doc))
    return dict(sha256=fingerprint, words=words, tables=tables, images=images,
                headings=headings, firstParagraph=first[:120])


def write_summaries(file, old, new):
    if old != new:
        write_bytes(file, json.dumps(new, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))


def refresh_chapter_summary(chapter_id):
    file, old = summary_cache()
    summary = inspect_summary(chapter_id, old)
    if summary:
        write_summaries(file, old, {**old, chapter_id: summary})


def book_summaries(book):
    file, old = summary_cache()
    # After an editor save, cancellation or undo, trust only summaries matching
    # the bytes the host just synchronized; never resurrect removed chapters.
    current = {}
    for chapter in book['chapters']:
        chapter_id = chapter['id']
        summary = inspect_summary(chapter_id, old)
        if summary:
            current[chapter_id] = summary
    write_summaries(file, old, current)
    return current


def write_outline(book, updates):
    if not isinstance(updates, list):
        raise ValueError('目录须为章节数组或含 chapters 的对象')
    old = {chapter['id']: chapter for chapter in book['chapters']}
    chapters = []
    previous_level = 0
    for value in updates:
        if not isinstance(value, dict) or not isinstance(value.get('title'), str) or not value['title'].strip():
            raise ValueError('每章须填写标题')
        level = value.get('level', 1)
        if type(level) is not int:
            raise ValueError('章节层级须为整数')
        raw_id = value.get('id')
        if raw_id is not None and not isinstance(raw_id, str):
            raise ValueError('章节 ID 须为字符串')
        original = old.get(raw_id)
        chapter = dict(original or {'id': str(uuid4()), 'mode': 'ai_free', 'strength': 'moderate', 'reference': ''})
        previous_level = max(1, min(6, level, previous_level + 1))
        chapter.update(title=value['title'].strip(), level=previous_level)
        for key, valid in [('targetWords', lambda n: type(n) is int and n > 0), ('guidance', lambda s: isinstance(s, str))]:
            if key in value:
                if not valid(value[key]):
                    raise ValueError(f'{key} 须为正整数或符合字段约定的字符串')
                chapter[key] = value[key]
        if any(existing['id'] == chapter['id'] for existing in chapters):
            raise ValueError('目录中存在重复章节 ID')
        chapters.append(chapter)
    if any(c['mode'] == 'manual' and not any(new['id'] == c['id'] for new in chapters) for c in old.values()):
        raise ValueError('不可移除 manual 手写锁定章')
    book['chapters'] = chapters
    write_book(book)
    return {'chapters': chapters}


def text_groups(paragraph):
    """Adjacent ordinary text nodes; Never replace across drawings, field codes, links or breaks."""
    group = []
    for element in paragraph._p:
        if element.tag == qn('w:pPr'):
            continue
        for child in (element if element.tag == qn('w:r') else [element]):
            if child.tag == qn('w:rPr'):
                continue
            if child.tag == qn('w:t'):
                group.append(child)
            elif group:
                yield group
                group = []
    if group:
        yield group


def patch_chapter(file, find, replacement):
    if not find or any(char in find + replacement for char in '\r\n\t'):
        raise ValueError('局部替换须查找非空的单段文本，不允许换行或制表符')
    doc = Document(file)
    matches = []
    count = 0
    pattern = re.compile('(?=' + re.escape(find) + ')')
    for paragraph in doc.paragraphs:
        count += sum(1 for _ in pattern.finditer(paragraph.text))
        for nodes in text_groups(paragraph):
            text = ''.join(node.text or '' for node in nodes)
            matches.extend((nodes, m.start()) for m in pattern.finditer(text))
    if count != 1 or len(matches) != 1:
        raise ValueError('未找到唯一可替换的正文匹配；请缩小范围，不要跨图、链接或段落')
    nodes, start = matches[0]
    end, offset, pending = start + len(find), 0, replacement
    for node in nodes:
        text = node.text or ''
        stop = offset + len(text)
        if offset < end and stop > start:
            node.text = text[:max(0, start - offset)] + pending + text[min(len(text), end - offset):]
            node.set(qn('xml:space'), 'preserve')
            pending = ''
        offset = stop
    write_bytes(file, save_doc(doc))
    return {'replaced': 1}


def insert_diagram(args, chapter, file):
    source = workspace_file(args.html)
    if source.suffix.lower() != '.html' or not source.is_relative_to(WORK / 'diagrams') or source.stat().st_size > 500 * 1024:
        raise ValueError('图稿须为 work/diagrams/ 内不超过 500 KB 的 HTML')
    width_mm = args.width_mm
    if not isfinite(width_mm) or not 1 <= width_mm <= 300:
        raise ValueError('图片宽度须为 1 至 300 mm')
    caption = args.caption.strip()
    if len(caption) > 240 or '\n' in caption or '\r' in caption:
        raise ValueError('图注须为不超过 240 字的单行文本')
    env = json.loads((ROOT / 'inputs' / 'env.json').read_text(encoding='utf-8-sig'))
    bridge = urlsplit(env.get('diagramBridgeUrl') or '')
    if (bridge.scheme != 'http' or bridge.hostname != '127.0.0.1' or not bridge.port or bridge.username or bridge.password
            or bridge.path not in ('', '/') or bridge.query or bridge.fragment):
        raise ValueError('工程图转图桥未启动，请在当前共编回合中重试')
    payload = json.dumps({'html': source.read_text(encoding='utf-8-sig'), 'width': 1100}, ensure_ascii=False).encode('utf-8')
    request = Request(f'http://127.0.0.1:{bridge.port}/render-diagram', data=payload, headers={'Content-Type': 'application/json'})
    try:
        with build_opener(ProxyHandler({})).open(request, timeout=20) as response:
            data = response.read(32 * 1024**2 + 1)
            if len(data) > 32 * 1024**2:
                raise ValueError('转图结果过大，请简化图稿')
            result = json.loads(data)
    except HTTPError as error:
        with error:
            try:
                message = json.loads(error.read(8192)).get('error')
            except (ValueError, AttributeError):
                message = None
        raise ValueError(message or '工程图渲染失败') from None
    except URLError:
        raise ValueError('无法连接本轮工程图转图桥') from None
    if not isinstance(result, dict) or result.get('ok') is not True:
        raise ValueError('工程图转图桥返回无效结果')
    png = base64.b64decode(result.get('pngBase64', ''), validate=True)
    if len(png) < 24 or png[:8] != b'\x89PNG\r\n\x1a\n' or png[12:16] != b'IHDR':
        raise ValueError('转图结果不是有效的 PNG')
    width, height = [int.from_bytes(png[i:i+4], 'big') for i in (16, 20)]
    if not width or not height or width > 4800 or height > 9600 or (width, height) != (result.get('width'), result.get('height')):
        raise ValueError('转图结果尺寸异常')
    doc = Document(file) if file.exists() else Document(BytesIO(export_word({'chapter': {**chapter, 'text': ''}})))
    section = doc.sections[-1]
    usable_width = (section.page_width - section.left_margin - section.right_margin) / 36000
    usable_height = (section.page_height - section.top_margin - section.bottom_margin) / 36000 - (14 if caption else 6)
    width_mm = min(width_mm, usable_width, usable_height * width / height)
    if width_mm <= 0:
        raise ValueError('本章页面没有足够的插图空间')
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.add_run().add_picture(BytesIO(png), width=Mm(width_mm))
    if caption:
        paragraph.paragraph_format.keep_with_next = True
        label = doc.add_paragraph()
        label.alignment = WD_ALIGN_PARAGRAPH.CENTER
        label.add_run(caption).bold = True
    preview = source.with_suffix('.png')
    write_bytes(preview, png)
    write_bytes(file, save_doc(doc))
    return {'ok': True, 'chapter_id': args.id, 'png_path': preview.relative_to(ROOT).as_posix(), 'caption': caption}


def normalized(text):
    return ''.join(ch for ch in normalize('NFKC', text) if not ch.isspace() and not category(ch).startswith('P'))


def audit_excerpts():
    audit = workspace_file(WORK / 'excerpt-audit.jsonl')
    if not audit.exists():
        return []
    import doc_tools
    env = json.loads((ROOT / 'inputs' / 'env.json').read_text(encoding='utf-8'))
    remote = doc_tools.remote_client(env['kbBaseUrl']) if env.get('kbMode') == 'remote' and env.get('kbBaseUrl') else None
    index = Path(env.get('docIndexRoot') or 'D:/doc-index').resolve()
    pairs = dict.fromkeys((r['doc_id'], r.get('keyword', '')) for line in audit.read_text(encoding='utf-8').splitlines()
                          if line.strip() for r in [json.loads(line)])
    excerpts = []
    for key, keyword in pairs:
        info = doc_tools.execute('info', {'doc_id': key}, index, remote)
        if info.get('doc_id') != key or (info.get('doc_type') or info.get('category')) not in ('标书方案', '技术资料'):
            continue
        if remote:
            result = remote(f'files/{key}/excerpt', query={'keyword': keyword, 'max_chars': 12000})
            if result.get('doc_id', key) == key:
                excerpts.append(result.get('text') or '')
        else:
            snippets = [row['text'] for row in info.get('evidence', []) if isinstance(row, dict) and isinstance(row.get('text'), str)]
            start = next((i for i, text in enumerate(snippets) if keyword in text), 0)
            excerpts.append('\n'.join(snippets[start:])[:12000])
    return excerpts


def _positive_int(value):
    return value if type(value) is int and value > 0 else None


def _round_half_up(value):
    return int(value + 0.5)


def compute_page_budget(preferences):
    prefs = preferences if isinstance(preferences, dict) else {}
    max_pages = _positive_int(prefs.get('maxPages'))
    pref_target = _positive_int(prefs.get('targetPages'))
    if max_pages is not None:
        if max_pages >= 100:
            min_pages = max(max_pages - 100, _round_half_up(max_pages * 0.8))
            safe_target = max_pages - min(45, max(8, _round_half_up(max_pages * 0.08)))
        elif max_pages >= 10:
            min_pages = max(max_pages - 10, _round_half_up(max_pages * 0.8))
            safe_target = max_pages - max(3, _round_half_up(max_pages * 0.06))
        else:
            min_pages = max(1, _round_half_up(max_pages * 0.8))
            safe_target = max(min_pages, max_pages - 1) if max_pages > 1 else 1
        safe_target = max(min_pages, min(max_pages, safe_target))
        if pref_target is not None:
            target_pages = min(pref_target, max_pages)
            min_pages = min(min_pages, target_pages)
        else:
            target_pages = safe_target
    else:
        target_pages = pref_target if pref_target is not None else 200
        min_pages = max(1, _round_half_up(target_pages * 0.8))
    return {
        'minPages': min_pages,
        'targetPages': target_pages,
        'maxPages': max_pages,
        'targetTotalWords': target_pages * 500,
    }


def estimate_pages(total_words, total_tables, total_images):
    return round(total_words / 580 + total_tables * 0.35 + total_images * 0.45, 1)


def content_issues(book, chapter, body):
    text = chapter['title'] + '\n' + body
    placeholders = list(dict.fromkeys(PLACEHOLDERS.findall(text)))
    hits = []
    if book.get('blind') or book.get('strictBlind'):
        haystack = normalized(text)
        hits = [word for word in book.get('blindKeywords') or []
                if isinstance(word, str) and (needle := normalized(word)) and needle in haystack]
    return placeholders, hits


def draft_chapters(book, ids, *, leaf_only=False):
    chapters = book['chapters']
    if ids is not None:
        selected = [value.strip() for value in ids.split(',')]
        if not all(ID.fullmatch(value) for value in selected) or len(set(selected)) != len(selected):
            raise ValueError('--ids 须为不重复的有效章节 ID，以逗号分隔')
        wanted = set(selected)
        unknown = wanted - {chapter['id'] for chapter in chapters}
        if unknown:
            raise ValueError('当前目录中未找到章节：' + ', '.join(sorted(unknown)))
        return [chapter for chapter in chapters if chapter['id'] in wanted]
    if leaf_only:
        return [chapter for i, chapter in enumerate(chapters) if chapter['mode'] != 'manual' and
                (i + 1 == len(chapters) or chapters[i + 1]['level'] <= chapter['level'])]
    return chapters


def read_draft(chapter_id):
    if not isinstance(chapter_id, str) or not ID.fullmatch(chapter_id):
        raise ValueError('章节 ID 无效')
    directory = WORK / 'drafts'
    file = directory / (chapter_id + '.md')
    for entry in (directory, file):
        if entry.is_symlink() or getattr(entry, 'is_junction', lambda: False)():
            raise ValueError('草稿须是 work/drafts/ 内无符号链接的普通文件')
    file = workspace_file(file)
    try:
        return file.read_text(encoding='utf-8-sig')
    except FileNotFoundError:
        return ''


def check_drafts(book, ids):
    rows = []
    for chapter in draft_chapters(book, ids, leaf_only=True):
        draft = read_draft(chapter['id'])
        actual = tables = 0
        body = ''
        if draft.strip():
            # Use exactly the visible text and tables of the Word renderer without saving a file.
            doc = Document()
            add_chapter_body(doc, {**chapter, 'text': draft})
            body = document_text(doc, include_title=True)
            actual, tables, _ = document_metrics(doc, body)
        target = _positive_int(chapter.get('targetWords')) or 0
        placeholders, hits = content_issues(book, chapter, body)
        if not body.strip():
            status = 'missing'
        elif target and actual < max(600, round(target * 0.85)):
            status = 'under'
        elif placeholders or hits:
            status = 'needs_fix'
        else:
            status = 'ok'
        rows.append(dict(id=chapter['id'], title=chapter['title'], actualWords=actual, targetWords=target,
                         tables=tables, status=status, placeholders=placeholders, blindLeaks=hits))
    total_words = sum(row['actualWords'] for row in rows)
    total_tables = sum(row['tables'] for row in rows)
    return dict(chapters=rows, totalChapters=len(rows), okCount=sum(row['status'] == 'ok' for row in rows),
                underIds=[row['id'] for row in rows if row['status'] == 'under'],
                missingIds=[row['id'] for row in rows if row['status'] == 'missing'],
                fixIds=[row['id'] for row in rows if row['status'] == 'needs_fix'],
                totalWords=total_words, totalTables=total_tables, estimatedPages=estimate_pages(total_words, total_tables, 0))


def write_chapter(book, chapter, text, *, skip_empty=False):
    file = chapter_file(chapter['id'])
    request = {'chapter': {**chapter, 'text': text}}
    if book.get('stylePreset') and book.get('paper'):
        request.update(style=book['stylePreset'], paper=book['paper'])
    data = export_word(request)
    summary = summarize_document(Document(BytesIO(data)), sha256(data).hexdigest())
    if skip_empty and not summary['words']:
        return file, None
    write_bytes(file, data)
    return file, summary


def commit_drafts(book, ids):
    selected = draft_chapters(book, ids)
    cache_file, old = summary_cache()
    summaries = dict(old)
    committed, skipped, failed = [], [], []
    for chapter in selected:
        cid = chapter['id']
        if chapter['mode'] == 'manual':
            skipped.append(cid)
            continue
        try:
            text = read_draft(cid)
            summary = write_chapter(book, chapter, text, skip_empty=True)[1] if text.strip() else None
            if summary is None:
                skipped.append(cid)
            else:
                summaries[cid] = summary
                committed.append(cid)
        except Exception as error:
            failed.append({'id': cid, 'error': str(error) or type(error).__name__})
    write_summaries(cache_file, old, summaries)
    return dict(committed=committed, skipped=skipped, failed=failed)


def check(book, excerpts):
    def windows(text):
        return (text[i:i+40] for i in range(len(text) - 39))
    old = {chunk for text in excerpts for chunk in windows(normalized(text))}
    findings = dict(missingChapters=[], placeholders=[], blindLeaks=[], copiedChapters=[], shortChapters=[])
    total_words = 0
    total_tables = 0
    total_images = 0
    for chapter in book['chapters']:
        cid = chapter['id']
        file = chapter_file(cid)
        if file.exists():
            doc = Document(file)
            body = document_text(doc)
            chapter_words, chapter_tables, chapter_images = document_metrics(doc, body)
        else:
            body = ''
            chapter_words = chapter_tables = chapter_images = 0
        total_words += chapter_words
        total_tables += chapter_tables
        total_images += chapter_images
        if not body.strip():
            findings['missingChapters'].append(cid)
        else:
            target_words = chapter.get('targetWords')
            if (chapter.get('mode') != 'manual' and chapter_words > 0
                    and type(target_words) is int and target_words > 0 and chapter_words < target_words * 0.8):
                findings['shortChapters'].append({
                    'id': cid,
                    'title': chapter['title'],
                    'words': chapter_words,
                    'targetWords': target_words,
                })
        placeholders, hits = content_issues(book, chapter, body)
        if placeholders:
            findings['placeholders'].append({'id': cid, 'matches': placeholders})
        if hits:
            findings['blindLeaks'].append({'id': cid, 'matches': hits})
        if old and any(chunk in old for chunk in windows(normalized(body))):
            findings['copiedChapters'].append(cid)
    budget = compute_page_budget(book.get('preferences'))
    estimated = estimate_pages(total_words, total_tables, total_images)
    if budget['maxPages'] is not None and estimated > budget['maxPages']:
        page_status = 'over'
    elif estimated < budget['minPages']:
        page_status = 'under'
    else:
        page_status = 'ok'
    findings['pageSummary'] = {
        'estimatedPages': estimated,
        'minPages': budget['minPages'],
        'targetPages': budget['targetPages'],
        'maxPages': budget['maxPages'],
        'status': page_status,
    }
    return findings


def execute(args):
    if args.command in ('save-bible', 'read-bible'):
        bible = workspace_file(WORK / 'project_bible.md')
        if args.command == 'read-bible':
            exists = bible.exists()
            return {'ok': True, 'exists': exists, 'text': bible.read_text(encoding='utf-8-sig') if exists else ''}
        text = workspace_file(args.file).read_text(encoding='utf-8-sig')
        if not text.strip():
            raise ValueError('项目设定集不能为空')
        write_bytes(bible, text.encode('utf-8'))
        return {'ok': True, 'path': bible.relative_to(ROOT).as_posix(), 'chars': len(text)}
    book = read_json(BOOK)
    if args.command in ('status', 'summaries'):
        summaries = book_summaries(book)
        if args.command == 'summaries':
            return {'chapters': [{**{key: chapter[key] for key in ('id', 'title')},
                                  **{key: value for key, value in summaries[chapter['id']].items() if key != 'sha256'}}
                                 for chapter in book['chapters'] if chapter['id'] in summaries]}
        total_words = sum(summaries.get(chapter['id'], {}).get('words', 0) for chapter in book['chapters'])
        total_tables = sum(summaries.get(chapter['id'], {}).get('tables', 0) for chapter in book['chapters'])
        total_images = sum(summaries.get(chapter['id'], {}).get('images', 0) for chapter in book['chapters'])
        return {'chapters': [{**{key: chapter[key] for key in ('id', 'title', 'level', 'mode')},
                              'targetWords': chapter.get('targetWords', 0), 'guidance': chapter.get('guidance', ''),
                              **{key: summaries.get(chapter['id'], {}).get(key, 0) for key in ('words', 'tables', 'images')}}
                             for chapter in book['chapters']],
                'totalWords': total_words, 'totalTables': total_tables, 'totalImages': total_images,
                'estimatedPages': estimate_pages(total_words, total_tables, total_images),
                'pageBudget': compute_page_budget(book.get('preferences')),
                'hasBible': workspace_file(WORK / 'project_bible.md').is_file(),
                'blind': bool(book.get('blind')), 'strictBlind': bool(book.get('strictBlind')),
                'clauseCount': len(book['clauses']), 'preferences': book.get('preferences', {})}
    if args.command == 'check':
        excerpts = json.load(sys.stdin) if args.excerpts_stdin else audit_excerpts()
        return check(book, excerpts)
    if args.command == 'check-drafts':
        return check_drafts(book, args.ids)
    if args.command == 'commit-drafts':
        return commit_drafts(book, args.ids)
    if args.command in ('save-clauses', 'write-outline'):
        data = json.load(sys.stdin) if args.file in (None, '-') else read_json(args.file)
        if args.command == 'write-outline':
            return write_outline(book, data.get('chapters') if isinstance(data, dict) else data)
        clauses = data.get('clauses') if isinstance(data, dict) else data
        if not isinstance(clauses, list) or any(not isinstance(c, dict) or
                any(not isinstance(c.get(k), str) for k in ('title', 'quote', 'detail')) for c in clauses):
            raise ValueError('条款须为含 title、quote、detail 的对象数组')
        analysis = data.get('analysis') if isinstance(data, dict) else None
        if analysis is None:
            analysis = '\n\n'.join(c['title'] + '：' + c['detail'] + '\n原文：' + c['quote'] for c in clauses)
        if not isinstance(analysis, str):
            raise ValueError('analysis 须为文本')
        book.update(clauses=clauses, analysis=analysis)
        write_book(book)
        return {'clauseCount': len(clauses)}
    chapter = chapter_for(book, args.id, editable=args.command != 'read')
    if args.command == 'read':
        return {'id': args.id, 'text': chapter_text(args.id, include_title=True)}
    if args.command == 'write-chapter':
        text = workspace_file(args.file).read_text(encoding='utf-8-sig')
        cache_file, old = summary_cache()
        file, summary = write_chapter(book, chapter, text)
        write_summaries(cache_file, old, {**old, args.id: summary})
        return {'id': args.id, 'path': file.relative_to(WORK).as_posix()}
    file = chapter_file(args.id)
    if args.command == 'insert-diagram':
        result = insert_diagram(args, chapter, file)
        refresh_chapter_summary(args.id)
        return result
    if not file.exists():
        raise ValueError('章节尚无文档，请先写入正文')
    if args.command == 'format':
        from paragraphFormat import apply_paragraph_rules, load_rules
        doc = Document(file)
        result = apply_paragraph_rules(doc, load_rules(args.rules, workspace_file))
        if not result['matched']:
            return result
        write_bytes(file, save_doc(doc))
    else:
        result = patch_chapter(file, args.find, args.replace)
    refresh_chapter_summary(args.id)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace-root', help=argparse.SUPPRESS)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('status')
    commands.add_parser('summaries')
    commands.add_parser('read-bible')
    commands.add_parser('save-bible').add_argument('--file', required=True)
    commands.add_parser('check').add_argument('--excerpts-stdin', action='store_true')
    for command in ('check-drafts', 'commit-drafts'):
        commands.add_parser(command).add_argument('--ids', help='逗号分隔的章节 ID')
    formatting = commands.add_parser('format')
    formatting.add_argument('--id', required=True)
    formatting.add_argument('--rules', required=True, help='JSON 规则数组或 work/ 内的 JSON 文件')
    diagram = commands.add_parser('insert-diagram')
    diagram.add_argument('--id', required=True)
    diagram.add_argument('--html', required=True)
    diagram.add_argument('--caption', default='')
    diagram.add_argument('--width-mm', type=float, default=150)
    for command in ('save-clauses', 'write-outline', 'write-chapter', 'read', 'patch-chapter'):
        options = commands.add_parser(command)
        if command in ('save-clauses', 'write-outline', 'write-chapter'):
            options.add_argument('--file', required=command == 'write-chapter')
        if command in ('write-chapter', 'read', 'patch-chapter'):
            options.add_argument('--id', required=True)
        if command == 'patch-chapter':
            options.add_argument('--find', required=True)
            options.add_argument('--replace', required=True)
    try:
        args = parser.parse_args()
        if args.workspace_root:
            if args.command != 'check' or not args.excerpts_stdin:
                raise ValueError('显式工作区只用于宿主只读快检')
            ROOT = Path(args.workspace_root).resolve(strict=True)
            WORK, CHAPTERS, BOOK = ROOT / 'work', ROOT / 'work/chapters', ROOT / 'work/book.json'
        print(json.dumps(execute(args), ensure_ascii=False, separators=(',', ':')))
    except (ValueError, KeyError, OSError) as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=False, separators=(',', ':')))
        sys.exit(1)
