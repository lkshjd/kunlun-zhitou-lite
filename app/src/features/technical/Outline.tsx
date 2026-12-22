import { useState } from 'react';
import { closestCenter, DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { ArrowLeftIcon, ArrowRightIcon, DragHandleDots2Icon, Pencil1Icon, PlusIcon, TrashIcon } from '@radix-ui/react-icons';
import type { Chapter, TechnicalState } from '../../types/technical';
import './outline.css';

type Props = {
  chapters: Chapter[];
  documents: TechnicalState['documents'];
  active: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onChange: (chapters: Chapter[]) => void;
};

const modes = { ai_free: '自由生成', reference: '参考', manual: '手写' };
const strengths = { exact: '原文', moderate: '适度改写', light: '轻参考' };

// 前序目录中，子树在首个同级或更高层级的章节之前结束。
function subtreeEnd(chapters: Chapter[], start: number) {
  let end = start + 1;
  while (end < chapters.length && chapters[end].level > chapters[start].level) end++;
  return end;
}

function dropPosition(chapters: Chapter[], from: number, over: number) {
  if (from < 0 || over < 0 || (over >= from && over < subtreeEnd(chapters, from))) return null;
  // 掠过更深的子章时，以其同级祖先为落点，不拆散目标子树。
  while (over > 0 && chapters[over].level > chapters[from].level) over--;
  return { at: over < from ? over : subtreeEnd(chapters, over), level: chapters[over].level };
}

function moveBranch(chapters: Chapter[], start: number, at: number, level: number) {
  const next = [...chapters];
  const branch = next.splice(start, subtreeEnd(chapters, start) - start);
  const delta = level - chapters[start].level;
  next.splice(at > start ? at - branch.length : at, 0,
    ...branch.map(c => delta ? { ...c, level: c.level + delta } : c));
  return next;
}

type RowProps = Pick<Props, 'disabled' | 'onSelect'> & {
  chapter: Chapter;
  written: boolean;
  selected: boolean;
  moving: boolean;
  marker?: 'before' | 'after';
  editing: boolean;
  rename: () => void;
  finish: (title: string) => void;
};

function ChapterRow({ chapter, written, selected, moving, marker, disabled, editing, onSelect, rename, finish }: RowProps) {
  const { id, level, title, mode } = chapter;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef } = useSortable({ id, disabled });
  return <li ref={setNodeRef} data-selected={selected} data-moving={moving} data-marker={marker}
    style={{ paddingLeft: (level - 1) * 12 }}>
    <button type="button" className="to-grip" ref={setActivatorNodeRef} {...attributes} {...listeners}
      disabled={disabled} aria-label={`拖动${title}`} title="拖动章节及其子章"><DragHandleDots2Icon /></button>
    {editing && !disabled ? <input aria-label="章节名称" autoFocus defaultValue={title} onFocus={e => e.target.select()}
      onBlur={e => finish(e.currentTarget.value.trim())} onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') e.currentTarget.value = title;
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }} /> : <button type="button" className="to-select" aria-current={selected ? 'true' : undefined}
        title={title} onClick={() => onSelect(id)} onDoubleClick={disabled ? undefined : rename}>
        <span className="sr-only">第{level}级 </span><span className="to-title">{title}</span>
        <span className="to-meta"><span data-state={mode === 'manual' ? 'manual' : written ? 'written' : 'empty'}>
          {mode === 'manual' ? '手写锁定' : written ? '已有正文' : '空章'}
        </span>{!!chapter.targetWords && <span>{chapter.targetWords.toLocaleString('zh-CN')} 字</span>}</span>
      </button>}
  </li>;
}

export default function Outline({ chapters, documents, active, disabled, onSelect, onChange }: Props) {
  const [editing, setEditing] = useState('');
  const [deleting, setDeleting] = useState('');
  const [drag, setDrag] = useState<{ from: string; over: string } | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const indexOf = (id?: string) => chapters.findIndex(c => c.id === id);
  const index = indexOf(active);
  const current = chapters[index];
  const end = current ? subtreeEnd(chapters, index) : chapters.length;
  const canIndent = index > 0 && chapters[index - 1].level >= current.level
    && chapters.slice(index, end).every(c => c.level < 6);
  const from = indexOf(drag?.from);
  const dragEnd = from < 0 ? -1 : subtreeEnd(chapters, from);
  const drop = dropPosition(chapters, from, indexOf(drag?.over));

  function select(id: string) {
    setDeleting('');
    setEditing('');
    onSelect(id);
  }

  function update(patch: Partial<Chapter>) {
    if (!disabled && current) onChange(chapters.map(c => c === current ? { ...c, ...patch } : c));
  }

  function add() {
    const chapter: Chapter = { id: crypto.randomUUID(), title: '新章节', level: current?.level ?? 1,
      mode: 'ai_free', strength: 'moderate', reference: '' };
    onChange([...chapters.slice(0, end), chapter, ...chapters.slice(end)]);
    select(chapter.id);
    setEditing(chapter.id);
  }

  function remove() {
    const next = [...chapters.slice(0, index), ...chapters.slice(end)];
    onChange(next);
    select(next[index]?.id ?? next[index - 1]?.id ?? '');
  }

  function promote() {
    let parent = index - 1;
    while (parent >= 0 && chapters[parent].level >= current.level) parent--;
    if (parent >= 0) onChange(moveBranch(chapters, index, subtreeEnd(chapters, parent), current.level - 1));
  }

  return <aside className="technical-outline" aria-label="技术标目录">
    <div className="to-heading"><strong>章节目录</strong><span>{chapters.length}</span>
      <button type="button" title="新增同级章节" disabled={disabled} onClick={add}><PlusIcon />新增章节</button>
    </div>
    <DndContext sensors={sensors} collisionDetection={closestCenter}
      onDragStart={({ active }) => { setDeleting(''); setDrag({ from: String(active.id), over: '' }); }}
      onDragOver={({ active, over }) => setDrag({ from: String(active.id), over: String(over?.id ?? '') })}
      onDragCancel={() => setDrag(null)}
      onDragEnd={({ active, over }) => {
        setDrag(null);
        if (disabled || !over) return;
        const start = indexOf(String(active.id));
        const position = dropPosition(chapters, start, indexOf(String(over.id)));
        if (position) onChange(moveBranch(chapters, start, position.at, position.level));
      }}>
      <SortableContext items={chapters}>
        <ol aria-label="章节列表">
          {chapters.map((chapter, i) => <ChapterRow key={chapter.id} chapter={chapter} selected={i === index}
            written={!!documents[chapter.id] && !documents[chapter.id].empty}
            disabled={disabled} moving={i >= from && i < dragEnd} onSelect={select}
            marker={drop?.at === i ? 'before' : drop?.at === chapters.length && i === chapters.length - 1 ? 'after' : undefined}
            editing={editing === chapter.id && i === index} rename={() => setEditing(chapter.id)}
            finish={title => { setEditing(''); if (title && title !== chapter.title) update({ title }); }} />)}
          {!chapters.length && <li className="to-empty">暂无章节</li>}
        </ol>
      </SortableContext>
      <DragOverlay dropAnimation={null}>{from >= 0 && <div className="to-preview">
        <span>{chapters[from].title}</span>{dragEnd - from > 1 && <small>共 {dragEnd - from} 章</small>}
      </div>}</DragOverlay>
    </DndContext>
    {current && <div className="to-settings" key={current.id}>
      <div className="to-tools">
        <span>第 {current.level} 级</span>
        <button type="button" title="升一级" disabled={disabled || current.level <= 1} onClick={promote}><ArrowLeftIcon /></button>
        <button type="button" title="降一级" disabled={disabled || !canIndent}
          onClick={() => onChange(moveBranch(chapters, index, index, current.level + 1))}><ArrowRightIcon /></button>
        <button type="button" title="重命名" disabled={disabled} onClick={() => setEditing(active)}><Pencil1Icon /></button>
        <button type="button" title="删除章节" disabled={disabled} onClick={() => setDeleting(active)}><TrashIcon /></button>
      </div>
      {deleting === active && !disabled && <div className="to-confirm">
        删除「{current.title}」{end > index + 1 && `及其 ${end - index - 1} 个子章`}？
        <div><button type="button" onClick={() => setDeleting('')}>取消</button>
          <button type="button" onClick={remove}>确认删除</button></div>
      </div>}
      <strong>本章策略</strong>
      <div className="to-options" role="group" aria-label="本章策略">
        {(Object.keys(modes) as Chapter['mode'][]).map(mode => <button type="button" key={mode} disabled={disabled}
          aria-pressed={mode === current.mode} onClick={() => update({ mode })}>{modes[mode]}</button>)}
      </div>
      {current.mode === 'reference' && <>
        <div className="to-options" role="group" aria-label="参考强度">
          {(Object.keys(strengths) as Chapter['strength'][]).map(strength => <button type="button" key={strength} disabled={disabled}
            aria-pressed={strength === current.strength} onClick={() => update({ strength })}>{strengths[strength]}</button>)}
        </div>
        <textarea aria-label="参考原文" placeholder="粘贴本章参考原文" disabled={disabled} rows={4}
          value={current.reference} onChange={e => update({ reference: e.target.value })} />
      </>}
      <label className="to-field">目标字数
        <input type="number" min={1} step={1} inputMode="numeric" placeholder="留空，由评分权重决定" disabled={disabled}
          value={current.targetWords || ''} onChange={event => {
            if (event.target.value === '') update({targetWords:undefined});
            else if (Number.isSafeInteger(event.target.valueAsNumber) && event.target.valueAsNumber > 0) {
              update({targetWords:event.target.valueAsNumber});
            }
          }} />
      </label>
      <label className="to-field">本章写作思路
        <textarea rows={2} placeholder="选填，例如：围绕检测频次与验收留痕展开" disabled={disabled}
          value={current.guidance ?? ''} onChange={event => update({guidance:event.target.value || undefined})} />
      </label>
    </div>}
  </aside>;
}
