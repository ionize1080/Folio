import {t} from "./i18n.mjs";

// Keep text selection native. The link outlines never intercept a text drag,
// pen gesture, editor handle or hand tool. Keyboard users can Tab to a link.
export function installReadingLinks(surface,{read,navigate}) {
  const {host}=surface;
  let current,hover,press;
  const cache=new Map(),index=new WeakMap();
  function enabled(){
    return !surface.space&&!surface.hand&&!surface.s.busy&&
      !host.classList.contains("drawing-annotation")&&
      !document.body.matches(".page-edit-mode,.image-edit-mode,.object-select-mode");
  }
  function hit(event) {
    if(event.altKey||event.shiftKey||event.ctrlKey||event.metaKey||!enabled())return;
    const el=document.elementFromPoint(event.clientX,event.clientY);
    const page=el?.closest(".pdf-page");
    if(!page || !index.has(page) || el.closest(".page-edit-layer,.draw.active,button,input,textarea,[contenteditable]"))return;
    const box=page.getBoundingClientRect(),links=index.get(page);
    const x=(event.clientX-box.left)*links.width/box.width;
    const y=(event.clientY-box.top)*links.height/box.height;
    const candidates=links.bands.get(Math.floor(64*y/links.height));
    return candidates?.find(r=>x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom&&(!r.polygons||r.polygons.some(poly=>inside(poly,x,y))));
  }
  function highlight(next){
    if(next===hover)return;
    if(hover){
      hover.anchor.classList.remove("hit");
      hover.page.classList.remove("has-link-hover");
    }
    hover=next;
    if(next){
      next.anchor.classList.add("hit");
      next.page.classList.add("has-link-hover");
    }
  }
  host.addEventListener("pointermove",e=>{
    if(press&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>4)press=null;
    if(!e.buttons)highlight(hit(e));
    else highlight();
  },{passive:true});
  host.addEventListener("pointerleave",()=>highlight());
  host.addEventListener("scroll",()=>{highlight();press=null;},{passive:true});
  host.addEventListener("pointerdown",e=>{
    const item=e.button===0 && hit(e);
    press=item?{x:e.clientX,y:e.clientY,item,id:e.pointerId}:null;
  },true);
  host.addEventListener("pointercancel",()=>{press=null;highlight();});
  host.addEventListener("pointerup",e=>{
    const start=press;
    press=null;
    if(start?.id!==e.pointerId||Math.hypot(e.clientX-start.x,e.clientY-start.y)>4||hit(e)!==start.item)return;
    highlight();
    navigate(start.item.target);
  });
  surface.mountLinks=async(entry,page)=>{
    const pdf=surface.s.pdf;
    if(current!==pdf){cache.clear();current=pdf;highlight();press=null;}
    if(!surface.s.info?.pages?.[page-1]?.hasAnnotations)return;
    if(!cache.has(page)){
      if(cache.size>=80)cache.delete(cache.keys().next().value);
      cache.set(page,read(page));
    }
    let rows;
    try{rows=await cache.get(page);}
    catch{if(current===pdf)cache.delete(page);return;}
    if(!rows?.length||entry.cancelled||surface.s.pdf!==pdf)return;
    const {shell,viewport:vp}=entry;
    const {width,height}=vp,bands=new Map();
    index.set(shell,{width,height,bands});
    const box=document.createElement("div");
    box.className="pdf-navigation";
    for(const {rect,quad,target,label} of rows) {
      const [x,y,u,v]=vp.convertToViewportRectangle(rect);
      const left=Math.max(0,Math.min(x,u)),right=Math.min(width,Math.max(x,u));
      const top=Math.max(0,Math.min(y,v)),bottom=Math.min(height,Math.max(y,v));
      if(!(right>left&&bottom>top))continue;
      const anchor=document.createElement("a");
      anchor.tabIndex=0;
      anchor.setAttribute("role","link");
      const hint=target.uri|| (target.remote?t("打开 PDF · {0}",[target.remote.file]):t("转到第 {0} 页",[target.page]));
      if(target.uri)anchor.title=target.uri;
      anchor.ariaLabel=label?label+" · "+hint:hint;
      anchor.style.cssText="left:"+left+"px;top:"+top+"px;width:"+(right-left)+"px;height:"+(bottom-top)+"px";
      anchor.onkeydown=e=>{
        if(e.key!=="Enter"||!enabled())return;
        e.preventDefault();e.stopPropagation();
        if(!e.repeat)navigate(target);
      };
      anchor.onclick=e=>{if(e.detail===0&&enabled())navigate(target);};
      box.append(anchor);
      const item={page:shell,anchor,target,left,right,top,bottom,polygons:regions(vp,rect,quad)};
      for(let j=Math.floor(64*top/height);j<=Math.floor(64*bottom/height);j++){
        if(!bands.has(j))bands.set(j,[]);
        bands.get(j).unshift(item);
      }
    }
    shell.insertBefore(box,entry.marks);
  };
}

function regions(vp,[x,y,u,v],points) {
  if(!points?.length)return null;
  const result=[];
  for(let i=0;i<points.length;i+=8) {
    const quad=[];
    for(let j=i;j<i+8;j+=2){
      const a=points[j],b=points[j+1];
      if(a<Math.min(x,u)||a>Math.max(x,u)||b<Math.min(y,v)||b>Math.max(y,v))return null;
      quad.push(vp.convertToViewportPoint(a,b));
    }
    // Normalize both ISO winding order and the widely used Z ordering.
    const cx=quad.reduce((n,p)=>n+p[0],0)/4,cy=quad.reduce((n,p)=>n+p[1],0)/4;
    quad.sort((a,b)=>Math.atan2(a[1]-cy,a[0]-cx)-Math.atan2(b[1]-cy,b[0]-cx));
    result.push(quad);
  }
  return result;
}

function inside(poly,x,y) {
  let positive=false,negative=false;
  for(let i=0;i<4;i++){
    const [a,b]=poly[i],[c,d]=poly[(i+1)%4];
    const cross=(c-a)*(y-b)-(d-b)*(x-a);
    if(cross<0)negative=true;
    if(cross>0)positive=true;
  }
  return positive!==negative;
}
