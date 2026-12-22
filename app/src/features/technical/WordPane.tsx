import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import type { DocumentChange, Editor, ExecResult } from '@docx-editor.dev/core';
import { openTreeSession } from '@docx-editor.dev/core/binding';
import { DocxEditor, normalizeImageBytes, type DocxEditorRef } from '@docx-editor.dev/react';
import { zhCN } from '@docx-editor.dev/i18n/zh-CN';
import { Component1Icon, ImageIcon, TableIcon } from '@radix-ui/react-icons';
import '@docx-editor.dev/react/styles.css';
import './word-pane.css';

export interface WordHandle {
  save(): Promise<Uint8Array>;
  text(): string;
  heading(): string | undefined;
  selection(): string;
  replace(before: string, after: string): boolean;
  insertText(text: string): void;
  insertImage(dataUrl: string): Promise<void>;
}

function changed(result: ExecResult) {
  if (!result.ok) throw new Error(result.reason);
  if (!result.changed) throw new Error('未写入文档，请重新定位插入点。');
}

function paragraphs(editor: Editor) {
  return editor.query({ type: 'paragraphs' }, { scope: { kind: 'body' } });
}

function bodyText(rows: ReturnType<typeof paragraphs>) {
  return rows.map(p => p.text).join('\n');
}

// A native multiline paste inherits the first paragraph style for every line.
function restoreStyles(editor: Editor, original: ReturnType<typeof paragraphs>) {
  const rows = paragraphs(editor);
  const style = (i: number) => original[i]?.styleId ?? 'Normal';
  for (let i = 0; i < rows.length; i++) {
    const styleId = style(i);
    if ((rows[i].styleId ?? 'Normal') === styleId) continue;
    const start = rows[i].paraId;
    while (i + 1 < rows.length && style(i + 1) === styleId) i++;
    const end = rows[i].paraId;
    if (!start || !end) continue;
    const range = { from: { paraId: start }, to: { paraId: end } };
    if (!editor.exec({ type: 'setSelection', range }).ok) continue;
    editor.exec({ type: 'setParagraphStyle', styleId });
    editor.exec({ type: 'setSelection', anchor: { paraId: end } });
  }
}

// The editor flattens table cells into the paragraph list, even for a one-cell table.
function plainBody(bytes: Uint8Array) {
  const opened = openTreeSession(bytes);
  if (!opened.ok) return false;
  const root = opened.session.part().root;
  if (root.kind !== 'document') return false;
  const body = root.children.find(node => node.kind === 'body');
  return !!body && body.children.every(block => {
    if (block.kind !== 'paragraph') return block.localName === 'sectPr';
    return block.children.every(child => child.kind === 'paragraphProperties'
      ? !child.children.some(property => property.localName === 'sectPr')
      : child.kind === 'run' && child.children.every(node => node.kind === 'text' || node.kind === 'runProperties'));
  });
}

function replace(editor: Editor, before: string, after: string, safeBody: () => boolean) {
  if (!before || before === after || editor.getActiveScope().kind !== 'body') return false;
  const selected = editor.query({ type: 'selectedText' });
  if ((selected || !editor.snapshot().selectionCollapsed) && selected !== before) return false;
  const original = paragraphs(editor);
  const whole = before === bodyText(original);
  if (before.includes('\uFFFC') || ((whole || before.includes('\n')) && !safeBody())) return false;
  if (whole) {
    if (!editor.exec({ type: 'selectAll' }).ok) return false;
  } else if (!selected) {
    const matches = editor.findMatches(before, { matchCase: true }).filter(match => !match.scope && match.text === before);
    if (matches.length !== 1) return false;
    if (!editor.selectMatch(matches[0]).ok) return false;
  }
  if (editor.query({ type: 'selectedText' }) !== before) return false;
  const result = editor.exec(after ? { type: 'pasteWithoutFormatting', text: after } : { type: 'deleteText' });
  if (!result.ok || !result.changed) return false;
  if (whole && after.includes('\n')) restoreStyles(editor, original);
  return true;
}

async function addImage(editor: Editor, bytes: Uint8Array) {
  const image = normalizeImageBytes(bytes);
  if (!image.ok) throw new Error('图片无效或格式不支持，请使用 PNG 或 JPEG。');
  const { mime, widthPoints, heightPoints } = image;
  const currentParagraph = () => {
    const anchor = editor.snapshot().selection?.from;
    return anchor && 'paraId' in anchor ? anchor.paraId : undefined;
  };
  const paraId = currentParagraph();
  const before = paraId && paragraphs(editor).find(row => row.paraId === paraId)?.text;
  changed(await editor.executeImageCommand({ type: 'insertImage', data: image.bytes, mime, widthPoints, heightPoints }));

  // 2.15 leaves the drawing selected, which blocks a second insert. Only move
  // the caret when this paragraph gained exactly one inline object.
  if (!paraId || before === undefined || currentParagraph() !== paraId) return;
  const rows = paragraphs(editor);
  const index = rows.findIndex(row => row.paraId === paraId);
  const after = rows[index]?.text;
  if (!after || after.length !== before.length + 1) return;
  let at = 0;
  while (at < before.length && before[at] === after[at]) at++;
  if (after[at] !== '\uFFFC' || after.slice(at + 1) !== before.slice(at)) return;
  const match = editor.findMatches('\uFFFC').find(m => !m.scope && m.paragraphIndex === index && m.start === at);
  if (match) {
    const pos = { paragraphId: match.blockId, offset: at + 1 };
    editor.exec({ type: 'setSelection', range: { anchor: pos, head: pos } });
  }
}

async function diagram(source: string) {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, suppressErrorRendering: true });
  const { svg } = await mermaid.render('word-' + crypto.randomUUID(), source);
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const [, , width, height] = (root.getAttribute('viewBox') ?? '').split(/[ ,]+/).map(Number);
  if (!(width > 0 && height > 0)) throw new Error('无法确定图表尺寸。');
  const scale = Math.min(2, 3200 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  root.setAttribute('width', String(canvas.width));
  root.setAttribute('height', String(canvas.height));
  root.removeAttribute('style');
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(root));
  await image.decode();
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法绘制图表。');
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}

const WordPane = forwardRef<WordHandle, { bytes: Uint8Array; onDirty: () => void; readOnly?: boolean }>(function WordPane({ bytes, onDirty, readOnly = false }, ref) {
  const instance = useRef<DocxEditorRef>(null);
  const structure = useRef<{ plain?: boolean }>({});
  const picker = useRef<HTMLInputElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState('flowchart LR\n  A[方案设计] --> B[实施] --> C[验收]');
  const [error, setError] = useState('');
  const [drawing, setDrawing] = useState(false);
  const [zoom, setZoom] = useState(0);

  function current() {
    const editor = instance.current?.getEditor();
    const state = editor?.snapshot();
    if (!editor || !state || state.isOpening || state.isLoading) throw new Error('文档尚未就绪。');
    if (state.parseError) throw new Error(state.parseError);
    return editor;
  }

  function documentChanged(change: DocumentChange) {
    if (change.revision === 0) {
      structure.current = {};
      return;
    }
    // Refresh the guard on structural edits, not on each typed character. While
    // serialization is pending, the synchronous replace API must fail closed.
    if (change.created?.length || change.deleted?.length || !change.dirty?.length) {
      const next = { plain: false };
      structure.current = next;
      void instance.current?.save().then(data => {
        if (data && structure.current === next) next.plain = plainBody(new Uint8Array(data));
      }).catch(() => { next.plain = false; });
    }
    onDirty();
  }

  async function insertImage(dataUrl: string) {
    const match = /^data:image\/[\w.+-]+;base64,(.+)$/i.exec(dataUrl);
    if (!match) throw new Error('请提供本地图片的 Base64 数据。');
    await addImage(current(), Uint8Array.from(atob(match[1]), char => char.charCodeAt(0)));
  }

  useImperativeHandle(ref, () => ({
    save: async () => new Uint8Array(await current().save()),
    text: () => bodyText(paragraphs(current())),
    heading: () => {
      const first = paragraphs(current())[0];
      return /^Heading ?[1-6]$/i.test(first?.styleId ?? '') ? first.text : undefined;
    },
    selection: () => current().query({ type: 'selectedText' }),
    replace(before, after) {
      const ok = replace(current(), before, after, () => structure.current.plain ??= plainBody(bytes));
      setError(ok ? '' : '无法安全替换，请重新选中与原文一致且不含图片或表格的正文。');
      return ok;
    },
    insertText(text) {
      if (text) changed(current().exec({ type: 'pasteWithoutFormatting', text }));
    },
    insertImage,
  }));

  async function insertDiagram() {
    setDrawing(true);
    setError('');
    try {
      const editor = current();
      const png = await diagram(source);
      if (editor !== current() || !modal.current?.open) return;
      await insertImage(png);
      modal.current.close();
    } catch { setError('无法插入图表，请检查 Mermaid 语法和文档插入位置。'); }
    finally { setDrawing(false); }
  }

  return <section className="word-pane" aria-label="技术标正文">
    <div className="word-tools">
      <button type="button" disabled={readOnly} onClick={() => {
        setError('');
        try { changed(current().exec({ type: 'insertTable', rows: 3, cols: 3 })); }
        catch { setError('无法插入表格，请将光标放在正文段落内。'); }
      }}><TableIcon />插入表格</button>
      <button type="button" disabled={readOnly} onClick={() => picker.current?.click()}><ImageIcon />图片</button>
      <input ref={picker} type="file" hidden disabled={readOnly} accept="image/png,image/jpeg" onChange={async event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file || readOnly) return;
        setError('');
        try { await addImage(current(), new Uint8Array(await file.arrayBuffer())); }
        catch { setError('图片插入失败，请检查格式和插入位置。'); }
      }} />
      <button type="button" disabled={readOnly} onClick={() => { setError(''); modal.current?.showModal(); }}><Component1Icon />Mermaid 图表</button>
      <select aria-label="正文缩放" title="正文缩放" value={zoom} onChange={e=>setZoom(Number(e.target.value))}>
        <option value={0}>适应宽度</option>
        {[75,90,100,110,125,150,200].map(scale=><option key={scale} value={scale}>{scale}%</option>)}
      </select>
      {error && !modal.current?.open && <span role="alert">{error}</span>}
    </div>
    <DocxEditor ref={instance} document={bytes} onChange={documentChanged} title="" className="word-editor"
      locale="zh-CN" i18n={zhCN} menu={false} rulers={false} mode={readOnly ? 'view' : 'edit'} zoom={zoom ? zoom/100 : undefined}
      zoomMode={zoom ? { type:'fixed' } : { type:'fit',fit:'pageWidth',minZoom:0.5,maxZoom:1.25 }} />
    <dialog ref={modal} className="word-diagram" aria-label="插入 Mermaid 图表" onClose={() => setError('')}>
      <label>Mermaid 源码<textarea rows={9} spellCheck={false} value={source} disabled={readOnly || drawing}
        onChange={event => setSource(event.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="word-tools">
        <button type="button" onClick={() => modal.current?.close()}>取消</button>
        <button type="button" disabled={readOnly || drawing || !source.trim()} onClick={insertDiagram}>{drawing ? '生成中…' : '插入图表'}</button>
      </div>
    </dialog>
  </section>;
});

export default WordPane;
