import {icons} from "./icons.mjs";
import {guideIndex,alignDrag} from "./frame-guides.mjs";
import {changeFrame,frameBox,frameBoundsOnPage,framePose,pivotNames,referencePoint,rotatePose,unitTransform} from "./frame-transform.mjs";

const pinLabels=["左上","上中","右上","左中","中心","右中","左下","下中","右下"];
const n=value=>Number(value.toFixed(3));
const ready=m=>!!m && !m.frames && !m.cell;

export function installFrameTools({bar,frame,layer,viewport,listen,current,point,scale,userUnit=1,enabled,commit,close,toggle,undo}) {
  const button=document.createElement("button");
  button.id="pe-transform";
  button.disabled=true;
  button.innerHTML='<i data-icon="transform"></i><span>变换</span>';
  button.title="位置、尺寸和旋转";
  bar.querySelector("#pe-more").after(button);
  const panel=document.createElement("aside");
  panel.className="pe-transform-panel";
  panel.hidden=true;
  panel.setAttribute("aria-label","文本框变换");
  const field=(key,label,unit,min,max,step)=>`<label><span>${label}</span>
      <span class="pt-measure"><input id="pe-t-${key}" data-measure="${key}" type="number"
        min="${min}" max="${max}" step="any" data-tick="${step}" aria-label="${label}">
      <span translate="no">${unit}</span></span></label>`;
  panel.innerHTML=`
    <div class="pe-panel-heading">
      <strong title="拖动移动面板，双击复位">变换</strong>
      <select id="pe-t-unit" aria-label="位置与尺寸单位" title="位置与尺寸单位">
        <option translate="no">pt</option><option translate="no">mm</option><option translate="no">cm</option><option translate="no">in</option>
      </select>
      <button id="pe-transform-close" aria-label="关闭变换面板"><i data-icon="close"></i></button>
    </div>
    <section class="pt-position">
      <div class="pt-anchor"><span>参考点</span><div role="group" aria-label="变换参考点" class="pt-pins">
        ${pivotNames.map((key,i)=>`<button data-pivot="${key}" title="${pinLabels[i]}" aria-label="${pinLabels[i]}"></button>`).join("")}
      </div></div>
      <div class="pt-pair">
        ${field("x","X","pt",-28800,28800,1)}
        ${field("y","Y","pt",-28800,28800,1)}
      </div>
      <div class="pt-center">
        <button data-place="x" title="在页面水平居中" aria-label="在页面水平居中"><i data-icon="align-page-x"></i></button>
        <button data-place="y" title="在页面垂直居中" aria-label="在页面垂直居中"><i data-icon="align-page-y"></i></button>
      </div>
    </section>
    <section class="pt-size">
      <div class="pt-twin">
        ${field("width","宽度","pt",1,14400,1)}
        <button id="pe-t-ratio" title="锁定宽高比，拖动时也可按住 Ctrl" aria-label="锁定宽高比" aria-pressed="false">
          <i data-icon="ratio-free"></i><i data-icon="ratio-locked"></i>
        </button>
        ${field("height","高度","pt",1,14400,1)}
      </div>
      <div class="pt-options">
        <button id="pe-t-bind" aria-pressed="false"><i data-icon="unlink"></i><i data-icon="link"></i><span>缩放时同步文字</span></button>
        <button id="pe-t-guides" aria-pressed="false" title="移动时吸附页面及相邻文本框，按住 Alt 临时关闭">智能对齐</button>
      </div>
      <div class="pt-grid">
        ${field("scaleX","水平缩放","%",1,6400,1)}
        ${field("scaleY","垂直缩放","%",1,6400,1)}
      </div>
      <p class="pt-distortion" hidden>横纵缩放比例不同，字形会拉伸。</p>
    </section>
    <section>
      <div class="pt-grid">
        ${field("angle","旋转","°",-360,360,1)}
        ${field("skew","倾斜","°",-70,70,1)}
      </div>
      <div class="pt-actions">
        <button data-turn="-90" title="逆时针旋转 90°" aria-label="逆时针旋转 90°"><i data-icon="rotate-left"></i></button>
        <button data-turn="90" title="顺时针旋转 90°" aria-label="顺时针旋转 90°"><i data-icon="rotate"></i></button>
        <button data-turn="180" title="旋转 180°" aria-label="旋转 180°"><i data-icon="rotate-half"></i></button>
        <button id="pe-t-reset" title="恢复到此段开始编辑时的位置和尺寸">还原变换</button>
      </div>
    </section>
    <p class="pt-keys">Ctrl 拖动锁定比例，Shift 旋转每次 15°。</p>`;
  bar.append(panel);
  const rotate=document.createElement("button");
  rotate.className="page-edit-rotate";
  rotate.title="拖动旋转，按住 Shift 每次旋转 15°";
  rotate.setAttribute("aria-label","旋转文本框");
  const link=document.createElement("button");
  link.className="page-edit-bind";
  link.title="缩放时同步文字";
  link.setAttribute("aria-label","缩放时同步文字");
  link.innerHTML='<i data-icon="unlink"></i><i data-icon="link"></i>';
  frame.append(rotate,link);
  icons(link);
  // The page and scrollport can each cut off an external handle. Reflect
  // the current button through the frame centre. This also works for
  // rotated pages and skewed frames without moving the PDF zoom anchor.
  let placement=0;
  function placeRotation() {
    if (placement || rotate.hidden || rotate.onpointermove) return;
    placement=requestAnimationFrame(()=>{
      placement=0;
      if (!frame.isConnected || frame.hidden || rotate.hidden || rotate.onpointermove) return;
      const r=rotate.getBoundingClientRect(),f=frame.getBoundingClientRect();
      const v=viewport.getBoundingClientRect(),page=layer.getBoundingClientRect();
      const inside=b=>b.left>=Math.max(v.left,page.left) && b.right<=Math.min(v.right,page.right) &&
        b.top>=Math.max(v.top,page.top) && b.bottom<=Math.min(v.bottom,page.bottom);
      const x=f.left+f.right,y=f.top+f.bottom;
      const opposite={left:x-r.right,right:x-r.left,top:y-r.bottom,bottom:y-r.top};
      const below=rotate.classList.contains("below");
      const upper=below?opposite:r,lower=below?r:opposite;
      rotate.classList.toggle("below",!inside(upper)&&inside(lower));
    });
  }
  listen(viewport,"scroll",placeRotation,{passive:true});
  const readout=document.createElement("output");
  readout.className="page-edit-readout";
  readout.hidden=true;
  readout.setAttribute("translate","no");
  readout.setAttribute("aria-live","off");
  layer.append(readout);
  const q=selector=>panel.querySelector(selector);
  const all=selector=>[...panel.querySelectorAll(selector)];
  const pins=all("[data-pivot]"), measures=all("[data-measure]");
  const ratio=q("#pe-t-ratio"),bind=q("#pe-t-bind"),reset=q("#pe-t-reset"),note=q(".pt-distortion");
  const guides=q("#pe-t-guides"),unit=q("#pe-t-unit");
  let linked=false,lock=false,pin="c",startPose,startOptions,pendingField=null;
  let snapping=false,targets=[],index,source,dragScale;
  const line=direction=>{
    const element=document.createElement("div");
    element.className="page-edit-guide "+direction;
    element.hidden=true;
    element.setAttribute("aria-hidden","true");
    layer.append(element);
    return element;
  };
  const vertical=line("vertical"),horizontal=line("horizontal");
  function startMove() {
    if (!snapping) return;
    const m=current();
    index??=guideIndex(targets,m.pageWidth,m.pageHeight);
    source=frameBoundsOnPage(m);
    dragScale=scale();
  }
  function align(e,offset) {
    if (!snapping || !index || !source || e.altKey) {
      vertical.hidden=horizontal.hidden=true;
      return offset;
    }
    const result=alignDrag(index,source,offset,dragScale,e.shiftKey);
    for (const [el,rule] of [[vertical,result.vertical],[horizontal,result.horizontal]]) {
      el.hidden=!rule;
      if (!rule) continue;
      const upright=el===vertical;
      el.style.left=(upright?rule.pos:rule.from)*dragScale+"px";
      el.style.top=(upright?rule.from:rule.pos)*dragScale+"px";
      el.style[upright?"height":"width"]=(rule.to-rule.from)*dragScale+"px";
    }
    return result;
  }
  const isLength=key=>["x","y","width","height"].includes(key);
  const factor=()=>userUnit*({pt:1,mm:25.4/72,cm:2.54/72,in:1/72}[unit.value]||1);
  function resolution() {
    for (const el of measures) {
      const key=el.dataset.measure;
      if (!isLength(key)) continue;
      el.nextElementSibling.textContent=unit.value;
      el.min=(key==="x"||key==="y"?-28800:1)*factor();
      el.max=(key==="x"||key==="y"?28800:14400)*factor();
      el.dataset.tick=({pt:1,mm:.5,cm:.05,in:.01})[unit.value];
    }
  }
  resolution();
  listen(unit,"change",()=>{resolution();refresh();});
  function setButtons() {
    for(const b of [link,bind]) b.setAttribute("aria-pressed",String(linked));
    ratio.setAttribute("aria-pressed",String(lock));
    for (const p of pins) p.setAttribute("aria-pressed",String(p.dataset.pivot===pin));
  }
  function refresh(m=current()) {
    const disabled=!ready(m);
    link.hidden=rotate.hidden=button.disabled=disabled;
    if (disabled) {
      if (!panel.hidden) close();
      return;
    }
    placeRotation();
    const transform=m.frameTransform||unitTransform;
    const {width,height}=frameBox(m),{x,y}=referencePoint(m,pin);
    const values={x,y,width,height,angle:transform.angle,skew:transform.skew,
      scaleX:transform.scaleX*100,scaleY:transform.scaleY*100};
    for (const el of measures) {
      if (pendingField===el) continue;
      const key=el.dataset.measure,value=n(values[key]*(isLength(key)?factor():1));
      if (el.valueAsNumber!==value) el.value=value;
    }
    note.hidden=Math.abs(transform.scaleX-transform.scaleY)<.00005;
    reset.disabled=!startPose || JSON.stringify(startPose)===JSON.stringify(framePose(m));
  }
  function begin(m) {
    pendingField=null;
    startPose=m?framePose(m):null;
    startOptions=m && {growth:m.growth,editedFrame:m.editedFrame};
    readout.hidden=true;
    refresh(m);
  }
  function report(e,kind) {
    const m=current(),f=frameBox(m),t=m.frameTransform||unitTransform;
    const value=v=>n(v*factor()),pos=referencePoint(m,pin);
    const info=kind==="angle"?n(t.angle)+"°":kind==="move"?
      "X "+value(pos.x)+"   Y "+value(pos.y)+" "+unit.value:value(f.width)+" × "+value(f.height)+" "+unit.value+
      (linked?`   ·   ${n(t.scaleX*100)}% × ${n(t.scaleY*100)}%`:"");
    const p=point(e);
    readout.textContent=info;
    readout.style.left=100*p.x/m.pageWidth+"%";
    readout.style.top=100*p.y/m.pageHeight+"%";
    const x=e.clientX>window.innerWidth-300?"calc(-100% - 16px)":"16px";
    const above=e.clientY>window.innerHeight-84 ||
      (e.clientY>100 && p.y<f.y+f.height*.5);
    const y=above?"calc(-100% - 16px)":"16px";
    readout.style.translate=x+" "+y;
    readout.hidden=false;
  }
  const done=()=>{
    readout.hidden=vertical.hidden=horizontal.hidden=true;
    source=null;
  };
  function update(change,anchor=pin,content=linked) {
    const m=current();
    if (!ready(m)||!enabled()) return;
    const next=changeFrame(m,change,anchor,content);
    if (JSON.stringify(framePose(m))!==JSON.stringify(next)) commit(next,true,true);
    refresh();
  }
  function measure(key,value,keep=lock) {
    const m=current();
    if (!ready(m)||!Number.isFinite(value)) return;
    const transform=m.frameTransform||unitTransform,box=frameBox(m);
    const scaled=key==="scaleX"||key==="scaleY";
    const change={[key]:scaled?value/100:value};
    if (keep && scaled) {
      const other=key==="scaleX"?"scaleY":"scaleX";
      change[other]=transform[other]*change[key]/transform[key];
    } else if (keep && (key==="width"||key==="height")) {
      const other=key==="width"?"height":"width";
      change[other]=box[other]*value/box[key];
    }
    update(change);
  }
  for (const el of measures) {
    const apply=value=>{
      const key=el.dataset.measure;
      measure(key,Math.max(+el.min,Math.min(+el.max,value))/(isLength(key)?factor():1));
    };
    listen(el,"input",()=>{pendingField=el;});
    listen(el,"change",()=>{
      pendingField=null;
      if (el.value!=="" && Number.isFinite(el.valueAsNumber))
        apply(el.valueAsNumber);
    });
    listen(el,"blur",()=>{
      pendingField=null;
      queueMicrotask(()=>refresh());
    });
    listen(el,"keydown",e=>{
      if (e.key==="ArrowUp" || e.key==="ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        pendingField=null;
        const step=+el.dataset.tick*(e.shiftKey ? 10 : e.altKey ? .1 : 1);
        apply((el.valueAsNumber||0)+(e.key==="ArrowUp"?step:-step));
        el.select();
      } else if (e.key==="Enter") {
        e.preventDefault();
        e.stopPropagation();
        el.blur(); el.focus({preventScroll:true});
        refresh();
        el.select();
      }
    });
  }
  for (const b of pins) listen(b,"click",()=>{
    pin=b.dataset.pivot;
    setButtons();refresh();
  });
  for (const b of [link,bind]) listen(b,"click",()=>{
    linked=!linked;
    setButtons();
  });
  listen(ratio,"click",()=>{lock=!lock;setButtons();});
  listen(guides,"click",()=>{
    snapping=!snapping;
    guides.setAttribute("aria-pressed",String(snapping));
  });
  for (const b of all("[data-turn]")) listen(b,"click",()=>{
    update({angle:(current()?.frameTransform?.angle||0)+Number(b.dataset.turn)});
  });
  for (const b of all("[data-place]")) listen(b,"click",()=>{
    const m=current();
    if (!m) return;
    const axis=b.dataset.place,box=frameBoundsOnPage(m);
    const delta=axis==="x"?(m.pageWidth-box.width)/2-box.x:(m.pageHeight-box.height)/2-box.y;
    update({[axis]:referencePoint(m,pin)[axis]+delta});
  });
  listen(reset,"click",()=>{
    if (startPose && enabled() && ready(current())) commit(startPose,true,true,startOptions);
  });
  listen(button,"click",()=>{refresh();toggle("pe-transform");});
  listen(q("#pe-transform-close"),"click",()=>close(true));
  const heading=q(".pe-panel-heading");
  let shiftX=0,shiftY=0;
  const dock=()=>{
    shiftX=shiftY=0;
    panel.style.translate="";
  };
  listen(heading,"pointerdown",e=>{
    if (e.button!==0 || !e.isPrimary || e.target.closest("button,select")) return;
    e.preventDefault();
    const start=panel.getBoundingClientRect(),x=shiftX,y=shiftY;
    heading.setPointerCapture(e.pointerId);
    heading.onpointermove=q=>{
      if (q.pointerId!==e.pointerId) return;
      shiftX=x+Math.max(6-start.left,Math.min(window.innerWidth-start.right-6,q.clientX-e.clientX));
      shiftY=y+Math.max(6-start.top,Math.min(window.innerHeight-start.bottom-6,q.clientY-e.clientY));
      panel.style.translate=shiftX+"px "+shiftY+"px";
    };
    heading.onlostpointercapture=()=>heading.onpointermove=null;
  });
  listen(heading,"dblclick",e=>{if(!e.target.closest("button,select"))dock();});
  listen(window,"resize",dock);
  listen(rotate,"pointerdown",e=>{
    if (!e.isPrimary || e.button!==0 || !enabled() || !ready(current())) return;
    e.preventDefault();e.stopPropagation();
    const id=e.pointerId,base=framePose(current()),start=point(e);
    rotate.focus({preventScroll:true});
    rotate.setPointerCapture(id);
    let changed=false;
    rotate.onpointermove=q=>{
      if (q.pointerId!==id || !ready(current())) return;
      const p=point(q);
      if (!changed && p.x===start.x && p.y===start.y) return;
      const next=rotatePose(base,start,p,pin,q.shiftKey);
      commit(next,!changed,false);
      changed=true;
      report(q,"angle");
    };
    rotate.onpointerup=rotate.onpointercancel=rotate.onlostpointercapture=()=>{
      rotate.onpointerup=rotate.onpointercancel=rotate.onpointermove=rotate.onlostpointercapture=null;
      done();
      placeRotation();
      if (changed && ready(current())) refresh();
    };
  });
  listen(rotate,"keydown",e=>{
    if (!enabled() || !ready(current())) return;
    const key=e.key.toLowerCase();
    if ((e.ctrlKey||e.metaKey) && ["z","y"].includes(key)) {
      e.preventDefault();e.stopPropagation();
      undo(key==="y"||e.shiftKey);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const dir={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1}[e.key];
    if (!dir) return;
    e.preventDefault();e.stopPropagation();
    const angle=(current().frameTransform?.angle||0)+dir*(e.shiftKey?15:1);
    commit(changeFrame(current(),{angle},pin),!e.repeat,true);
  });
  listen(rotate,"dblclick",e=>{e.stopPropagation();update({angle:0});});
  setButtons();
  refresh();
  return {refresh,begin,report,done,measure,startMove,align,
    targets(list){targets=list;index=null;},
    linked:()=>linked,locked:()=>lock};
}
