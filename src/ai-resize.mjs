// Keep the preferred width independent of a temporary narrow window. The
// reader can have a 20vw navigation column, and Studio reserves 400px.
export function aiDockWidth(viewport, preferred, studio = false) {
  const room = studio ? viewport - 400 : Math.floor(viewport * .8) - 200;
  const max = Math.max(280, Math.min(1000, room));
  const auto = Math.min(480, Math.round(viewport * .45));
  const requested = Number.isFinite(preferred) ? preferred : auto;
  return { width: Math.max(280, Math.min(max, Math.round(requested))), max };
}

export function installAIResize(desktop) {
  const handle=document.createElement('div');
  handle.className='ai-resize-handle';handle.tabIndex=0;
  handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');handle.setAttribute('aria-label','调整 AI 侧栏宽度');
  document.body.append(handle);
  const readWidth=()=>Number(localStorage.getItem('folio-ai-width'))||null;
  let preferred=readWidth(), width, drag=null;
  function layout() {
    const studio=document.body.classList.contains('studio-active');
    const size=aiDockWidth(innerWidth,preferred,studio);
    width=size.width;
    document.body.style.setProperty('--ai-width',width+'px');
    const r=document.querySelector(studio?'.studio-ai-dock':'.inspector').getBoundingClientRect();
    Object.assign(handle.style,{left:(r.left-5)+'px',top:r.top+'px',height:r.height+'px'});
    handle.setAttribute('aria-valuemin','280');handle.setAttribute('aria-valuemax',String(size.max));handle.setAttribute('aria-valuenow',String(width));
  }
  function save() {
    preferred=width;
    localStorage.setItem('folio-ai-width',String(width));
  }
  handle.onpointerdown=e=>{
    if(e.button!==0 || drag)return;
    const events=new AbortController();
    drag={id:e.pointerId,x:e.clientX,width,preferred,events};
    // Hiding the native chat view can reset Chromium pointer capture.
    // Follow this pointer in the host until its release, even over the PDF.
    const options={capture:true,signal:events.signal};
    document.addEventListener('pointermove',move,options);
    document.addEventListener('pointerup',end,options);
    document.addEventListener('pointercancel',end,options);
    window.addEventListener('blur',()=>end({pointerId:e.pointerId}),{signal:events.signal});
    handle.setPointerCapture(e.pointerId);
    desktop.aiOverlay(true);
    document.body.classList.add('ai-resizing');
    e.preventDefault();
  };
  const move=e=>{
    if(drag?.id!==e.pointerId || (e.pointerType==='mouse' && !(e.buttons&1)))return;
    preferred=drag.width+drag.x-e.clientX;
    layout();
  };
  const end=e=>{
    if(drag?.id!==e.pointerId)return;
    if(e.type==='pointerup' && width!==drag.width)save();
    else {preferred=drag.preferred;layout();}
    drag.events.abort();
    drag=null;
    document.body.classList.remove('ai-resizing');
    desktop.aiOverlay(false);
  };
  handle.onkeydown=e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();preferred=e.key==='Home'?280:e.key==='End'?1000:width+(e.key==='ArrowLeft'?1:-1)*(e.shiftKey?50:10);layout();save();};
  handle.ondblclick=()=>{preferred=null;localStorage.removeItem('folio-ai-width');layout();};
  new ResizeObserver(()=>layout()).observe(document.querySelector('main'));
  new ResizeObserver(()=>layout()).observe(document.querySelector('.inspector'));
  window.addEventListener('resize',()=>layout());layout();
  window.addEventListener('folio-studio-visibility',()=>requestAnimationFrame(layout));
  window.addEventListener('storage',e=>{if(e.key==='folio-ai-width'){preferred=readWidth();layout();}});
}
