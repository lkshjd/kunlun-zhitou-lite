// The printed PDF consists of page images. Keep the source text rectangles for
// the review viewer without embedding invisible or duplicate text in the PDF.
export type Span={start:number;end:number;box:number[]};
export type PageText={text:string;spans:Span[]};
export const normalize=(s:string)=>s.normalize('NFKC').replace(/\s/g,'').toLowerCase();
export function captureText(order:(number|object)[]){
  const root=document.querySelector('#writer'),pages:Record<number,PageText>={};
  if(!root)return pages;
  const cards=Array.from(document.querySelectorAll('.printCard:not(.inlineProof)'),c=>c.getBoundingClientRect());
  let page=0;
  const visible=new Map<number,number>();
  for(const n of order){
    if(typeof n==='number')visible.set(n-1,++page);
    else page+=Number((n as {count:number}).count);
  }
  const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),range=document.createRange();
  let index=0;
  for(let node=walk.nextNode() as Text|null;node;node=walk.nextNode() as Text|null){
    if(!node.data.trim())continue;
    range.selectNodeContents(node);
    let offset=0;
    for(const rect of range.getClientRects()){
      if(!rect.width||!rect.height)continue;
      while(index<cards.length-1&&rect.top>=cards[index].bottom)index++;
      while(index>0&&rect.top<cards[index].top)index--;
      const card=cards[index];
      let lo=offset,hi=node.length;
      while(lo<hi){
        const mid=(lo+hi)>>1;
        range.setStart(node,mid);range.setEnd(node,mid+1);
        if(range.getBoundingClientRect().top<rect.bottom-1)lo=mid+1;else hi=mid;
      }
      const part=normalize(node.data.slice(offset,lo));offset=lo;
      const n=visible.get(index);
      if(!part||!n)continue;
      const data=pages[n]??={text:'',spans:[]};
      const start=data.text.length;
      data.text+=part;
      data.spans.push({start,end:data.text.length,box:[(rect.left-card.left)/card.width,(rect.top-card.top)/card.height,rect.width/card.width,rect.height/card.height]});
    }
  }
  return pages;
}
