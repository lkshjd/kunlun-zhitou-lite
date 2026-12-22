export async function readSlides(file:File){
  const {default:Zip}=await import('jszip');
  const archive=await Zip.loadAsync(file);
  const slides=archive.file(/^ppt\/slides\/slide\d+\.xml$/).sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true}));
  const pages:string[]=[];
  const xml=new DOMParser();
  for(const part of slides){
    const doc=xml.parseFromString(await part.async('string'),'application/xml');
    if(doc.querySelector('parsererror'))throw Error('无法读取演示文稿，请另存为 PPTX。');
    const paragraphs=Array.from(doc.getElementsByTagNameNS('*','p'),p=>
      Array.from(p.getElementsByTagNameNS('*','t'),r=>r.textContent).join(''));
    pages.push(paragraphs.join('\n'));
  }
  if(!pages.some(s=>s.trim()))throw Error('演示文稿没有可读文字，请转为 PDF 后识别。');
  return pages.map((s,i)=>'【第'+(i+1)+'页】\n'+s).join('\n\n');
}

export async function readImage(file:File){
  const {createWorker,OEM}=await import('tesseract.js');
  const base=new URL('./desk-ocr/',location.href);
  const worker=await createWorker(['chi_sim','eng'],OEM.LSTM_ONLY,{
    langPath:base.href,workerPath:new URL('worker.min.js',base).href,
    corePath:new URL('tesseract-core-lstm.wasm.js',base).href,
    workerBlobURL:false,cacheMethod:'none',errorHandler:()=>{}
  });
  try{
    const result=await worker.recognize(file);
    if(!result.data.text.trim())throw Error('未识别到图片文字，请提供清晰的原件。');
    return '【第1页】\n'+result.data.text.trim();
  }finally{await worker.terminate()}
}
