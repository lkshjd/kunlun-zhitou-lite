"""Read company fact tables without opening embedded scans or external resources."""
import json
import re
import sys
import unicodedata
from zipfile import ZipFile
from lxml import etree

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
NAMES = {'投标人名称', '企业名称', '公司名称', '单位名称'}
KEYS = NAMES | set('注册地址 通讯地址 联系地址 邮政编码 邮编 联系人 电话 联系电话 传真 网址 电子邮箱 法定代表人 成立时间 成立日期 企业资质等级 资质等级 企业统一社会信用代码 统一社会信用代码 注册资本 注册资金 开户银行 基本账户开户银行 银行账号 银行帐号 账号 经营范围 企业性质 单位性质 经营期限'.split())


def compact(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', text)).rstrip(':')


def extract(table):
    fields = {}
    conflicts = set()
    for tr in table.findall(W + 'tr'):
        values = [''.join(t.text or '' for t in cell.iter(W + 't')).strip()
                  for cell in tr.findall(W + 'tc')]
        keys = [compact(value) for value in values]
        if not keys or any('技术负责人' in key for key in keys):
            continue
        for i, key in enumerate(keys[:-1]):
            if keys[0] == '法定代表人' and len(keys) > 2 and keys[1] == '姓名':
                if key not in ('姓名', '技术职称', '电话', '职务'):
                    continue
                key = '法定代表人' + ('' if key == '姓名' else key)
            elif key not in KEYS:
                continue
            value = values[i + 1]
            if not value or keys[i+1] in KEYS or re.fullmatch(r'[/—_\s-]+', value):
                continue
            if key in fields and fields[key] != value:
                conflicts.add(key)
            fields[key] = value
    return {k: v for k, v in fields.items() if k not in conflicts}


def read_tables(file, company):
    with ZipFile(file) as doc:
        with doc.open('word/document.xml') as stream:
            root = etree.parse(stream, etree.XMLParser(resolve_entities=False, no_network=True))
    candidates = []
    mismatch = False
    for index, table in enumerate(root.iter(W + 'tbl'), 1):
        fields = extract(table)
        names = [v for k, v in fields.items() if k in NAMES]
        if len(fields) < 2 or not (names or {'注册地址', '统一社会信用代码', '企业统一社会信用代码', '开户银行'} & fields.keys()):
            continue
        if any(compact(name) != compact(company) for name in names):
            mismatch = True
            continue
        candidates.append(dict(name=f'企业基本情况（表 {index}）', fields=fields, verified=bool(names)))
    return dict(candidates=candidates, mismatch=mismatch)


if __name__ == '__main__':
    data = json.load(sys.stdin)
    print(json.dumps(read_tables(data['path'], data['company'])))
