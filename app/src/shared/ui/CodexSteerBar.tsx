import { useId, useRef, useState } from 'react';
import './codex-steer-bar.css';

type Props = {
  send: (message: string) => Promise<boolean>;
  quickLabel?: string;
  quickPrompt?: string;
};

export default function CodexSteerBar({ send, quickLabel, quickPrompt }: Props) {
  const inputId = useId();
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const sending = useRef(false);
  const composing = useRef(false);

  async function submit(message: string, clearDraft: boolean) {
    const text = message.trim();
    if (!text || text.length > 2000 || sending.current) return;
    sending.current = true;
    setPending(true);
    setNotice('');
    try {
      if (await send(text)) {
        if (clearDraft) setDraft(current => current === message ? '' : current);
        setNotice('指令已提交，等待 Agent 接续。');
      } else setNotice('当前没有可接续的 Agent 轮次，指令未发送。');
    } catch { setNotice('未能发送指令，请重试。'); }
    finally { sending.current = false; setPending(false); }
  }

  return <form className="codex-steer" aria-label="运行中补充指令" onSubmit={event => {
    event.preventDefault();
    if (!composing.current) void submit(draft, true);
  }}>
    <label htmlFor={inputId}>补充指令</label>
    <input id={inputId} type="text" value={draft} maxLength={2000} placeholder="例如：优先处理关键条款"
      onChange={event => setDraft(event.target.value)}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => {
        if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
      }} />
    <button type="submit" disabled={pending || !draft.trim()}>发送指令</button>
    {quickLabel && quickPrompt && <button className="codex-steer-quick" type="button" disabled={pending}
      onClick={() => { void submit(quickPrompt, false); }}>{quickLabel}</button>}
    {notice && <span className="codex-steer-notice" role="status">{notice}</span>}
  </form>;
}
