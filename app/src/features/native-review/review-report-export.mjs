import * as runtime from 'react/jsx-runtime';
import * as React from 'react';

const { jsx, jsxs } = runtime;

export function ReviewReportExport({ files, hasFindings, decisions }) {
  const [pending, setPending] = React.useState('');
  const [notice, setNotice] = React.useState(null);
  const active = React.useRef(false);

  async function save(format) {
    if (active.current) return;
    active.current = true;
    setPending(format);
    setNotice(null);
    try {
      const request = window.yibiao?.export?.exportReviewReport;
      if (!request) throw new Error('导出服务暂不可用，请重新打开应用。');
      const result = await request({ bidId: files.bid.reviewId, tenderIds: files.rfp?.map(file => file.reviewId) ?? [], format, decisions });
      if (result?.canceled) return;
      if (!result?.success) throw new Error(result?.message || '请重试。');
      setNotice({ message: '已导出 ' + result.fileName });
    } catch (error) {
      setNotice({ error: true, message: '导出失败。' + error.message });
    } finally {
      active.current = false;
      setPending('');
    }
  }

  const actions = [
    { format: 'docx', label: '导出 Word', title: '导出可编辑的 DOCX 文档' },
    { format: 'pdf', label: '导出 PDF', title: '导出带章节书签的 PDF' },
  ];
  return jsxs('div', { className: 'review-export', children: [
    jsx('div', { className: 'review-export-buttons', children: actions.map(({ format, label, title }) => jsx('button', {
      type: 'button', className: 'bid-paper-button', title, disabled: !!pending || !hasFindings || !files?.bid?.reviewId,
      onClick: () => save(format), children: pending === format ? '正在导出…' : label,
    }, format)) }),
    jsx('span', { className: 'review-export-notice' + (notice?.error ? ' is-error' : ''), role: 'status', children: notice?.message }),
  ] });
}
