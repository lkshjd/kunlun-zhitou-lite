"""Read-only archive tools. Usage: python -B doc_tools.py COMMAND '[JSON]'."""
import argparse
import base64
from contextlib import closing, redirect_stdout
from calendar import monthrange
from datetime import date
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO
import json
from math import ceil, floor
import os
from pathlib import Path
import re
import sqlite3
import sys
from unicodedata import normalize
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4

# The bundled embeddable Python omits the entry script directory from sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
# Embeddable Python also ignores PYTHONPATH when its ._pth file is active.
packages = os.getenv('KUNLUN_PDF_PACKAGES')
if packages and Path(packages).is_dir():
    sys.path.append(packages)
import docIndexReader as reader

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / 'work'
VIEW_EDGE = 1600
VIEW_REUSE_BYTES = 450 * 1024
PEOPLE_DOCS = {
    '身份证': r'身份证|居民身份',
    '学历': r'学历|学位|毕业证|学信网',
    '职称': r'职称|专业技术.{0,4}(?:资格|职务)|任职资格',
    '注册证': r'注册|执业证|建造师|监理工程师|造价工程师|注册证书',
    '劳动合同': r'劳动合同|聘用合同|劳动协议',
    '社保': r'社保|社会保险|养老保险|参保|缴费证明|五险',
}
PERFORMANCE_DOCS = {
    '中标通知书': r'中标(?:通知|函)|成交通知|中选通知|^中标$',
    '验收': r'验收|竣工证明|完工证明|履约证明|交工证明|接收证书',
    '合同': r'合同|协议书',
}


def folded(text):
    return normalize('NFKC', str(text or '')).casefold()


def compact(text):
    return re.sub(r'[\W_]+', '', folded(text))


def field(fields, *names, contains=None):
    for name in names:
        value = fields.get(folded(name))
        if value:
            return value
    return next((value for name, value in fields.items() if value and contains and re.search(contains, name)), '')


def keywords(args, key):
    values = args.get(key, [])
    if not isinstance(values, list) or any(not isinstance(word, str) for word in values):
        raise ValueError(f'{key} 必须是字符串数组')
    return [folded(word.strip()) for word in values if word.strip()]


def parse_date(value):
    m = re.search(r'(?<!\d)(\d{4})(?:[-./年](\d{1,2})(?:[-./月](\d{1,2}))?)?(?!\d)', folded(value))
    if not m:
        return ''
    try:
        year, month, day = (int(part) if part else None for part in m.groups())
        date(year, month or 1, day or 1)
        if month == 0 or day == 0:
            return ''
        return f'{year:04}' + (f'-{month:02}' if month else '') + (f'-{day:02}' if day else '')
    except ValueError:
        return ''


def expires_before(expiry, as_of):
    # Month/year precision is not evidence of expiry within that same period.
    if re.fullmatch(r'\d{4}(?:[-./年]\d{1,2}(?:[-./月]\d{1,2})?)?[年月日]?', folded(expiry).strip()):
        expiry = parse_date(expiry)
        if len(expiry) == 7:
            expiry += f'-{monthrange(int(expiry[:4]), int(expiry[-2:]))[1]:02}'
        if len(expiry) == 4:
            expiry += '-12-31'
        return bool(expiry and expiry < as_of)
    return False


def amount_in_wan(value, column):
    text = folded(value).replace(',', '')
    match = re.search(r'([+-]?\d+(?:\.\d+)?)\s*(亿元?|万元?|元)?', text)
    if not match:
        return None
    number = Decimal(match[1])
    unit = match[2] or ('元' if '元' in column and '万' not in column and '亿' not in column else
                       '亿' if '亿' in column else '万')
    return number * {'亿': Decimal(10000), '万': Decimal(1), '元': Decimal('0.0001')}[unit[0]]


def performance_amount(fields):
    aliases = ('合同金额', '合同金额(万元)', '合同金额(元)', '备案合同金额(万元)', '监理费(万元)', '合同价', '中标金额', '金额')
    fallback = [key for key in fields if re.search(r'合同.*[金额价]|中标.*金额|监理费', key)]
    for key in dict.fromkeys((*aliases, *fallback)):
        value = fields.get(key, '')
        number = amount_in_wan(value, key)
        if number is not None:
            return value, number
    return '', None


def short_name(name):
    return re.sub(r'\s*\(?(?<!\d)\d{2}(?:0[1-9]|1[0-2])\)?\s*$', '', normalize('NFKC', name)).strip()


def registry_candidates(args, people):
    must, any_of, exclude = (keywords(args, key) for key in ('must', 'any', 'exclude'))
    ids = set(keywords(args, 'ids')) if people else set()
    names = set(keywords(args, 'names')) if people else set()
    preference = args.get('prefer', {}) if people else {}
    if not isinstance(preference, dict):
        raise ValueError('prefer 应为台账列名和关键词数组组成的对象')
    preferred = [(column, keywords(preference, column)) for column in preference]
    if any(not column.strip() or not words for column, words in preferred):
        raise ValueError('prefer 列名和关键词不能为空')
    after = args.get('after') if not people else None
    if after is not None and (not isinstance(after, str) or not re.fullmatch(r'\d{4}(?:-\d{2})?', after) or parse_date(after) != after):
        raise ValueError('after 须为有效年份或 YYYY-MM')
    min_amount = args.get('min_amount') if not people else None
    if min_amount is not None:
        try:
            if type(min_amount) not in (float, int):
                raise InvalidOperation
            min_amount = Decimal(str(min_amount))
            if not min_amount.is_finite():
                raise InvalidOperation
        except InvalidOperation:
            raise ValueError('min_amount 须为数字，单位万元') from None
    registry = json.loads((ROOT / 'inputs' / 'registry.json').read_text(encoding='utf-8-sig'))
    rows = registry['tables']['people' if people else 'performance']
    candidates = []
    for row in rows:
        if ids and folded(row['id']) not in ids:
            continue
        fields = {folded(key).strip(): str(value).strip() for key, value in row['fields'].items() if value is not None}
        text = '\n'.join(map(folded, fields.values()))
        if any(word not in text for word in must) or (any_of and not any(word in text for word in any_of)) or any(word in text for word in exclude):
            continue
        if people:
            raw_name = field(fields, '姓名', '人员姓名', '人员名称')
            name = short_name(raw_name)
            if names and not names.intersection((folded(name), folded(raw_name))):
                continue
            summary = '｜'.join(dict.fromkeys(value for key, value in fields.items()
                                            if value and re.search(r'职称|专业|学历|学位|岗位', key)))[:120]
            item = dict(id=row['id'], name=name, summary=summary)
            if preferred:
                # Sparse registries are common. Keep unrecorded fields separate from contrary evidence.
                matched, unknown, other = [], [], []
                for column, words in preferred:
                    value = fields.get(folded(column.strip()))
                    if not value or value in ('-', '/', '无记录', '待核', '未知'):
                        unknown.append(column)
                    elif any(word in folded(value) for word in words):
                        matched.append(column)
                    else:
                        other.append(column)
                item.update(matched_columns=matched, unknown_columns=unknown, other_columns=other)
            candidates.append((item, (name, raw_name)))
        else:
            name = field(fields, '项目名称', '工程名称', '业绩名称', '合同名称', '项目简称')
            signed = next((d for key in ('签订日期', '合同签订日期', '合同日期', '竣工日期', '开竣工日期',
                                         '完工日期', '验收日期', '中标时间', '盖章日期', '日期', '年份')
                           if (d := parse_date(field(fields, key)))), '')
            amount, number = performance_amount(fields)
            if (after and (not signed or signed[:len(after)] < after)) or (min_amount is not None and (number is None or number < min_amount)):
                continue
            project = field(fields, '项目简称', '项目关键词', '关键词')
            contract = field(fields, '合同号', '合同编号', '合同编码')
            director = short_name(field(fields, '总监', '总监姓名', '总监理工程师', '项目总监'))
            candidates.append((dict(id=row['id'], name=name, amount=amount, date=signed), (name, project, contract, director)))
    return candidates


def candidate_matcher(candidates, people):
    terms = {}
    contracts = {}
    directors = {}
    for i, (_, keys) in enumerate(candidates):
        if people:
            name, _ = keys
            pairs = [(name, 1)]
        else:
            name, aliases, contract, director = keys
            core = re.sub(r'(?:建设工程|工程|项目)?(?:施工)?(?:监理|咨询)(?:服务|合同|项目)*$', '', name)
            pairs = [(name, 3), (core, 2), *((word, 2) for word in re.split(r'[、,，;；|/]+', aliases))]
            if len(contract_term := compact(contract)) >= 3:
                contracts.setdefault(contract_term, []).append(i)
            directors[i] = compact(director)
        for value, score in pairs:
            term = compact(value)
            if len(term) >= (2 if people else 4):
                terms.setdefault(term, {})[i] = max(terms.get(term, {}).get(i, 0), score)
    pattern = re.compile('|'.join(map(re.escape, sorted(terms, key=lambda word: (-len(word), word))))) if terms else None
    contract_pattern = re.compile(r'(?<![a-z\d])(?:' + '|'.join(
        r'[\s_./-]*'.join(map(re.escape, term)) for term in sorted(contracts, key=lambda word: (-len(word), word))
    ) + r')(?![a-z\d])') if contracts else None

    def match(path, subject, brief):
        if pattern is None and contract_pattern is None:
            return '[]'
        ranked = {}
        if people:
            # Ignore names mentioned in document bodies (e.g. colleague names in contracts).
            locations = [(part, 2) for part in re.split(r'[\\/]', path)] + [(subject, 1)]
        else:
            locations = [(part, 4) for part in re.split(r'[\\/]', path)] + [(subject, 2), (brief, 0)]
        haystacks = [(compact(text), weight) for text, weight in locations if text]
        if pattern:
            for text, weight in haystacks:
                for hit in pattern.finditer(text):
                    for i, score in terms[hit[0]].items():
                        ranked[i] = max(ranked.get(i, 0), score + weight)
        if contract_pattern:
            for text, weight in locations:
                for hit in contract_pattern.finditer(folded(text)):
                    for i in contracts[compact(hit[0])]:
                        ranked[i] = max(ranked.get(i, 0), 5 + weight)
        if people:
            # A birth suffix, when present, narrows homonyms rather than matching the wrong employee.
            raw_path = folded(path)
            for i in list(ranked):
                name, raw = candidates[i][1]
                if name == raw:
                    continue
                matching = re.search(re.escape(folded(name)) + r'\s*[（(]?(\d{4})(?!\d)', raw_path)
                if matching and not compact(raw).endswith(matching[1]):
                    del ranked[i]
                elif matching:
                    ranked[i] += 4
        else:
            # A director strengthens a project match but cannot identify a project by themselves.
            for i in ranked:
                if directors[i] and any(directors[i] in text for text, _ in haystacks):
                    ranked[i] += 1
        return json.dumps(list(ranked.items()))
    return match


def doc_category(path, doc_type, people):
    parts = re.split(r'[\\/]', path)
    patterns = PEOPLE_DOCS if people else PERFORMANCE_DOCS
    for text in (parts[-1], *reversed(parts[:-1]), doc_type or ''):
        for name, regex in patterns.items():
            if re.search(regex, text) and not (name == '注册证' and re.search(r'未注册|培训|继续教育', text)):
                return name
    return None


def match_index(index, candidates, people, as_of):
    if not candidates:
        return
    uri = (index / 'documents.sqlite3').as_uri() + '?mode=ro'
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA query_only=ON')
        db.create_function('candidate_matches', 3, candidate_matcher(candidates, people), deterministic=True)
        db.create_function('classify_doc', 2, lambda path, kind: doc_category(path, kind, people), deterministic=True)
        db.create_function('expired', 1, lambda expiry: bool(as_of and expires_before(expiry or '', as_of)), deterministic=True)
        db.create_function('old_path', 1, lambda path: bool(re.search(r'辞职|退休|离职|不用|不常用|作废', path)), deterministic=True)
        docs = db.execute('''
            WITH sources AS MATERIALIZED (
                SELECT s.identity,s.path,s.kind,classify_doc(s.path,NULL) AS path_class
                FROM source_file s
                WHERE NOT old_path(s.path) AND (NOT :people OR
                    (instr(s.path,'人员证件') OR instr(s.path,'人员证书') OR instr(s.path,'人员证照')))
            ), eligible AS MATERIALIZED (
                SELECT d.id AS doc_id,s.path,s.kind,d.pages,d.expiry_date,
                    coalesce(s.path_class,classify_doc(s.path,d.doc_type)) AS category,
                    d.subject_hint,d.brief
                FROM sources s JOIN document d ON d.identity=s.identity
                WHERE coalesce(d.doc_type,'') <> '现场照片' AND (NOT :people OR NOT expired(d.expiry_date))
            )
            SELECT e.*, json_extract(j.value,'$[0]') AS target, json_extract(j.value,'$[1]') AS score
            FROM eligible e JOIN json_each(candidate_matches(e.path,e.subject_hint,e.brief)) j ON e.category IS NOT NULL
        ''', {'people': people})
        found = {}
        for row in docs:
            name = re.split(r'[\\/]', row['path'])[-1]
            pages = 1 if row['kind'] == 'image' else row['pages']
            result = dict(doc_id=row['doc_id'], pages=pages, file=name)
            if people:
                result['expiry'] = row['expiry_date']
            year = max((int(y) for y in re.findall(r'(?<!\d)(20\d{2})(?!\d)', row['path'])), default=0)
            score = (-row['score'], -year, -(pages or 0), len(row['path']), row['path'], row['doc_id'])
            copies = found.setdefault((row['target'], row['category']), {})
            old = copies.get(row['doc_id'])
            if old is None or score < old[0]:
                copies[row['doc_id']] = (score, result)
    for (target, category), docs in found.items():
        candidates[target][0]['docs'][category] = [item for _, item in sorted(docs.values())[:3]]


def match_registry(args, index, people, remote=None):
    as_of = args.get('as_of') if people else None
    if as_of is not None and (not isinstance(as_of, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', as_of) or parse_date(as_of) != as_of):
        raise ValueError('as_of 须为有效的 YYYY-MM-DD')
    default, maximum = (20, 100) if people else (15, 60)
    limit = args.get('limit', default)
    check_docs = args.get('check_docs', True)
    if type(limit) is not int or limit < 1 or type(check_docs) is not bool:
        raise ValueError('limit 须为正整数，check_docs 须为布尔值')
    rows = registry_candidates(args, people)
    categories = PEOPLE_DOCS if people else PERFORMANCE_DOCS
    for item, _ in rows:
        item.update(docs={}, missing=[], doc_score=0)
    note = None
    if check_docs and rows:
        try:
            if remote:
                match_remote(remote, rows, people, as_of)
            else:
                match_index(index, rows, people, as_of)
                for item, _ in rows:
                    item['doc_score'] = len(item['docs'])
                    item['missing'] = [category for category in categories if category not in item['docs']]
        except (sqlite3.Error, OSError, RemoteKbError):
            note = '原件索引不可读；仅返回台账候选，未检查原件齐备度。'
    items = [row for row, _ in rows]
    items.sort(key=lambda item: (len(item.get('matched_columns', [])), -len(item.get('other_columns', [])),
                                 item['doc_score'], item.get('date', '')), reverse=True)
    cap = min(limit, maximum)
    result = dict(total_matched=len(items), items=items[:cap], truncated=len(items) > cap)
    if note:
        result['index_note'] = note
    return result


def renders_directory():
    renders = WORK / 'renders'
    if renders.resolve() != renders:
        raise ValueError('渲染目录必须在工作区')
    renders.mkdir(parents=True, exist_ok=True)
    return renders


def prepare_view(source, target, *, max_edge=VIEW_EDGE, crop=None, reuse_small=False):
    from PIL import Image

    with Image.open(source) as image:
        if reuse_small and max(image.size) <= max_edge and source.stat().st_size <= VIEW_REUSE_BYTES:
            return source
        if crop is not None:
            if not isinstance(crop, list) or len(crop) != 4 or any(type(n) not in (int, float) for n in crop):
                raise ValueError('crop 必须是 4 个 0..1 的坐标')
            x1, y1, x2, y2 = crop
            if not (0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1):
                raise ValueError('crop 必须是 0..1 内的非空矩形')
            w, h = image.size
            image = image.crop((floor(x1 * w), floor(y1 * h), ceil(x2 * w), ceil(y2 * h)))
        image.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        if 'A' in image.getbands() or 'transparency' in image.info:
            rgba = image.convert('RGBA')
            rgb = Image.new('RGB', image.size, 'white')
            rgb.paste(rgba, mask=rgba.getchannel('A'))
        else:
            rgb = image.convert('RGB')
        with target.open('xb') as output:
            rgb.save(output, 'JPEG', quality=82, optimize=True)
    return target


def view_prep(args):
    from PIL import Image

    relative = Path(args['path'])
    source = (WORK / relative).resolve(strict=True)
    if relative.anchor or WORK.resolve() != WORK or not source.is_relative_to(WORK) or not source.is_file():
        raise ValueError('path 必须指向 work 内的图片文件')
    max_edge = args.get('max_edge', VIEW_EDGE)
    if type(max_edge) is not int or max_edge < 1:
        raise ValueError('max_edge 必须为正整数')
    target = prepare_view(source, renders_directory() / (uuid4().hex + '.view.jpg'),
                          max_edge=min(max_edge, 2400), crop=args.get('crop'))
    with Image.open(target) as image:
        return dict(path=target.relative_to(WORK).as_posix(), width=image.width, height=image.height,
                    bytes=target.stat().st_size)


def sql(args, index):
    statement = args['query']
    limit = min(1000, max(1, int(args.get('limit', 100))))
    if statement.strip().split(None, 1)[0].upper() not in ('SELECT', 'WITH'):
        raise ValueError('SQL 只接受单条 SELECT 或 WITH 查询')
    with closing(sqlite3.connect((index / 'documents.sqlite3').as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA query_only=ON')
        db.set_authorizer(lambda action, first, second, *_: sqlite3.SQLITE_OK
                          if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_RECURSIVE)
                          or (action == sqlite3.SQLITE_FUNCTION and second != 'load_extension')
                          else sqlite3.SQLITE_DENY)
        rows = db.execute(statement, args.get('params', [])).fetchmany(limit + 1)
        result = {'rows': [dict(row) for row in rows[:limit]], 'truncated': len(rows) > limit}
        if result['truncated']:
            result['hint'] = f'结果已按 limit={limit} 截断，可收窄 WHERE 或调整 limit。'
        return result


def positive(value, label):
    if type(value) is not int or value < 1:
        raise ValueError(f'{label} 必须为正整数')
    return value


def append_audit(name, row):
    audit = WORK / name
    if audit.resolve() != audit or (audit.exists() and (not audit.is_file() or audit.stat().st_nlink != 1)):
        raise ValueError('审计记录必须是工作区内的普通文件')
    WORK.mkdir(exist_ok=True)
    with audit.open('a', encoding='utf-8') as log:
        log.write(json.dumps(row, ensure_ascii=False) + '\n')


def excerpt(args, index, remote=None):
    doc_id = args.get('doc_id')
    if type(doc_id) is not int or doc_id < 1:
        raise ValueError('doc_id 必须为正整数')
    keyword = args.get('keyword', '')
    size = args.get('max_chars', 4000)
    if not isinstance(keyword, str) or len(keyword) > 128 or type(size) is not int or not 1 <= size <= 12000:
        raise ValueError('keyword 最多 128 字，max_chars 须在 1..12000')
    item = execute('info', {'doc_id': doc_id}, index, remote)
    if (item.get('doc_type') or item.get('category')) not in ('标书方案', '技术资料'):
        raise ValueError('仅可摘录历史标书方案')
    label = item.get('subject') or f'历史方案 {doc_id}'
    if remote:
        result = remote(f'files/{doc_id}/excerpt', query={'keyword': keyword, 'max_chars': size})
        if result.get('doc_id', doc_id) != doc_id:
            raise RemoteKbError('企业知识库摘录编号与请求不一致')
        text = (result.get('text') or '')[:size]
        label = result.get('label') or label
    else:
        snippets = [row['text'] for row in item.get('evidence', [])
                    if isinstance(row, dict) and isinstance(row.get('text'), str) and row['text'].strip()]
        first = next((i for i, text in enumerate(snippets) if keyword in text), 0)
        text = '\n'.join(snippets[first:])[:size]
    if text:
        append_audit('excerpt-audit.jsonl', dict(doc_id=doc_id, keyword=keyword))
    return dict(doc_id=doc_id, label=label, text=text)


class RemoteKbError(Exception):
    pass


def remote_client(base):
    url = urlsplit(base)
    if url.scheme != 'http' or url.hostname != '127.0.0.1' or not url.port or url.username or url.password \
            or url.path not in ('', '/') or url.query or url.fragment:
        raise ValueError('远端模式要求本机知识库代理地址')
    opener = build_opener(ProxyHandler({}))

    def request(endpoint, *, query=None, body=None):
        target = base.rstrip('/') + '/api/v1/' + endpoint
        if query:
            target += '?' + urlencode(query)
        headers = {'Accept': 'application/json'}
        data = None
        if body is not None:
            headers['Content-Type'] = 'application/json'
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        try:
            with opener.open(Request(target, data, headers), timeout=35) as response:
                raw = response.read(64 * 1024**2 + 1)
                if len(raw) > 64 * 1024**2:
                    raise RemoteKbError('企业知识库响应过大')
                result = json.loads(raw)
        except HTTPError as error:
            with error:
                try:
                    detail = json.loads(error.read(8192)).get('error')
                except (ValueError, AttributeError):
                    detail = None
            raise RemoteKbError(detail or f'企业知识库请求失败（HTTP {error.code}）') from None
        except (URLError, OSError, ValueError):
            raise RemoteKbError('企业知识库不可达，或返回了无效数据') from None
        if not isinstance(result, dict) or result.get('ok') is not True:
            raise RemoteKbError(result.get('error') or '企业知识库响应格式无效' if isinstance(result, dict) else '企业知识库响应格式无效')
        result.pop('ok')
        return result

    return request


def match_remote(remote, rows, people, as_of):
    candidates = []
    for item, fields in rows:
        candidate = dict(id=item['id'], name=item['name'])
        if people:
            candidate['raw_name'] = fields[1]
        else:
            name, aliases, contract, director = fields
            core = re.sub(r'(?:建设工程|工程|项目)?(?:施工)?(?:监理|咨询)(?:服务|合同|项目)*$', '', name)
            words = dict.fromkeys(word.strip() for word in [core, *re.split(r'[、,，;；|/]+', aliases)] if word.strip())
            candidate.update(keywords=list(words), contract_no=contract, director=director)
        candidates.append(candidate)
    body = dict(mode='people' if people else 'performance', candidates=candidates)
    if people and as_of:
        body['as_of'] = as_of
    result = remote('batch-match', body=body)
    if not isinstance(result.get('items'), list):
        raise RemoteKbError('企业知识库批量匹配结果无效')
    by_id = {str(row.get('id')): row for row in result['items'] if isinstance(row, dict)}
    categories = PEOPLE_DOCS if people else PERFORMANCE_DOCS
    for item, _ in rows:
        match = by_id.get(str(item['id']), {})
        raw = match.get('docs')
        docs = {key: raw[key] for key in categories if isinstance(raw, dict) and isinstance(raw.get(key), list) and raw[key]}
        score = match.get('doc_score')
        missing = match.get('missing')
        item.update(docs=docs, doc_score=score if type(score) is int and 0 <= score <= len(categories) else len(docs),
                    missing=[key for key in missing if key in categories] if isinstance(missing, list)
                    else [key for key in categories if key not in docs])


def image_bytes(data, mime=None):
    if not isinstance(data, str):
        raise ValueError('企业知识库未返回图片数据')
    if data.startswith('data:'):
        header, comma, data = data.partition(',')
        if not comma or not header.endswith(';base64'):
            raise ValueError('企业知识库图片编码无效')
        mime = mime or header[5:-7]
    raw = base64.b64decode(data, validate=True)
    if mime == 'image/png' and raw.startswith(b'\x89PNG\r\n\x1a\n'):
        return raw, '.png'
    if mime in ('image/jpeg', 'image/jpg') and raw.startswith(b'\xff\xd8\xff'):
        return raw, '.jpg'
    raise ValueError('原件预览必须是 PNG 或 JPEG 图片')


def save_preview(command, args, result, *, png=None):
    raw, extension = (png, '.png') if png is not None else image_bytes(result.pop('data', None), result.get('mime'))
    digest = sha256(raw).hexdigest()
    if command == 'render' and 'supplement' not in args and (result.get('doc_id', args['doc_id']) != args['doc_id'] or
                                (result.get('sha256') and result['sha256'].lower() != digest)):
        raise ValueError('高清原件编号或校验和与返回内容不一致')
    renders = renders_directory()
    name = uuid4().hex
    filename = renders / (name + extension)
    with filename.open('xb') as output:
        output.write(raw)
    result['path'] = filename.relative_to(WORK).as_posix()
    if command == 'render':
        preview = result.pop('view_data', None)
        if preview:
            small, suffix = image_bytes(preview, result.get('view_mime'))
            view = renders / (name + '.view' + suffix)
            with view.open('xb') as output:
                output.write(small)
        else:
            view = prepare_view(filename, filename.with_suffix('.view.jpg'), reuse_small='supplement' not in args)
        result['view_path'] = view.relative_to(WORK).as_posix()
        source = dict(source_supplement=args['supplement']) if 'supplement' in args else dict(doc_id=args['doc_id'])
        append_audit('render-audit.jsonl', dict(**source, page=positive(result['first_page'], 'page'),
                                               path=result['path'], sha256=digest))
    if command == 'batchSheet':
        result['legend'] = [f"[{item['index']}] supplement={item['supplement']} | P{item['page']}"
                            if 'supplement' in item else
                            f"[{item['index']}] doc_id={item['doc_id']} | {item['relative_path']} | P{item['page']}"
                            for item in result['items']]
    return result


def supplement_bytes(name):
    if (not isinstance(name, str) or not name.strip() or ':' in name or '\\' in name or
            any(not part or part.startswith('.') for part in name.split('/'))):
        raise ValueError('补件必须使用清单中的安全相对路径')
    inputs = ROOT / 'inputs'
    file = inputs / 'supplements' / name
    if file.resolve() != file or not file.is_file() or file.stat().st_size > 50 * 1024**2:
        raise ValueError('补件路径或大小异常')
    manifest = json.loads((inputs / 'supplements.json').read_text(encoding='utf-8-sig'))
    item = next((row for row in manifest['items'] if row['supplement'] == name), None)
    if not item:
        raise ValueError('补件未列入本项目清单')
    raw = file.read_bytes()
    if sha256(raw).hexdigest() != item['sha256']:
        raise ValueError('补件校验失败，请重新装配')
    return raw


def contact_sheet(tiles, labels, columns):
    from PIL import Image, ImageDraw
    columns = min(len(tiles), columns)
    width, height = max(tile.width for tile in tiles) + 12, max(tile.height for tile in tiles) + 32
    sheet = Image.new('RGB', (columns * width, ceil(len(tiles) / columns) * height), 'white')
    draw = ImageDraw.Draw(sheet)
    for i, tile in enumerate(tiles):
        x, y = i % columns * width, i // columns * height
        draw.rectangle((x, y, x + width - 1, y + 24), fill='#e8edf4')
        draw.text((x + 5, y + 4), labels[i], fill='black')
        sheet.paste(tile, (x + (width - tile.width) // 2, y + 26))
    return sheet


def save_local_preview(command, args, image, **metadata):
    output = BytesIO()
    image.save(output, 'PNG')
    return save_preview(command, args, dict(**metadata, mime='image/png'), png=output.getvalue())


def supplement_preview(command, args):
    from PIL import Image, ImageOps
    if 'doc_id' in args:
        raise ValueError('supplement 和 doc_id 只能指定一项')
    name = args['supplement']
    raw = supplement_bytes(name)
    sheet = command == 'sheet'
    if sheet and 'pages' in args:
        match = re.fullmatch(r'(\d{1,8})(?:-(\d{1,8}))?', str(args['pages']))
        if not match:
            raise ValueError('pages 须为单页或连续页码范围')
        first, last = int(match[1]), int(match[2] or match[1])
    else:
        first = positive(args.get('page', args.get('first', 1)), 'page')
        last = positive(args.get('last', first), 'last') if sheet else first
    if first < 1 or last < first:
        raise ValueError('补件页码范围无效')
    edge = 430 if sheet else 3600
    if name.lower().endswith('.pdf'):
        import fitz
        with fitz.open(stream=raw, filetype='pdf') as pdf:
            total = pdf.page_count
            end = min(last, total)
            if first > total or end - first >= 64:
                raise ValueError(f'补件共 {total} 页，单次最多查看 64 页')
            tiles = []
            for number in range(first, end + 1):
                page = pdf[number - 1]
                scale = edge / max(page.rect.width, page.rect.height)
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csRGB, alpha=False)
                tiles.append(Image.frombytes('RGB', (pix.width, pix.height), pix.samples))
    else:
        if first != 1:
            raise ValueError('图片补件只有第 1 页')
        total = end = 1
        with Image.open(BytesIO(raw)) as source:
            source.thumbnail((edge, edge), Image.Resampling.LANCZOS)
            image = ImageOps.exif_transpose(source).convert('RGBA')
            tile = Image.new('RGB', image.size, 'white')
            tile.paste(image, mask=image.getchannel('A'))
            tiles = [tile]
    preview = contact_sheet(tiles, [f'P{i}' for i in range(first, end + 1)], 4) if sheet else tiles[0]
    return save_local_preview(command, args, preview, supplement=name, first_page=first,
                              last_page=end, total_pages=total, clamped=end != last)


def mixed_batch(items, index, remote):
    from PIL import Image
    tiles, metadata, skipped = [], [], []
    for item in items[:6]:
        try:
            if not isinstance(item, dict):
                raise ValueError('候选页须为对象')
            page = positive(item.get('page'), 'page')
            result = execute('sheet', {**item, 'pages': str(page)}, index, remote)
            with Image.open(WORK / result['path']) as image:
                image.thumbnail((430, 430))
                tiles.append(image.convert('RGB'))
            source = (dict(supplement=item['supplement']) if 'supplement' in item else
                      dict(doc_id=item['doc_id'], relative_path=result.get('relative_path', '')))
            metadata.append(dict(index=len(tiles), page=result['first_page'], **source))
        except (OSError, ValueError, RuntimeError, KeyError) as error:
            skipped.append(dict(item=item, reason=str(error)))
    if not tiles:
        raise ValueError('没有可拼图的候选页：' + '；'.join(row['reason'] for row in skipped))
    preview = contact_sheet(tiles, [f'[{i + 1}]' for i in range(len(tiles))], 2 if len(tiles) <= 4 else 3)
    return save_local_preview('batchSheet', {}, preview, items=metadata, skipped=skipped, truncated=len(items) > 6)


def remote_read(command, args, remote):
    if command == 'browse':
        return remote('browse', query={'prefix': args.get('prefix', ''), 'limit': args.get('limit', 100)})
    if command == 'search':
        filters = dict(args)
        category = filters.pop('type', None) or filters.pop('category', None)
        limit = positive(filters.setdefault('limit', 30), 'limit')
        types = ('标书方案', '技术资料') if category == '标书方案' else (category,)
        hits = {}
        for kind in types:
            for row in remote('search', body={**filters, 'category': kind})['items']:
                hits.setdefault(row['doc_id'], {**row, 'brief': row.get('snippet') or row.get('brief') or ''})
        return list(hits.values())[:limit]
    if command == 'batch-sheet':
        return save_preview('batchSheet', args, remote('files/batch-sheet', body=args))
    doc_id = positive(args.get('doc_id'), 'doc_id')
    endpoint = f'files/{doc_id}/{command}'
    if command == 'info':
        result = remote(endpoint)
        if result.get('doc_id') != doc_id:
            raise RemoteKbError('企业知识库详情编号与请求不一致')
        return result
    if command == 'sheet':
        # Existing Agent callers use the local pages: "1-12" contract.
        if 'pages' in args:
            match = re.fullmatch(r'(\d+)(?:-(\d+))?', str(args['pages']))
            if not match:
                raise ValueError('pages 须为单页或连续页码范围')
            first, last = int(match[1]), int(match[2] or match[1])
        else:
            first, last = args.get('first', 1), args.get('last', args.get('first', 1))
        query = dict(first=positive(first, 'first'), last=positive(last, 'last'))
    else:
        query = dict(page=positive(args.get('page'), 'page'), mode='both')
    return save_preview(command, args, remote(endpoint, query=query))


def batch_render(items, index, remote):
    if not isinstance(items, list) or not items:
        raise ValueError('items 须为非空页数组')
    pages, skipped, cache = [], [], {}
    for position, item in enumerate(items):
        try:
            if not isinstance(item, dict) or ('supplement' in item) == ('doc_id' in item):
                raise ValueError('每页须指定唯一来源')
            page = positive(item.get('page'), 'page')
            if 'supplement' in item:
                if not isinstance(item['supplement'], str) or not item['supplement'].strip():
                    raise ValueError('补件路径无效')
                source = {'supplement': item['supplement']}
                origin = {'source_supplement': item['supplement']}
            else:
                source = {'doc_id': positive(item.get('doc_id'), 'doc_id')}
                origin = {'source_doc_id': source['doc_id']}
            key = (next(iter(source.values())), page)
            if key not in cache:
                rendered = execute('render', dict(**source, page=page), index, remote)
                if rendered['first_page'] != page:
                    raise ValueError('返回页码与请求不一致')
                cache[key] = dict(path=rendered['path'], view_path=rendered['view_path'],
                                  source_page=page, **origin)
            labels = {k: item[k] for k in ('group', 'group_level', 'heading', 'level', 'note') if k in item}
            pages.append(dict(index=position, **cache[key], **labels))
        except Exception as error:
            skipped.append(dict(index=position, error=str(error)[:240]))
    return dict(items=pages, skipped=skipped)


def execute(command, args, index, remote=None):
    if command == 'batch-render':
        return batch_render(args.get('items'), index, remote)
    if command in ('sheet', 'render') and 'supplement' in args:
        return supplement_preview(command, args)
    if command == 'batch-sheet' and any(isinstance(i, dict) and 'supplement' in i for i in args.get('items', [])):
        return mixed_batch(args['items'], index, remote)
    if command == 'excerpt':
        return excerpt(args, index, remote)
    if command == 'sql':
        if remote:
            body = {'sql': args['query']}
            body.update({key: args[key] for key in ('limit', 'params') if key in args})
            result = remote('query', body=body)
            return dict(rows=result['rows'], truncated=bool(result.get('truncated')))
        return sql(args, index)
    if command == 'view-prep':
        return view_prep(args)
    if command in ('match-people', 'match-performance'):
        return match_registry(args, index, people=command == 'match-people', remote=remote)
    if remote:
        return remote_read(command, args, remote)
    if str(index / 'app') not in sys.path:
        sys.path.append(str(index / 'app'))
    options = dict(args)
    if command == 'browse':
        command = 'browseDir'
    elif command == 'search':
        options = dict(type=None, after=None, min_pages=None, max_pages=None, limit=30) | options
    elif command == 'batch-sheet':
        command = 'batchSheet'
    if command in ('render', 'sheet', 'info'):
        if type(options.get('doc_id')) is not int or options['doc_id'] < 1:
            raise ValueError('doc_id 必须为正整数')
    if command == 'render' and (type(options.get('page')) is not int or options['page'] < 1):
        raise ValueError('page 必须为正整数')
    scratch = WORK / 'tmp'
    if scratch.resolve() != scratch:
        raise ValueError('临时目录必须在工作区')
    result = reader.run(command, options, scratch)
    if command in ('render', 'sheet', 'batchSheet'):
        return save_preview(command, options, result)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['sql', 'browse', 'search', 'info', 'sheet', 'batch-sheet', 'render', 'view-prep',
                                            'match-people', 'match-performance', 'batch-render', 'excerpt'])
    parser.add_argument('args', nargs='?', default='{}', help='JSON 参数，传 - 从 stdin 读取')
    request = parser.parse_args()
    try:
        env = json.loads((ROOT / 'inputs' / 'env.json').read_text(encoding='utf-8'))
        index = Path(env.get('docIndexRoot') or os.getenv('DOC_INDEX_ROOT') or 'D:/doc-index').resolve()
        remote = remote_client(env['kbBaseUrl']) if env.get('kbMode') == 'remote' and env.get('kbBaseUrl') else None
        with redirect_stdout(sys.stderr):
            value = execute(request.command, json.load(sys.stdin) if request.args == '-' else json.loads(request.args), index, remote)
        print(json.dumps(value, ensure_ascii=False, allow_nan=False))
    except Exception as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=False))
        sys.exit(1)
