"""DOCX bridge: only document bytes cross the process boundary, never output paths."""
import base64
import json
import sys


def execute(payload):
    action = payload['action']
    if action == 'merge':
        from mergeDocx import merge_docx
        result = {'buffer': merge_docx([base64.b64decode(s) for s in payload['buffers']])}
    else:
        from docxTemplate import analyze, assemble
        content = base64.b64decode(payload['buffer'])
        if action == 'analyze':
            return analyze(content, payload['filename'])
        if action != 'assemble':
            raise ValueError('未知操作')
        result = assemble(content, payload['slots'], payload['data'])
    result['buffer'] = base64.b64encode(result['buffer']).decode('ascii')
    return result


if __name__ == '__main__':
    json.dump(execute(json.load(sys.stdin)), sys.stdout, ensure_ascii=False)
