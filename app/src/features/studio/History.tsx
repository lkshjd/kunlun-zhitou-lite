import { useEffect, useState } from 'react';
import { LockClosedIcon } from '@radix-ui/react-icons';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { StudioProject } from '../../types/studio';
import './history.css';

const volumes = { technical: '技术标', business: '商务标' } as const;
type Volume = keyof typeof volumes;
type Chapter = { title: string; content: string; depth: number };
type Result = { chapters: Chapter[]; error?: string };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : '';
}

function readChapters(value: unknown): Chapter[] {
  const state = record(value);
  const outline = record(state.outlineData);
  const sections = new Map(Object.entries(record(state.contentGenerationSections)));
  const chapters: Chapter[] = [];

  // 旧版生成任务按大纲 ID 单独保存正文，也可能只保留了大纲内的正文。
  function visit(items: unknown, depth: number) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const node = record(item);
      const id = String(node.id ?? '');
      const section = record(sections.get(id));
      sections.delete(id);
      const title = text(node.title) || text(section.title);
      const content = text(section.content) || text(node.content);
      if (title || content) chapters.push({ title: title || '未命名章节', content, depth });
      visit(node.children, depth + 1);
    }
  }

  visit(outline.outline, 0);
  for (const entry of sections.values()) {
    const section = record(entry);
    const content = text(section.content);
    if (content) chapters.push({ title: text(section.title) || '未命名章节', content, depth: 0 });
  }
  const overview = text(outline.project_overview) || text(state.projectOverview);
  if (overview) chapters.push({ title: '项目概况', content: overview, depth: 0 });
  return chapters;
}

function ChapterReader({ chapters }: { chapters: Chapter[] }) {
  const [index, setIndex] = useState(() => Math.max(0, chapters.findIndex(c => c.content)));
  const chapter = chapters[index];
  return <div className="history-reader">
    <nav aria-label="章节目录">
      <h3>目录 <span>{chapters.length} 节</span></h3>
      <div className="history-outline">
        {chapters.map((item, i) => <button key={i} type="button"
          aria-current={index === i ? 'location' : undefined}
          style={{ paddingInlineStart: 12 + Math.min(item.depth, 6) * 14 }}
          onClick={() => setIndex(i)}>{item.title}</button>)}
      </div>
    </nav>
    <article key={index} tabIndex={0} aria-label={chapter.title}>
      <div className="history-paper">
        <h2>{chapter.title}</h2>
        {chapter.content ? <Markdown remarkPlugins={[remarkGfm]} components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => <span className="history-image">〔{alt || '图片'}〕</span>,
          table: ({ children }) => <div className="history-table"><table>{children}</table></div>,
        }}>{chapter.content}</Markdown> : <p className="history-muted">本节未保存正文。</p>}
      </div>
    </article>
  </div>;
}

function ProjectContent({ projectId }: { projectId: string }) {
  const [results, setResults] = useState<Partial<Record<Volume, Result>>>({});
  const [choice, setChoice] = useState<Volume>();
  const history = window.yibiao?.history;
  useEffect(() => {
    if (!history) return;
    let active = true;
    const load = async (kind: Volume) => {
      let result: Result;
      try {
        const data = await history.read(projectId, kind);
        if (!active) return;
        result = { chapters: readChapters(data) };
      } catch (error) {
        result = { chapters: [], error: String(error) };
      }
      if (active) setResults(previous => ({ ...previous, [kind]: result }));
    };
    void load('technical');
    void load('business');
    return () => { active = false; };
  }, [history, projectId]);

  const showBusiness = results.technical && !results.technical.chapters.length && results.business?.chapters.length;
  const volume = choice ?? (showBusiness ? 'business' : 'technical');
  const result = results[volume];
  return <>
    <div className="history-volumes" role="group" aria-label="标书类型">
      {(['technical', 'business'] as const).map(kind => <button key={kind} type="button"
        aria-pressed={volume === kind} onClick={() => setChoice(kind)}>{volumes[kind]}</button>)}
    </div>
    {!result ? <p role="status">正在读取{volumes[volume]}…</p>
      : result.error ? <p role="alert">{volumes[volume]}读取失败：{result.error}</p>
      : result.chapters.length ? <ChapterReader key={volume} chapters={result.chapters} />
      : <p role="status">此项目没有保存{volumes[volume]}章节或正文。</p>}
  </>;
}

export default function History() {
  const history = window.yibiao?.history;
  const [projects, setProjects] = useState<StudioProject[]>();
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!history) return;
    let active = true;
    history.list().then(rows => { if (active) setProjects(rows); })
      .catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [history]);

  return <section className="studio-history" aria-label="历史项目">
    <header>
      <h2>历史项目</h2>
      {!!projects?.length && <select aria-label="选择历史项目" value={projectId}
        onChange={event => setProjectId(event.target.value)}>
        <option value="" disabled>选择项目</option>
        {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select>}
      <span><LockClosedIcon aria-hidden="true" />只读</span>
    </header>
    {!history ? <p role="status">请在桌面应用中查看历史项目。</p>
      : error ? <p role="alert">项目列表读取失败：{error}</p>
      : !projects ? <p role="status">正在读取项目列表…</p>
      : !projects.length ? <p role="status">暂无历史项目。</p>
      : projectId ? <ProjectContent key={projectId} projectId={projectId} />
      : <p role="status">共 {projects.length} 个项目，尚未选择项目。</p>}
  </section>;
}
