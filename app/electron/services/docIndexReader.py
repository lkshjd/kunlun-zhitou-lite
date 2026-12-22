"""Run from doc-index/app. Only use the installed reader and its read-only connection."""
import base64
import json
import re
import sys
from collections import Counter
from contextlib import ExitStack, closing, redirect_stdout
from pathlib import Path, PureWindowsPath
from shutil import rmtree
from subprocess import SubprocessError
from tempfile import mkdtemp
from types import SimpleNamespace


def path_metadata(path, root):
    relative = PureWindowsPath(str(path).removeprefix('\\\\?\\')).relative_to(root)
    if not relative.name or '..' in relative.parts:
        raise ValueError('invalid source path')
    return dict(file_name=relative.name, relative_path=relative.as_posix())


def browse_dir(db, args):
    from catalog import PRIORITY, STORED_ROOT

    prefix = args.get('prefix', '')
    limit = args.get('limit', 100)
    if not isinstance(prefix, str) or len(prefix) > 2048 or re.search(r'[\x00-\x1f:*?"<>|]', prefix):
        raise ValueError('目录须为索引内的相对路径')
    prefix = prefix.replace('\\', '/')
    if prefix.startswith('/') or '//' in prefix:
        raise ValueError('目录须为索引内的相对路径')
    prefix = prefix.removesuffix('/')
    if prefix and any(not part.rstrip(' .') for part in prefix.split('/')):
        raise ValueError('目录须为索引内的相对路径')
    if type(limit) is not int or not 1 <= limit <= 1000:
        raise ValueError('条数须为 1 至 1000')
    stored = STORED_ROOT + (prefix.replace('/', '\\') + '\\' if prefix else '')
    # Select paths from the table underlying source_file. For narrow prefixes,
    # +present keeps SQLite from preferring a full scan of the status index.
    # At the root, a sequential scan is cheaper for descendant counts.
    file_table = 'file' if prefix else 'file NOT INDEXED'
    params = dict(start=len(stored) + 1, low=stored, high=stored[:-1] + ']', limit=limit)
    dirs = db.execute(f"""
        WITH children AS (
            SELECT substr(path,:start) AS suffix FROM {file_table}
            WHERE path >= :low AND path < :high AND +present=1
        )
        SELECT substr(suffix,1,instr(suffix,char(92))-1) AS name, count(*) AS file_count
        FROM children WHERE instr(suffix,char(92)) > 0
        GROUP BY name COLLATE NOCASE
        ORDER BY name COLLATE NOCASE, name LIMIT :limit
    """, params)
    files = db.execute(f"""
        WITH local_files AS MATERIALIZED (
            SELECT id FROM {file_table} WHERE path >= :low AND path < :high AND +present=1
                AND instr(substr(path,:start),char(92)) = 0
        ), copies AS (
            SELECT identity, path, kind,
                   row_number() OVER (PARTITION BY identity ORDER BY {PRIORITY},length(path),s.id) AS rank
            FROM local_files f CROSS JOIN source_file s ON s.id=f.id
        )
        SELECT d.id AS doc_id, d.doc_type, d.subject_hint AS subject, d.expiry_date, d.brief,
               CASE WHEN s.kind='image' THEN 1 ELSE d.pages END AS page_count,
               s.path, s.kind
        FROM copies s JOIN document d ON d.identity=s.identity
        WHERE s.rank = 1
        ORDER BY s.path COLLATE NOCASE, s.path LIMIT :limit
    """, params)
    items = []
    for row in files:
        item = dict(row)
        item.update(path_metadata(item.pop('path'), STORED_ROOT))
        items.append(item)
    return dict(dirs=[dict(name=name, path=f'{prefix}/{name}' if prefix else name, file_count=count)
                      for name, count in dirs],
                files=items)


def tree(db, args):
    from catalog import PRIORITY, actual_path
    from store import METADATA_SQL, SEARCHABLE_SQL

    where = [f'd.status IN {SEARCHABLE_SQL}']
    values = []
    # A deadline is a library-wide query, including non-credit material.
    if args.get('expiryBefore'):
        where.append("length(d.expiry_date) IN (7,10) AND d.expiry_date <= ?")
        values.append(args['expiryBefore'])
    elif args['view'] == 'solution':
        where.append("d.doc_type='标书方案'")
    elif not args.get('type'):
        where.append("coalesce(d.doc_type,'其他') != '标书方案'")
    if args.get('type'):
        where.append("coalesce(nullif(d.doc_type,''),'其他')=?")
        values.append(args['type'])
    if args.get('subject'):
        where.append("coalesce(nullif(trim(d.subject_hint),''),'未标注主体')=?")
        values.append(args['subject'])
    if args.get('minPages', 1) > 1:
        where.append('d.pages>=?')
        values.append(args['minPages'])
    # source_file is a view with a computed identity. A correlated subquery per
    # document scans the entire disk catalogue 85k times. Scan the view once.
    rows = db.execute(f"""
        WITH candidates AS (
          SELECT identity,kind,path,row_number() OVER (
            PARTITION BY identity ORDER BY {PRIORITY},length(path),id) AS rank
          FROM source_file
        )
        SELECT d.id, d.doc_type, d.subject_hint, d.pages, d.expiry_date, c.kind, c.path
        FROM candidates c JOIN document d ON c.identity=d.identity
        WHERE c.rank=1 AND {' AND '.join(where)}
        ORDER BY {'d.expiry_date,' if args.get('expiryBefore') else ''} d.id DESC
    """, values)
    groups = Counter()
    items = []
    total = 0
    for doc_id, category, subject, pages, expiry, kind, sample_path in rows:
        pages = 1 if kind == 'image' else pages
        if not kind or (args.get('minPages') and (pages or 0) < args['minPages']):
            continue
        name = ((subject or '').strip() or '未标注主体') if args.get('type') else (category or '其他')
        groups[name] += 1
        if args['offset'] <= total < args['offset'] + args['limit']:
            item = dict(db.execute(f"""
                SELECT id AS doc_id,doc_type,subject_hint AS subject,brief,expiry_date,
                    CASE WHEN lower(trim(coalesce(date_source,''))) NOT IN {METADATA_SQL}
                         THEN embedded_date END AS doc_date
                FROM document d WHERE id=?""", (doc_id,)).fetchone())
            item['page_count'] = pages
            item['sample_path'] = actual_path(sample_path)
            items.append(item)
        total += 1
    return dict(groups=[dict(name=k, count=v) for k, v in groups.most_common()], items=items, total=total)


class PageBoundsError(ValueError):
    def __init__(self, page, total):
        super().__init__(f'第 {page} 页超出总页数 {total}，有效范围为 1..{total}' if total
                         else '文档没有可渲染的页面（总页数 0）')


def preview(db, args, temp):
    sheet = args.command == 'sheet'
    if sheet:
        match = re.fullmatch(r'(\d{1,8})(?:-(\d{1,8}))?', str(args.pages))
        if not match:
            raise ValueError('页码范围格式应为 1-8')
        first, last = int(match[1]), int(match[2] or match[1])
    else:
        first = last = args.page
    if type(first) is not int or not 1 <= first <= last:
        raise ValueError('页码必须为正整数，起始页不得超过末页')

    image, _, doc_id, actual_first, actual_last, total = render_source(
        db, args.doc_id, first, last, temp, sheet=sheet, edge=430 if sheet else 3600)
    dest = Path(temp) / 'preview.png'
    with image:
        image.save(dest, 'PNG')
    result = dict(doc_id=doc_id, path=str(dest), first_page=actual_first, last_page=actual_last)
    if (first, last) != (actual_first, actual_last):
        note = (f'末页已从 {last} 截断为 {actual_last}（总页数 {total}）' if sheet
                else f'单页图片请求第 {first} 页，已改为第 1 页')
        result.update(clamped=True, total_pages=total, note=note)
    return result


def preview_path(result, temp):
    path = Path(result.pop('path')).resolve()
    if path.parent != Path(temp).resolve() or path.suffix.lower() != '.png' or path.stat().st_size > 40 * 1024**2:
        raise ValueError('原件预览路径或大小异常')
    return path


def render_source(db, doc_id, first, last, temp, *, sheet=False, edge=430):
    from catalog import candidate_path
    from docidx import document, sources
    from media import pdf_image, pdf_source, read_image
    from PIL import Image

    row = document(db, doc_id)
    if row is None:
        raise ValueError('找不到该材料编号')
    errors = []
    bounds = None
    for source in sources(db, row['identity']):
        candidate = source['path'], source['size'], source['mtime']
        try:
            if source['kind'] == 'image':
                # A thumbnail copy cannot stand in for a PDF page known to be out of range.
                if bounds is not None:
                    continue
                if sheet and first != 1:
                    raise PageBoundsError(first, 1)
                actual_first = actual_last = total = 1
                image, _ = read_image(candidate_path(*candidate), edge)
            else:
                ext = PureWindowsPath(source['path']).suffix.lower()
                with pdf_source(candidate_path(*candidate), source['kind'], ext, work_dir=temp) as pdf:
                    total = pdf.page_count
                    if first > total:
                        raise PageBoundsError(first, total)
                    actual_first, actual_last = first, min(last, total)
                    if actual_last - first >= 64:
                        raise ValueError('单次缩略图最多支持连续 64 页')
                    if sheet:
                        from media import montage
                        with ExitStack() as tiles:
                            pages = [tiles.enter_context(pdf_image(pdf, p, edge)) for p in range(first, actual_last + 1)]
                            image = montage(pages, min(4, len(pages)))
                    else:
                        image = pdf_image(pdf, first, edge)
            try:
                candidate_path(*candidate)
            except Exception:
                image.close()
                raise
            return image, source['path'], row['id'], actual_first, actual_last, total
        except PageBoundsError as error:
            if source['kind'] != 'image':
                bounds = error
            errors.append(str(error))
        except (OSError, ValueError, RuntimeError, SubprocessError, Image.DecompressionBombError) as error:
            errors.append(str(error))
    if bounds is not None:
        raise bounds
    raise ValueError(errors[0] if errors else '没有可读取的原件')


def batch_sheet(db, items, temp):
    from catalog import STORED_ROOT
    from PIL import Image, ImageDraw, ImageFont

    if not isinstance(items, list) or not items:
        raise ValueError('请至少选择一个候选页')
    total_requested = len(items)
    label_height = 62
    metadata = []
    skipped = []
    path = Path(temp) / 'batch.png'
    with ExitStack() as stack:
        tiles = []
        for item in items[:6]:
            doc_id, page = (item.get('doc_id'), item.get('page')) if isinstance(item, dict) else (None, None)
            try:
                if any(type(value) is not int or value < 1 for value in (doc_id, page)):
                    raise ValueError('材料编号和页码必须为正整数')
                tile, stored_path, _, actual_page, _, _ = render_source(db, doc_id, page, page, temp)
                stack.enter_context(tile)
                location = path_metadata(stored_path, STORED_ROOT)
            except (OSError, ValueError, RuntimeError) as error:
                skipped.append(dict(doc_id=doc_id, page=page, reason=str(error)))
                continue
            tiles.append(tile)
            metadata.append(dict(index=len(tiles), doc_id=doc_id, page=actual_page, **location))
        if not tiles:
            raise ValueError('没有可拼图的候选页：' + '；'.join(
                f"材料 #{item['doc_id']} 第 {item['page']} 页：{item['reason']}" for item in skipped))
        columns = 2 if len(tiles) <= 4 else 3
        rows = (len(tiles) + columns - 1) // columns
        width = 1200 // columns
        for tile in tiles:
            tile.thumbnail((width - 24, 440), Image.Resampling.LANCZOS)
        height = label_height + max(tile.height for tile in tiles)
        with Image.new('RGB', (columns * width, rows * height), 'white') as sheet:
            draw = ImageDraw.Draw(sheet)
            font = ImageFont.load_default(size=46)
            for position, tile in enumerate(tiles):
                x = position % columns * width
                y = position // columns * height
                draw.rectangle((x, y, x + width - 1, y + label_height - 1), fill='#e8edf4')
                draw.text((x + width // 2, y + label_height // 2), f'[{position + 1}]',
                          font=font, anchor='mm', fill='black', stroke_width=1)
                sheet.paste(tile, (x + (width - tile.width) // 2, y + label_height))
            sheet.save(path, 'PNG')
    result = dict(items=metadata, path=str(path), skipped=skipped)
    if total_requested > 6:
        result.update(truncated=True, total_requested=total_requested, note=f'共请求 {total_requested} 项，仅处理前 6 项')
    return result


def run(command, args, scratch):
    import catalog
    import docidx

    # Open a fresh snapshot per request so an external index refresh is visible.
    with closing(catalog.connect(writable=False)) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        if command == 'health':
            db.execute('SELECT id FROM document LIMIT 1').fetchone()
            return dict(available=True, sourceMounted=Path(catalog.ROOT).is_dir())
        if command == 'virtualTree':
            return tree(db, args)
        if command == 'browseDir':
            return browse_dir(db, args)
        if command == 'search':
            result = docidx.search(db, SimpleNamespace(**args))
            if isinstance(result, list):
                for item in result:
                    if isinstance(item, dict) and item.get('sample_path'):
                        item.update(path_metadata(item['sample_path'], catalog.ROOT))
            return result
        if command == 'info':
            result = docidx.info(db, SimpleNamespace(**args))
            first = next(iter(result['copies']), {})
            result.pop('error', None)  # document processing status, not an IPC failure
            result['sample_path'] = first.get('path')
            result['page_count'] = 1 if first.get('kind') == 'image' else result.get('pages')
            return result
        if command not in ('sheet', 'render', 'batchSheet'):
            raise ValueError('不支持此操作')
        if not Path(catalog.ROOT).is_dir():
            raise ValueError('原件盘未挂载，请连接后重试')
        # All preview files live in a disposable directory outside the index.
        scratch.mkdir(exist_ok=True)
        temp = Path(mkdtemp(prefix='render-', dir=scratch))
        try:
            config = docidx.CONFIG
            docidx.CONFIG = dict(config, render_dir=str(temp))
            try:
                if command == 'batchSheet':
                    result = batch_sheet(db, args['items'], str(temp))
                else:
                    result = preview(db, SimpleNamespace(command=command, **args), str(temp))
            finally:
                docidx.CONFIG = config
            image = preview_path(result, str(temp)).read_bytes()
        finally:
            rmtree(temp, ignore_errors=True)
        if not image.startswith(b'\x89PNG\r\n\x1a\n'):
            raise ValueError('原件预览不是 PNG 图片')
        result['data'] = 'data:image/png;base64,' + base64.b64encode(image).decode('ascii')
        return result


def serve(scratch):
    output = sys.stdout
    try:
        for line in sys.stdin:
            request_id = None
            try:
                request = json.loads(line)
                request_id = request['id']
                # Imported readers may print diagnostics. Keep stdout for replies.
                with redirect_stdout(sys.stderr):
                    result = run(request['command'], request['args'], scratch)
                reply = json.dumps({'id': request_id, 'result': result}, ensure_ascii=False, allow_nan=False)
            except Exception as error:
                reply = json.dumps({'id': request_id, 'error': str(error) or type(error).__name__}, ensure_ascii=False)
            print(reply, file=output, flush=True)
    finally:
        rmtree(scratch, ignore_errors=True)


if __name__ == '__main__':
    serve(Path(sys.argv[1]))
