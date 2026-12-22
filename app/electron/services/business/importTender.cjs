const {dialog} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {runPython} = require('./pythonBridge.cjs');
const {readLocalReviewDocument, reviewImportOptions} = require('../file/reviewRegistry.cjs');

const ALLOWED_EXT = /\.(?:pdf|docx|doc|wps|txt|md)$/i;

async function readTenderFile(app, file, onSelected) {
  if (typeof file !== 'string' || !file.trim() || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error('请拖入有效的招标文件（暂不支持文件夹）');
  }
  if (!ALLOWED_EXT.test(file)) {
    throw new Error('仅支持 PDF、Word、WPS 或纯文本格式的招标文件');
  }
  await onSelected?.(file);
  const name = path.basename(file);
  if (/\.pdf$/i.test(file)) {
    const pdf = await runPython(path.join(__dirname,'tenderPdf.py'),{path:file}).catch(()=>null);
    if (pdf?.text?.trim() && !pdf.needsOcr) return {name,text:pdf.text};
    if (pdf?.text) {
      const local = await readLocalReviewDocument(file,app,{file_parser:{provider:'local'}},reviewImportOptions(app,()=>{}));
      if (!local.success) throw new Error(local.message || '混合 PDF 有页面无法识别');
      return {name,text:`${pdf.text}\n\n补充识别：\n${local.file_content}`};
    }
  }
  const local = await readLocalReviewDocument(file,app,{file_parser:{provider:'local'}},reviewImportOptions(app,()=>{}));
  if (!local.success || !local.file_content?.trim()) throw new Error(local.message || '未能读取招标文件正文');
  return {name,text:local.file_content};
}

async function importTender(app, onSelected, filePath) {
  if (filePath !== undefined) return readTenderFile(app, filePath, onSelected);
  const {canceled,filePaths} = await dialog.showOpenDialog({title:'导入招标文件',properties:['openFile'],
    filters:[{name:'招标文件',extensions:['pdf','docx','doc','wps','txt','md']}]});
  if (canceled || !filePaths.length) return null;
  return readTenderFile(app, filePaths[0], onSelected);
}
module.exports = {importTender};
