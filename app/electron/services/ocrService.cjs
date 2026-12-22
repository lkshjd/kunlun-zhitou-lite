
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { app, nativeImage } = require('electron');
const { compareReviewFields, extractReviewFields } = require('./reviewFields.cjs');
const policyVersion = 'review-fields-v3';

const parallelMax=10;
function localOcrBudget(freeBytes,logicalCpu){
  const reserve=2.5*1024**3, laneBytes=256*1024**2;
  const cpu=Math.max(1,Math.min(parallelMax,logicalCpu-2));
  const byMemory=Math.max(1,Math.floor((freeBytes-reserve)/laneBytes));
  return {count:Math.min(cpu,byMemory),reason:byMemory<cpu?'可用内存不足，已自动降低并发。':cpu<parallelMax?'已为系统保留处理资源。':''};
}
const budget=localOcrBudget(os.freemem(),os.availableParallelism());
const limit=budget.count;
const lanes = Array.from({length:limit}, () => ({tail:Promise.resolve()}));
let laneIndex = 0;

async function newWorker() {
  const { createWorker } = require('tesseract.js');
  const root = process.resourcesPath || path.dirname(require.resolve('tesseract.js/package.json'));
  const workerPath = require.resolve('tesseract.js/src/worker-script/node/index.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const corePath = path.dirname(require.resolve('tesseract.js-core/package.json')).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const langPath = path.resolve(root, 'ocr-models');
  await Promise.all([
    fs.access(workerPath),
    fs.access(path.join(corePath, 'index.js')),
    ...['chi_sim', 'eng'].map(lang => fs.access(path.join(langPath, lang + '.traineddata.gz'))),
  ]);
  let rejectInit;
  const failed = new Promise((_, reject) => { rejectInit = reject; });
  const start = createWorker(['chi_sim','eng'], 1, {
    workerPath, corePath, langPath, gzip: true, cacheMethod: 'none',
    errorHandler(err) { rejectInit(new Error(String(err))); },
  // The bundled chi_sim model declares chi_sim_vert, which is not distributed.
  }, { tessedit_load_sublangs: '~chi_sim_vert' });
  let timer;
  try {
    return await Promise.race([start, failed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('本地 OCR 初始化超时')), 45000);
    })]);
  } catch (error) {
    start.then(worker => worker.terminate()).catch(() => {});
    throw error;
  } finally { clearTimeout(timer); }
}

function getWorker(lane = lanes[0]) {
  if (!lane.worker) lane.worker = newWorker().catch(error => { lane.worker = null; throw error; });
  return lane.worker;
}

function isSolidBitmap(image) {
  const {width,height}=image.getSize();
  if (!width || !height || width*height > 9000000) return false;
  const pixels=image.toBitmap();
  if (pixels.length!==width*height*4) return false;
  const first=pixels.readUInt32LE(0);
  const pixelsCount=width*height;
  const step=Math.max(1,Math.floor(pixelsCount/160));
  for(let i=step;i<pixelsCount;i+=step) if(pixels.readUInt32LE(i*4)!==first)return false;
  for(let i=4;i<pixels.length;i+=4) if(pixels.readUInt32LE(i)!==first)return false;
  return true;
}

function preprocess(buffer) {
  try {
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) return buffer; if (isSolidBitmap(image)) return null;
    const {width,height} = image.getSize();
    if (!width || !height) return buffer;
    const side = Math.max(width,height);
    const short = Math.min(width,height);
    const scale = side > 3000 ? 3000 / side : short < 650 ? Math.min(2, 650 / short, 2500 / side) : 1;
    if (scale === 1) {
      // Keep native resolution and avoid re-encoding standard JPEG/PNG.
      if ((buffer[0] === 255 && buffer[1] === 216) || (buffer[0] === 137 && buffer[1] === 80)) return buffer;
      return image.toPNG();
    }
    return image.resize({width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))}).toPNG();
  } catch { return buffer; }
}


function improveScan(buffer) {
  try {
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) return null;
    const {width:w,height:h} = image.getSize();
    if (w < 35 || h < 35 || w*h > 9000000) return null;
    const pixels = image.toBitmap();
    if (pixels.length !== w*h*4) return null;
    const tile = 64, cols = Math.ceil(w/tile), rows = Math.ceil(h/tile);
    const background = new Uint8Array(cols*rows);
    const gray = new Uint8Array(w*h);
    for(let i=0;i<gray.length;i++){
      const j=i*4;
      gray[i]=Math.min(255,((pixels[j]*29+pixels[j+1]*150+pixels[j+2]*77)>>8)+255-pixels[j+3]);
    }
    for(let y=0;y<rows;y++) for(let x=0;x<cols;x++){
      const bins = new Uint16Array(256);
      let n=0;
      for(let r=y*tile;r<Math.min((y+1)*tile,h);r+=2)
        for(let c=x*tile;c<Math.min((x+1)*tile,w);c+=2){bins[gray[r*w+c]]++;n++;}
      let v=255,sum=0;
      while(v>0 && (sum+=bins[v])<n*0.2) v--;
      background[y*cols+x]=v;
    }
    for(let y=0;y<h;y++){
      const fy=Math.max(0,Math.min(rows-1,y/tile-0.5));
      const y0=Math.floor(fy),y1=Math.min(rows-1,y0+1),dy=fy-y0;
      for(let x=0;x<w;x++){
        const fx=Math.max(0,Math.min(cols-1,x/tile-0.5));
        const x0=Math.floor(fx),x1=Math.min(cols-1,x0+1),dx=fx-x0;
        const top=background[y0*cols+x0]*(1-dx)+background[y0*cols+x1]*dx;
        const bottom=background[y1*cols+x0]*(1-dx)+background[y1*cols+x1]*dx;
        const i=y*w+x,j=i*4, bg=top*(1-dy)+bottom*dy;
        const value=Math.max(0,Math.min(255,Math.round(255-Math.max(0,bg-gray[i]-2)*4)));
        pixels[j]=pixels[j+1]=pixels[j+2]=value;pixels[j+3]=255;
      }
    }
    return nativeImage.createFromBitmap(pixels,{width:w,height:h}).toPNG();
  } catch { return null; }
}

function scoreScan(data) {
  const text = String(data?.text || '');
  if (!text.trim()) return -Infinity;
  const chars = (text.match(/[\p{Script=Han}a-zA-Z0-9]/gu)||[]).length;
  return (Number(data.confidence)||0) + Math.min(10, Math.log2(1+chars));
}

function rotateScanQuarter(image, turns) {
  try {
    const source = nativeImage.createFromBuffer(image);
    if (source.isEmpty()) return null;
    const {width:w,height:h} = source.getSize();
    if (!w || !h || w*h > 9000000) return null;
    const pixels = source.toBitmap();
    if (pixels.length !== w*h*4) return null;
    const width = turns === 2 ? w : h, height = turns === 2 ? h : w;
    const rotated = Buffer.allocUnsafe(pixels.length);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++){
      const shift = turns === 1 ? x*width+(h-1-y) : turns === 2 ? (h-1-y)*width+(w-1-x) : (w-1-x)*width+y;
      const from=(y*w+x)*4, to=shift*4;
      rotated[to]=pixels[from];rotated[to+1]=pixels[from+1];rotated[to+2]=pixels[from+2];rotated[to+3]=pixels[from+3];
    }
    return nativeImage.createFromBitmap(rotated,{width,height}).toPNG();
  } catch { return null; }
}


const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
let paddleSession;
let retryPaddleAt = 0;
let runtimeRevision;

function cacheRevision() {
  if (!runtimeRevision) {
    const root = path.join(process.resourcesPath || '.', 'ocr-v6');
    const files = ['worker_review.py', 'runtime-win-x64/runtime-version.json',
      'models/det/inference.onnx', 'models/rec/inference.onnx', 'models/rec/inference.yml'];
    runtimeRevision = Promise.all(files.map(async file => {
      try {
        const { size, mtimeMs } = await fs.stat(path.join(root, file));
        return [file, size, mtimeMs];
      } catch { return [file]; }
    })).then(revisions => createHash('sha256').update(JSON.stringify([policyVersion, revisions])).digest('hex').slice(0, 16));
  }
  return runtimeRevision;
}

function localPaddle() {
  if (paddleSession) return paddleSession;
  if (!process.resourcesPath || Date.now() < retryPaddleAt) return null;
  const root = path.join(process.resourcesPath, 'ocr-v6');
  const exe = path.join(root, 'runtime-win-x64', 'python.exe');
  // The old worker is still usable by older packages and anchors compatible
  // cache keys. The optimized worker changes allocation only.
  const optimized = path.join(root, 'worker_review_optimized.py');
  const worker = existsSync(optimized) ? optimized : path.join(root, 'worker_review.py');
  const child = spawn(exe, ['-I', '-B', '-u', worker], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: root,
    env: { ...process.env, KUNLUN_OCR_ENGINE: 'onnx',
      KUNLUN_OCR_REVIEW_JOBS: os.availableParallelism() >= 12 && os.freemem() >= 3.5 * 1024 ** 3 ? '2' : '1' },
  });
  const queued = new Map();
  let id = 0;
  let stopped = false;
  let stderr = '';
  let release;
  let idle;
  const ready = new Promise(resolve => { release = resolve; });
  const startup = setTimeout(() => close('启动超时'), 60000);

  function close(reason) {
    if (stopped) return;
    stopped = true;
    clearTimeout(startup);
    clearTimeout(idle);
    child.kill();
    release(false);
    for (const job of queued.values()) {
      clearTimeout(job.timer);
      job.resolve(null);
    }
    queued.clear();
    paddleSession = null;
    if (reason) {
      console.warn('[review-ocr] PP-OCR ' + reason + (stderr ? ' ' + stderr.trim() : ''));
      retryPaddleAt = Date.now() + 60000;
    }
  }

  function closeOnIdle() {
    clearTimeout(idle);
    if (!queued.size) {
      idle = setTimeout(() => close(), 120000);
      idle.unref();
    }
  }

  child.stderr.setEncoding('utf-8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-350); });
  child.once('error', error => close(error.code || '启动失败'));
  child.once('exit', (code, signal) => close('退出 ' + (code ?? signal)));
  child.stdin.on('error', error => close(error.code || '通信失败'));

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.ready) {
      clearTimeout(startup);
      release(true);
      closeOnIdle();
      console.info('[review-ocr] PP-OCR 已就绪', msg.backend, msg.version);
      return;
    }
    const job = queued.get(msg.id);
    if (!job) return;
    queued.delete(msg.id);
    clearTimeout(job.timer);
    job.resolve(Array.isArray(msg.lines) ? { lines: msg.lines, orientation: msg.orientation } : null);
    closeOnIdle();
  });

  const session = async image => {
    if (image.length > 24 * 1024 * 1024 || !(await ready) || stopped) return null;
    return new Promise(resolve => {
      clearTimeout(idle);
      const requestId = ++id;
      const timer = setTimeout(() => close('请求超时'), 90000);
      queued.set(requestId, { timer, resolve });
      child.stdin.write(JSON.stringify({ id: requestId, image: image.toString('base64') }) + '\n');
    });
  };
  session.close = close;
  paddleSession = session;
  return session;
}
let shuttingDown = false;
app?.on('before-quit', event => {
  if (shuttingDown) return;
  shuttingDown = true;
  paddleSession?.close();
  const workers = lanes.map(lane => {
    const worker = lane.worker;
    lane.worker = null;
    return worker;
  }).filter(Boolean);
  if (!workers.length) return;
  event.preventDefault();
  Promise.allSettled(workers.map(async worker => (await worker).terminate()))
    .finally(() => app.quit());
});

function summarizePaddle(result) {
  const valid = (result?.lines || []).filter(row => Array.isArray(row) && typeof row[0] === 'string' && Number.isFinite(row[1]));
  if (!valid.length) return null;
  const text = valid.map(([line]) => line).join('\n');
  const confidence = 100 * valid.reduce((sum, [, score]) => sum + score, 0) / valid.length;
  const fields = extractReviewFields(text).map(field => ({
    ...field, confidence: valid[field.line - 1]?.[1], box: valid[field.line - 1]?.[2], orientation: result.orientation,
  }));
  return { text, confidence, fields };
}

async function reviewOcrResult(result, source) {
  if (result.cacheable) return result;
  const { text, error, confidence, weak, selectedImage } = result;
  const first = extractReviewFields(text);
  if (!error && !weak && !first.length) return { text, error, confidence, warning: '', engine: 'tesseract' };

  const infer = localPaddle();
  let paddle = infer ? summarizePaddle(await infer(source)) : null;
  if (infer && !paddle?.fields.length && selectedImage && selectedImage !== source) {
    const retry = summarizePaddle(await infer(selectedImage));
    if (retry && (!paddle || retry.fields.length || retry.confidence > paddle.confidence)) paddle = retry;
  }
  if (!paddle) {
    const warning = '备用 OCR 未返回结果，已读内容和关键字段请核验原图';
    return { text, error: text ? null : [error, warning].filter(Boolean).join('；'), confidence, warning, degraded: true, engine: 'tesseract', fields: first };
  }

  const { verified, pending } = compareReviewFields(first, paddle.fields);
  const weakLines = paddle.fields.filter(field => !Number.isFinite(field.confidence) || field.confidence < 0.86);
  const labels = [...new Set([...pending.map(field => field.label), ...weakLines.map(field => field.label)])];
  const needsCheck = labels.length || !text || weak || paddle.confidence < 90;
  const warning = labels.length ? '关键字段缺失或读数有分歧，请对照原图：' + labels.join('、')
    : needsCheck ? '部分文字仅由单一引擎读出或识别置信度不足，请对照原图' : '';
  const candidateText = text && warning ? text + '\n【PP-OCR 复核候选】\n' + paddle.text : paddle.text;
  return {
    text: candidateText, error: null, warning, confidence: warning ? Math.min(54, confidence) : paddle.confidence,
    engine: 'tesseract+ppocr', verified: verified.filter(field => !labels.includes(field.label)), pending, fields: paddle.fields,
  };
}

function withOcrDeadline(task, ms = 25000) {
  let timer;
  return Promise.race([
    Promise.resolve().then(task),
    new Promise((_, reject) => {
      timer=setTimeout(()=>reject(Object.assign(new Error('单张图片识别超时，请核验这张原图'),{code:'LOCAL_OCR_DEADLINE'})),ms);
    })
  ]).finally(()=>clearTimeout(timer));
}

function recognizeImage(buffer, indexOnly = false) {
  const lane = lanes[laneIndex++ % lanes.length];
  const job = lane.tail.then(async () => {
    let worker;
    const read = (image, params) => withOcrDeadline(()=>worker.recognize(image,params));
    const set = params => withOcrDeadline(()=>worker.setParameters(params));
    try {
      const image = preprocess(buffer);
      if(!image) return {text:'',error:'图片为纯色，未读到文字，请核验原图',confidence:0,cacheable:true};
      worker = await getWorker(lane);
      await set({tessedit_pageseg_mode:'3',user_defined_dpi:'300'});
      let selectedImage = image, preparedContrast;
      const cleanImage=()=>preparedContrast===undefined?(preparedContrast=improveScan(image)):preparedContrast;
      let data = (await read(image)).data;
      if (!String(data?.text || '').trim() || Number(data.confidence) < 55) {
        await set({tessedit_pageseg_mode:'11'});
        const spare = (await read(image,{rotateAuto:true})).data;
        if (String(spare?.text || '').trim() && (!String(data?.text || '').trim() || spare.confidence > data.confidence)) data = spare;
      }
      if (!indexOnly && (scoreScan(data) < 89 || !/\p{Script=Han}/u.test(String(data?.text || '')))) {
        const clean = cleanImage();
        if (clean) {
          await set({tessedit_pageseg_mode:'11'});
          try {
            const enhanced = (await read(clean,{rotateAuto:true})).data;
            if (scoreScan(enhanced) > scoreScan(data)) { data = enhanced; selectedImage = clean; }
          } catch(error) { if(error.code==='LOCAL_OCR_DEADLINE') throw error; }
        }
      }
      if (!indexOnly && scoreScan(data) < 87) {
        const sharp = cleanImage() || image;
        const hints = (() => { try { return nativeImage.createFromBuffer(image).getSize(); } catch { return {}; } })();
        const turns = hints.height > hints.width ? [1,3,2] : [2,1,3];
        for (const angle of turns) {
          const rotated = rotateScanQuarter(sharp, angle);
          if (!rotated) continue;
          try {
            await set({tessedit_pageseg_mode:'11'});
            const candidate = (await read(rotated)).data;
            if (scoreScan(candidate) >= scoreScan(data) + 3) { data = candidate; selectedImage = rotated; }
            if (scoreScan(data) >= 95) break;
          } catch(error) { if(error.code==='LOCAL_OCR_DEADLINE') throw error; }
        }
      }
      const text = String(data?.text || '').trim();
      const confidence = Number(data?.confidence)||0;
      const weak = scoreScan(data) < 89 || /^\s*\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s*$/m.test(text);
      return {text,error:null,confidence,weak,selectedImage};
    } catch (error) {
      if(error.code==='LOCAL_OCR_DEADLINE' && worker){
        lane.worker=null;
        Promise.resolve().then(()=>worker.terminate()).catch(()=>{});
      }
      return {text:'',error:error.message || String(error),confidence:0};
    }
  });
  lane.tail = job.catch(() => {});
  return indexOnly ? job.then(({ text, error, confidence, cacheable }) => ({ text, error, confidence, cacheable }))
    : job.then(result => reviewOcrResult(result, buffer));
}

async function getOrRecognize(buffer, cacheDir, hash, indexOnly) {
  if(!cacheDir)return recognizeImage(buffer, indexOnly);
  const revision = indexOnly ? 'search-v2' : await cacheRevision();
  const file = path.join(cacheDir, revision + '-' + hash + '.json');
  try {
    const hit=JSON.parse(await fs.readFile(file,'utf8'));
    if(hit && typeof hit.text==='string' && Number.isFinite(hit.confidence) &&
      ((hit.text && !hit.error) || (hit.cacheable && typeof hit.error==='string'))) return {...hit,reused:true};
  } catch {}
  const result=await recognizeImage(buffer, indexOnly);
  if((result.text && !result.error && !result.degraded) || result.cacheable){
    const temp=file+'.'+require('node:crypto').randomUUID()+'.tmp';
    try{await fs.writeFile(temp,JSON.stringify(result),{flag:'wx',encoding:'utf8'});await fs.rename(temp,file);}
    catch{await fs.unlink(temp).catch(()=>{});}
  }
  return result;
}

async function runBatch(list, load, nameOf, options = {}) {
  let cacheDir=options.cacheDir;
  let finished=0, reused=0, last=0;
  function report(force){
    if(!force && Date.now()-last<180)return;
    last=Date.now();
    try {
      options.report?.({
        stage: 'ocr',
        done: finished,
        total: list.length,
        readWithoutWarnings: succeeded - warnings.length,
        readWithWarnings: warnings.length,
        unread: errors.length,
        reused,
        pending: errors.length + warnings.length,
        parallel: Math.min(limit, list.length),
        parallelMax,
        limitReason: list.length > limit ? budget.reason : '',
      });
    } catch {}
  }
  const parts = [], errors = [], warnings = [], evidence = [];
  const successful = options.batchReuse || new Map();
  let next = 0, succeeded = 0;
  report(true);
  if(cacheDir){try{await fs.mkdir(cacheDir,{recursive:true});}catch{cacheDir=null;}}
  // Keep the first engine busy while the second engine checks a different image.
  const pipelineSlots=Math.min(list.length,limit+(limit>1 ? 2 : 1));
  await Promise.all(Array.from({length:pipelineSlots},async () => {
    while (next < list.length) {
      const i = next++;
      const item = list[i];
      try {
        const buffer = await load(item);
        const hash = createHash('sha256').update(buffer).digest('hex');
        let result = successful.get(hash);
        const repeated=Boolean(result);
        if (!result) {
          result = getOrRecognize(buffer,cacheDir,hash,options.indexOnly === true);
          successful.set(hash,result);
        }
        const {text,error,confidence,warning,cacheable,reused:cached,engine,fields,verified,pending} = await result; if(repeated || cached) reused++;
        if (error || !text) {
          if(!cacheable) successful.delete(hash);
          throw new Error(error || '未读到文字，请核验原图');
        }
        const reason = warning || (confidence < 55 ? '识别置信度不足' : '');
        if(reason) warnings.push({index:i+1,reason});
        parts[i] = '【图片 ' + (i+1) + '】' + (reason ? '【待核验：'+reason+'】' : '') + '\n' + text;
        evidence[i] = { index: i + 1, text, warning: reason, engine, fields, verified, pending };
        succeeded++;
      } catch (error) { errors.push({index:i+1,name:nameOf(item,i),reason:error.message || String(error)}); }
      finally { finished++; report(finished===list.length); }
    }
  }));
  errors.sort((a,b)=>a.index-b.index);
  warnings.sort((a,b)=>a.index-b.index); return {text:parts.filter(Boolean).join('\n\n'),errors,warnings,total:list.length,succeeded,evidence:evidence.filter(Boolean)};
}
function recognizeImageFiles(filePaths, options = {}) {
  const max = options.maxImages === Infinity ? Infinity : Math.min(Number(options.maxImages) || 30,60);
  return runBatch(filePaths.slice(0,max),file => fs.readFile(file),file => file ? path.basename(file) : '未提取图片',options);
}
function recognizeImageBuffers(buffers, options = {}) {
  return runBatch(buffers, buffer => buffer, (_, index) => '第 ' + (index + 1) + ' 张', options);
}

function recognizeImageDataUrls(dataUrls, options = {}) {
  const max = options.maxImages === Infinity ? Infinity : Math.min(Number(options.maxImages) || 30,60);
  return runBatch(dataUrls.slice(0,max),item => {
    const match = /^data:[^;]+;base64,(.+)$/.exec(item);
    if (!match) throw new Error('图片编码无效');
    return Buffer.from(match[1],'base64');
  },(_,i)=>'第 '+(i+1)+' 张',options);
}
function formatOcrErrors(errors, total) {
  if (!errors.length) return '';
  return '本地 OCR：'+errors.length+'/'+total+' 张未读出文字，请核验原图。'+
    errors.slice(0,5).map(e=>'\n第 '+e.index+' 张：'+e.reason).join('');
}
module.exports = { recognizeImage, recognizeImageFiles, recognizeImageBuffers, recognizeImageDataUrls, getWorker, formatOcrErrors };
