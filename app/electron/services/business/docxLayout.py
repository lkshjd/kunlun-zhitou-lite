"""Read-only OOXML checks and optional Windows Word pagination of a disposable copy."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

from docx.oxml.ns import qn
from lxml import etree


WORD_REFRESH = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$word = $null
$doc = $null
try {
    $word = New-Object -ComObject Word.Application
    if ($word.Documents.Count -ne 0) { throw 'Word instance already in use' }
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $doc = $word.Documents.Open($env:BID_TOC_COPY, $false, $false, $false)
    if ($doc.ReadOnly -or $doc.TablesOfContents.Count -eq 0) { throw 'No writable TOC' }
    $doc.Repaginate()
    foreach ($toc in $doc.TablesOfContents) { $toc.Update() }
    $doc.Repaginate()
    foreach ($toc in $doc.TablesOfContents) { $toc.UpdatePageNumbers() }
    $pages = $doc.ComputeStatistics(2)
    $doc.Save()
    Write-Output $pages
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($null -ne $doc) { $doc.Close([ref]0) }
    if ($null -ne $word -and $word.Documents.Count -eq 0) { $word.Quit([ref]0) }
}
"""


def xml(package, name):
    return etree.fromstring(package.read(name), etree.XMLParser(resolve_entities=False, no_network=True))


def safe_to_open(package):
    for name in package.namelist():
        if name.endswith('.rels'):
            for rel in xml(package, name):
                if rel.get('TargetMode') == 'External' and not rel.get('Type', '').endswith('/hyperlink'):
                    return False
        if name.lower().endswith(('vbaproject.bin', '.bin')) or name.startswith(('word/activeX/', 'word/embeddings/')):
            return False
        if name.startswith('word/') and name.endswith('.xml'):
            root = xml(package, name)
            codes = ''.join(f.text or '' for f in root.iter(qn('w:instrText')))
            codes += ''.join(f.get(qn('w:instr'), '') for f in root.iter(qn('w:fldSimple')))
            if re.search(r'\b(DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK|DATABASE|IMPORT)\b', codes, re.I):
                return False
    return True


def summary(package):
    body = xml(package, 'word/document.xml').find(qn('w:body'))
    codes = [f.text or '' for f in body.iter(qn('w:instrText'))]
    codes.extend(f.get(qn('w:instr'), '') for f in body.iter(qn('w:fldSimple')))
    previous_break = False
    consecutive = []
    i = -1
    for p in body:
        if p.tag != qn('w:p'):
            previous_break = False
            continue
        i += 1
        breaks = [b for b in p.iter(qn('w:br')) if b.get(qn('w:type')) == 'page']
        content = any((t.text or '').strip() for t in p.iter(qn('w:t'))) or p.find('.//' + qn('w:drawing')) is not None
        before = p.find(qn('w:pPr') + '/' + qn('w:pageBreakBefore'))
        page_before = before is not None and before.get(qn('w:val')) not in ('false', '0', 'off')
        if (previous_break and ((breaks and not content) or page_before)) or (len(breaks) > 1 and not content):
            consecutive.append(i)
        if content or breaks:
            previous_break = bool(breaks) and not content
    return dict(toc=sum(bool(re.match(r'^\s*TOC\b', code, re.I)) for code in codes),
                pageRefs=sum(bool(re.match(r'^\s*PAGEREF\b', code, re.I)) for code in codes),
                tables=len(list(body.iter(qn('w:tbl')))), images=len(list(body.iter(qn('a:blip')))),
                consecutiveBreaks=consecutive)


def refresh_word(path, stats):
    with TemporaryDirectory(dir=path.parent, ignore_cleanup_errors=True) as tmp:
        candidate = Path(tmp) / 'pagination.docx'
        shutil.copyfile(path, candidate)
        executable = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
        result = subprocess.run([str(executable), '-NoProfile', '-NonInteractive', '-Command', WORD_REFRESH],
                                env={**os.environ, 'BID_TOC_COPY': str(candidate)}, capture_output=True,
                                creationflags=subprocess.CREATE_NO_WINDOW, timeout=600, check=True)
        pages = int(result.stdout.strip().splitlines()[-1])
        with ZipFile(candidate) as package:
            updated = summary(package)
        if (not updated['pageRefs'] or updated['toc'] != stats['toc'] or pages < 1 or
                updated['tables'] != stats['tables'] or updated['images'] != stats['images']):
            raise ValueError('目录或图表数量校验未通过')
        os.replace(candidate, path)
        stats.update(updated, pages=pages, refreshed=True)


def check_layout(path, exceptions, refresh=False, blind=False):
    if path.is_symlink() or path.resolve().parent != path.parent.resolve() or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError('版面核验仅接受工作区内的普通成品文件')
    with ZipFile(path) as package:
        stats = summary(package)
        allowed = refresh and stats['toc'] and not blind and os.name == 'nt' and safe_to_open(package)
    if stats['consecutiveBreaks']:
        exceptions.append(dict(code='layout', label='疑似连续分页',
                               detail=f"请检查合并正文段落 {stats['consecutiveBreaks'][:15]} 附近有无空白页"))
    if stats['toc'] or refresh:
        stats['refreshed'] = False
        reason = '未发现目录域' if not stats['toc'] else '目录页码待更新'
        if allowed:
            try:
                refresh_word(path, stats)
            except (OSError, ValueError, subprocess.SubprocessError, IndexError, BadZipFile, KeyError, etree.XMLSyntaxError) as exc:
                reason = f'自动刷新未通过（{type(exc).__name__}），已保留刷新前文件'
                if isinstance(exc, subprocess.CalledProcessError):
                    print(exc.stderr.decode('utf-8', 'replace')[:400], file=sys.stderr)
        if not stats['refreshed']:
            exceptions.append(dict(code='layout', label='目录复核',
                                   detail=reason + '。请在 Word/WPS 中核对标题、更新整个目录并复核页码。'))
    return stats
