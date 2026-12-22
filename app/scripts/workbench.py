"""Start the optional knowledge library on loopback. Never launch a renderer here."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request
import zipfile

APP = Path(__file__).resolve().parents[1]
PACKAGE = APP.parent / 'docs' / '昆仑智投原型_20261222.zip'
PACKAGE_HASH = 'd5776f04293be70d6e98805ed9964d0f6677ebf3935f7e9fbfe92c83d45d71fa'
SERVICE = APP / '.cache' / 'workbench-20261222' / 'kunlun-web'
STORE = APP.parent / 'runtime' / 'workbench'
PORT = 8766
URL = f'http://127.0.0.1:{PORT}/'


def prepare():
    if hashlib.sha256(PACKAGE.read_bytes()).hexdigest() != PACKAGE_HASH:
        raise RuntimeError('原型压缩包版本不一致，请检查 ' + str(PACKAGE))
    with zipfile.ZipFile(PACKAGE) as archive:
        for item in archive.infolist():
            name = item.filename.removeprefix('kunlun-web/')
            if not (name.startswith(('engine/', 'web/')) or (name.endswith('.py') and '/' not in name)):
                continue
            target = SERVICE / name
            data = archive.read(item)
            if not target.exists() or target.read_bytes() != data:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
    source = STORE / 'source' / 'inventory.sqlite'
    source.parent.mkdir(parents=True, exist_ok=True)
    # A blank inventory is only the read-only source. User additions live in workspace.db.
    if not source.exists():
        import sqlite3
        schema = Path(__file__).with_name('empty-inventory.sql').read_text(encoding='utf-8')
        db = sqlite3.connect(source)
        try:
            db.executescript(schema)
        finally:
            db.close()
    return dict(os.environ, KUNLUN_HOME=str(STORE / 'data'), KUNLUN_SOURCE=str(source),
                KUNLUN_PORT=str(PORT), KUNLUN_SKIP_LAN='1', KUNLUN_SKIP_ES='1',
                KUNLUN_KB_SERVICE='0', PYTHONUTF8='1', PYTHONDONTWRITEBYTECODE='1')


def ready():
    request = urllib.request.Request(URL + 'api/resources', b'{}', {'X-Kunlun': '1'})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=2) as r:
            state = json.load(r)
            return isinstance(state, list)
    except (OSError, ValueError):
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--index', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.index:
        # The original indexer uses ATTACH with a file: URI. Windows Python's
        # SQLite disables URI filenames by default. Enable them before initialization.
        import ctypes
        import runpy
        lib = ctypes.CDLL(str(Path(sys.base_prefix) / 'DLLs' / 'sqlite3.dll'))
        if lib.sqlite3_config(17, 1) != 0:  # SQLITE_CONFIG_URI
            raise RuntimeError('无法启用 SQLite URI 支持')
        sys.path.insert(0, str(SERVICE))
        runpy.run_path(str(SERVICE / 'indexer.py'), run_name='__main__')
        return
    env = prepare()
    if not ready():
        if sys.platform == 'win32':
            subprocess.run([sys.executable, '-B', __file__, '--index'], cwd=SERVICE,
                           env=env, check=True)
        log = STORE / 'service.log'
        with log.open('ab') as output:
            process = subprocess.Popen([sys.executable, '-B', '-u', 'server.py'], cwd=SERVICE,
                                       stdin=subprocess.DEVNULL, stdout=output, stderr=output,
                                       env=env, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        for _ in range(80):
            if process.poll() is not None:
                raise RuntimeError('服务未能启动，请检查 ' + str(log))
            if ready():
                break
            time.sleep(.25)
        else:
            raise RuntimeError('等待服务超时，请检查 ' + str(log))
    print('昆仑智投 ' + URL, flush=True)


if __name__ == "__main__":
    main()
