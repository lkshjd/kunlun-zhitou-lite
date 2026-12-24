import type {Fields} from './records';
const mm=96/25.4;
type Heading={title:string;level:number;page:number};
export function sectionEnds(toc:Heading[],count:number){
  const ends:Record<string,number>=Object.create(null);
  const seen=new Map<string,number>();
  for(const h of toc)seen.set(h.title,(seen.get(h.title)||0)+1);
  let end=count;
  for(let i=toc.length-1;i>=0;i--){
    const h=toc[i],next=toc[i+1];
    if(seen.get(h.title)===1){
      if(h.page<=end)ends[h.title]=end;
      else if(next?.page===h.page&&next.level>h.level&&/^[（(](一|1)[）)]/.test(next.title)&&ends[next.title])ends[h.title]=ends[next.title];
    }
    end=h.page-1;
  }
  return ends;
}
export function sectionBreaks(blocks:{kind:string;text:string;flow?:boolean}[]){
  const starts=new Set<number>();
  const heads=blocks.flatMap((b,i)=>/^h[12]$/.test(b.kind)&&!b.flow?[i]:[]);
  const titles=heads.map(i=>blocks[i].text.replace(/\s/g,''));
  if(!titles.some(s=>/投标函|投标文件|投标书|商务标/.test(s)))return starts;
  if(titles.slice(0,2).some(s=>s.includes('技术标'))&&!titles.some(s=>s.includes('投标函')))return starts;
  heads.forEach((i,j)=>{
    if(!j)return;
    const n=i-heads[j-1]-1,prev=blocks[i-1];
    if(n&&!(n===1&&prev.kind==='p'&&prev.text.length<120&&/不适用|不评审|无此项/.test(prev.text)))starts.add(i);
  });
  return starts;
}
export function attachments(items:Fields[],count:number,anchors:Record<string,number>){
  const after=new Map<number,Fields[]>(),replace=new Map<number,Fields>(),skip=new Set<number>(),fallback:string[]=[];
  for(const item of items){
    let at=Number(item.page);
    if(item.mode==='after'){
      if(item.tail)at=count;
      if(item.sectionEnd){
        at=anchors[item.sectionEnd]||count;
        if(!anchors[item.sectionEnd])fallback.push(item.name);
      }
      if(!Number.isInteger(at)||at<0||at>count)throw Error('补件位置超出正文页数，请核对 '+item.name);
      after.set(at,[...after.get(at)||[],item]);
    }else if(item.mode==='replace'){
      const end=Number(item.end??at);
      if(!Number.isInteger(at)||!Number.isInteger(end)||at<1||end<at||end>count)throw Error('替换页码无效，请核对 '+item.name);
      for(let i=at;i<=end;i++){
        if(skip.has(i))throw Error('替换范围重叠，请核对 '+item.name);
        skip.add(i);
      }
      replace.set(at,item);
    }else throw Error('请选择插入或替换补件。');
  }
  for(const n of after.keys())if(skip.has(n)&&!replace.has(n))throw Error('补件插入点在已删除的范围内。');
  const positions:Record<number,number>={},inserts:Record<number,Fields>={},order:(Fields|number)[]=[];
  let total=0;
  function add(item:Fields){
    order.push(item);
    if(!(item.count>0&&item.count<=4000))throw Error('请核对补件页数。');
    for(let page=1;page<=item.count;page++)inserts[++total]={key:item.key,page,name:item.name};
  }
  for(let i=0;i<=count;i++){
    if(i){
      if(replace.has(i)){positions[i]=total+1;add(replace.get(i)!)}
      else if(skip.has(i))positions[i]=positions[i-1];
      else {positions[i]=++total;order.push(i)}
    }
    for(const a of after.get(i)||[])add(a);
  }
  return {positions,inserts,total,order,fallback,warning:skip.size?'含页面替换，请在分页预览核对整卷。':fallback.length?'部分附件的章节已改名，暂排卷末，请核对。':''};
}

// Find the first character on the next visual line. Ranges use UTF-16 offsets,
// matching Text.splitText in the single editable surface.
function lineBreaks(node:HTMLElement,room:number,full:number){
  const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
  const runs:{node:Text;start:number;end:number}[]=[];
  let length=0;
  for(let t=walker.nextNode() as Text|null;t;t=walker.nextNode() as Text|null){
    if(t.length)runs.push({node:t,start:length,end:length+=t.length});
  }
  if(!length)return [];
  const rect=node.getBoundingClientRect(),range=document.createRange();
  function at(i:number){
    const run=runs.find(r=>i<r.end)!;
    range.setStart(run.node,i-run.start);range.setEnd(run.node,i-run.start+1);
    return range.getBoundingClientRect();
  }
  const first=at(0),leading=Math.max(0,first.top-rect.top);
  const points:{offset:number;y:number}[]=[];
  let start=0,base=rect.top;
  while(rect.bottom>base+room+.25){
    let lo=start,hi=length;
    while(lo<hi){
      const mid=(lo+hi)>>1;
      if(at(mid).bottom+leading<=base+room+.25)lo=mid+1;
      else hi=mid;
    }
    if(lo<=start||lo===length)break;
    base=at(lo).top-leading;
    points.push({offset:lo,y:base-rect.top});
    start=lo;room=full;
  }
  return points;
}
function headerCount(table:HTMLTableElement,original:Fields){
  const head=table.rows[0];
  if(!head)return 0;
  const repeat=original.printStyle?.fmt?.headers??['序号','编号','章节','项目','项目或指标','核对项目','核对范围','事项','需附资料'].includes(head.cells[0]?.textContent?.trim()||'');
  return repeat?Math.max(1,...Array.from(head.cells,c=>c.rowSpan)):0;
}
function key(s:string){return s.replace(/\s/g,'').replace(/^(?:第[一二三四五六七八九十\d]+章|[一二三四五六七八九十\d]+[、.．])/,'')}
export function pagination(p:Fields={}){
  const root=document.getElementById('writer')||document.getElementById('auditWriter');
  if(!root)throw Error('请先打开正文编辑器。');
  const nodes:HTMLElement[]=(window as any).PaperNodes();
  const options={...JSON.parse(root.querySelector<HTMLElement>('[data-sheet]')?.dataset.sheet||'{}'),...JSON.parse(root.dataset.pageOptions||'{}')};
  const height=options.size==='Letter'?1056:1123,top=(options.top||25)*mm,bottom=height-(options.bottom||25)*mm;
  const width=options.size==='Letter'?816:794;
  // Normal paragraphs have only external page margins. Their border-box
  // height is independent of those margins, so reuse the current layout.
  const inline=root.id==='writer' && root.parentElement?.classList.contains('printStack') &&
    !root.querySelector('table,figure,img,.printSplit,.contentsLine') &&
    nodes.every(node=>/^(P|DIV|H[1-9])$/.test(node.nodeName));
  const stack=document.createElement('div'),copy=inline?root:root.cloneNode(false) as HTMLElement;
  stack.className='printStack';
  stack.style.cssText='position:fixed;left:-20000px;top:0;visibility:hidden;pointer-events:none;width:'+width+'px';
  if(inline)root.parentElement!.style.width=width+'px';
  else {copy.id='writer';copy.removeAttribute('contenteditable')}
  copy.style.paddingLeft=(options.left||26)*mm+'px';copy.style.paddingRight=(options.right||26)*mm+'px';
  copy.style.setProperty('--proof-height',Math.min(844,bottom-top-62)+'px');
  const blocks=inline?nodes:nodes.map((node,i)=>{
    const b=node.cloneNode(true) as HTMLElement;
    if(b instanceof HTMLTableElement){
      if(b.querySelector('[data-continuation]'))(window as any).layoutPaperRows(b);
      const style=(nodes[i] as any).printStyle||{};
      b.style.setProperty('--table-size',(style.z||(b.rows[0]?.cells.length>=5?12:16))+'px');
      b.style.setProperty('--table-align',style.a||'center');
      b.classList.add('splitTable');
    }
    copy.append(b);
    return b;
  });
  // Restore normal geometry before measuring a previously collapsed empty tail.
  copy.querySelectorAll('[data-empty-tail]').forEach(node=>node.removeAttribute('data-empty-tail'));
  if(!inline){
    copy.querySelectorAll('.printSplit').forEach(x=>x.remove());
    copy.querySelectorAll<HTMLElement>('[style]').forEach(x=>{
      for(const prop of ['--gap','--tableSpace','--rowTop','--rowHeight'])x.style.removeProperty(prop);
    });
    stack.append(copy);document.body.append(stack);
  }
  try{
    const info=blocks.map(b=>({kind:b.nodeName.toLowerCase(),text:b.textContent||'',flow:!!b.dataset?.flowHeading}));
    const rowCuts:Record<number,[number,number[][]][]>={};
    const forced=sectionBreaks(info),marks:number[][]=[],toc:Heading[]=[],starts:number[]=[];
    const refs:Record<number,(number|string)[]>={},text:string[][]=[[]];
    // Trailing paste padding must not create extra sheets. Keep every paragraph
    // in the editable document, including intentional breaks and image-only pages.
    let tailStart=blocks.length,emptyTail=blocks.length;
    while(tailStart>0){
      const b=blocks[tailStart-1];
      if(!b.matches('p,div')||info[tailStart-1].text.trim()||b.dataset.pageBreak||b.style.breakBefore==='page'||
        b.matches('.proofPicture,.contentsLine')||b.querySelector('img,svg,canvas,table,hr,video,object,iframe'))break;
      tailStart--;
    }
    let page=1,y=top;
    function next(){page++;text.push([]);y=top}
    const mark=(i:number,row=0,offset=0)=>marks.push([i,row,page,y*.75,offset]);
    for(const [i,b] of blocks.entries()){
      if(!(b instanceof HTMLElement))continue;
      const isTitle=/^H[1-9]$/.test(b.tagName);
      const h=b.getBoundingClientRect().height;
      if(i>=tailStart&&i>0&&(y+h>bottom||blocks[i-1].matches('.proofPicture'))){
        emptyTail=i;
        break;
      }
      const following=i+1<tailStart?blocks[i+1]:undefined;
      const keep=isTitle||JSON.parse(b.dataset.tenderStyle||'{}').keep;
      const space=keep&&following instanceof HTMLElement?Math.min(64,following.offsetHeight):0;
      const splittable=b.matches('p,div')&&!b.querySelector('img')&&!b.classList.contains('contentsLine')&&h>48;
      if(y>top&&(forced.has(i)||b.dataset.pageBreak||b.style.breakBefore==='page'||b.matches('.proofPicture')||blocks[i-1]?.classList?.contains('proofPicture')))next();
      if(b instanceof HTMLTableElement){
        const header=headerCount(b,nodes[i]);
        const room=bottom-top-Array.from(b.rows).slice(0,header).reduce((n,r)=>n+r.getBoundingClientRect().height,0);
        // Only split simple text rows. Merged cells and images need their own geometry.
        if(room>100&&!Array.from(b.querySelectorAll<HTMLTableCellElement>('td,th')).some(c=>c.rowSpan!==1||c.colSpan!==1)){
          Array.from(b.rows).forEach((r,j)=>{
            if(j<header||r.getBoundingClientRect().height<=room||r.querySelector('img,div,p')||Array.from(r.cells).some(c=>c.textContent?.trim()&&c.querySelector('br:not(:last-child)')))return;
            const cuts=Array.from(r.cells,cell=>{
              const prev=cell.style.verticalAlign;
              cell.style.verticalAlign='top';
              const offsets=lineBreaks(cell,room-24,room-24).map(c=>c.offset);
              cell.style.verticalAlign=prev;
              return offsets;
            });
            if(cuts.some(v=>v.length))(rowCuts[i]??=[]).push([j,cuts]);
          });
          if(rowCuts[i])(window as any).layoutPaperRows(b,rowCuts[i]);
        }
        const rows=Array.from(b.rows);
        const heights=rows.map(r=>r.getBoundingClientRect().height);
        const sum=(start:number,n:number)=>heights.slice(start,start+n).reduce((a,v)=>a+v,0);
        const repeat=sum(0,header);
        rows.forEach((r,j)=>{
          const group=Math.max(1,...Array.from(r.cells,c=>c.rowSpan),j===0?header+1:1);
          if(y>top&&y+sum(j,group)>bottom&&(!j||j>=header)){next();if(j)y+=repeat}
          if(!j)starts[i]=page;
          mark(i,j);y+=heights[j];
          text[page-1].push([...r.cells].map(c=>c.textContent).join(' | '));
        });
        continue;
      }
      if(y>top&&y+h+space>bottom&&(!splittable||bottom-y<Math.max(48,parseFloat(getComputedStyle(b).lineHeight)*2)))next();
      starts[i]=page;mark(i);
      if(isTitle)toc.push({title:info[i].text.trim(),level:+b.tagName[1],page});
      const cuts=y+h>bottom&&splittable?lineBreaks(b,bottom-y,bottom-top):[];
      let pos=0,used=0;
      for(const cut of cuts){
        text[page-1].push(info[i].text.slice(pos,cut.offset));
        next();mark(i,0,cut.offset);pos=cut.offset;used=cut.y;
      }
      text[page-1].push(info[i].text.slice(pos));y+=h-used;
    }
    const anchors=sectionEnds(toc,page);
    const plan=attachments(p.items||[],page,anchors);
    const nodeIndex=new Map(nodes.map((node,i)=>[node,i]));
    nodes.forEach((node,i)=>{
      const index=nodeIndex.get((node as any).targetHeading);
      if(index!==undefined)refs[i]=[plan.positions[starts[index]]];
      if(!(node instanceof HTMLTableElement))return;
      const rows=[...node.rows],first=rows[0];
      if(!first)return;
      const label=[...first.cells].map(c=>c.textContent?.trim()).join('|');
      if(!['章节|内容','编号|证明材料|页数'].includes(label))return;
      refs[i]=['整卷页',...rows.slice(1).map(r=>{
        if(label==='章节|内容'){
          const h=toc.find(x=>key(x.title)===key(r.cells[1]?.textContent||''));
          return h?plan.positions[h.page]:'';
        }
        const matches=Object.entries(plan.inserts).filter(([,v])=>v.page===1&&v.name.split(' ')[0]===r.cells[0]?.textContent?.trim());
        return matches.length===1?+matches[0][0]:'';
      })];
    });
    return {...plan,anchors,marks,rowCuts,emptyTail,count:page,refs,body:text.map(x=>x.join('\n'))};
  }finally{stack.remove()}
}
