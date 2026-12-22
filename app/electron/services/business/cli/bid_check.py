"""Run the same deterministic checks as the desktop business workbench."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from docx_kit import CHECKLIST, inside, load, rules, write

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['check'])
    parser.add_argument('--directory', default='draft')
    request = parser.parse_args()
    directory = inside(request.directory)
    issues = rules('check', data=load(directory / 'documents.json'))
    checklist = load(directory / CHECKLIST)
    for issue in issues:
        if issue not in checklist['exceptions']:
            checklist['exceptions'].append(issue)
    write(directory / CHECKLIST, checklist)
    print(json.dumps({'exceptions': issues}, ensure_ascii=False))
