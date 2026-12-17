// Text always lays out in its own frame. Its centre is also the centre of
// the object on the page. The same affine map is used for ink, the IME,
// pointer events, collision checks and the PDF stream (native/frame_transform).
import {frameHandles} from "./frame-controls.mjs";

export const unitTransform=Object.freeze({scaleX:1,scaleY:1,angle:0,skew:0});
export const pivotNames=["nw","n","ne","w","c","e","sw","s","se"];
const radians=Math.PI/180;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const clean=v=>Math.abs(v)<1e-10?0:v;

export function turnDegrees(degrees) {
  const value=clean(Math.round((degrees%360)*1e6)/1e6);
  return value>180?value-360:value<=-180?value+360:value;
}

export function framePose(model) {
  return {frame:{...model.frame},frameTransform:model.frameTransform && {...model.frameTransform}};
}

export function setFramePose(model,pose) {
  model.frame={...pose.frame};
  if (pose.frameTransform) model.frameTransform={...pose.frameTransform};
  else delete model.frameTransform;
}

export function frameBox(model) {
  const f=model.frame, t=model.frameTransform;
  if (!t) return {...f};
  const width=f.width*t.scaleX, height=f.height*t.scaleY;
  return {x:f.x+(f.width-width)/2,y:f.y+(f.height-height)/2,width,height};
}

function basis(angle,skew) {
  const c=clean(Math.cos(angle*radians)),s=clean(Math.sin(angle*radians));
  const k=Math.tan(skew*radians);
  return [c,s,c*k-s,s*k+c];
}

export function frameMatrix(model) {
  const {angle,skew,scaleX:sx,scaleY:sy}=model.frameTransform||unitTransform;
  const [a,b,c,d]=basis(angle,skew);
  const {x,y,width,height}=model.frame, cx=x+width/2, cy=y+height/2;
  return [a*sx,b*sx,c*sy,d*sy,clean(cx-a*sx*cx-c*sy*cy),clean(cy-b*sx*cx-d*sy*cy)];
}

export function applyMatrix(m,x,y) {
  return {x:m[0]*x+m[2]*y+m[4],y:m[1]*x+m[3]*y+m[5]};
}

export function inverseMatrix([a,b,c,d,e,f]) {
  const det=a*d-b*c;
  return [d/det,-b/det,-c/det,a/det,(c*f-d*e)/det,(b*e-a*f)/det];
}

export function localPoint(model,point) {
  if (!model?.frameTransform) return point;
  return applyMatrix(inverseMatrix(frameMatrix(model)),point.x,point.y);
}

export function mapRect(m,x,y,w,h) {
  const p=applyMatrix(m,x+w/2,y+h/2);
  const width=Math.abs(w*m[0])+Math.abs(h*m[2]);
  const height=Math.abs(w*m[1])+Math.abs(h*m[3]);
  return {x:p.x-width/2,y:p.y-height/2,width,height};
}

export function frameBoundsOnPage(model) {
  const f=model.frame;
  if (!model.frameTransform) return {...f};
  return mapRect(frameMatrix(model),f.x,f.y,f.width,f.height);
}

export function displayGlyphs(model,glyphs) {
  if (!model.frameTransform || !glyphs?.length) return glyphs;
  const m=frameMatrix(model);
  return glyphs.map(g=>{
    const {x,y,width:w,height:h}=mapRect(m,g.x,g.y,g.w,g.h);
    const origin=applyMatrix(m,g.originX,g.baseline);
    return {...g,x,y,w,h,...(Number.isFinite(origin.x)&&Number.isFinite(origin.y)
      ?{originX:origin.x,baseline:origin.y}:{})};
  });
}

function offsets(pin) {
  return [pin.includes("w")?-.5:pin.includes("e") ? .5 : 0,pin.includes("n")?-.5:pin.includes("s") ? .5 : 0];
}

export function referencePoint(model,pin="c") {
  const f=model.frame,[i,j]=offsets(pin);
  return applyMatrix(frameMatrix(model),f.x+f.width*(.5+i),f.y+f.height*(.5+j));
}

// The UI exposes the displayed, unrotated width/height. Unlinked resizing
// changes the available layout area. Linked resizing leaves the typesetter's
// metrics untouched so that mixed sizes, kerning and hard breaks all scale.
export function changeFrame(base,change={},pin="c",linked=false) {
  const t=base.frameTransform||unitTransform,f=base.frame;
  const fixed=referencePoint(base,pin);
  const angle=turnDegrees(change.angle??t.angle),skew=clamp(change.skew??t.skew,-70,70);
  function dimension(name,factor) {
    const magnitude=change[factor];
    const scale=magnitude!=null?clamp(magnitude,.01,Math.min(64,14400/f[name])):t[factor];
    if (change[name]==null) return [f[name],Math.max(1/f[name],scale)];
    if (linked) {
      const size=clamp(change[name],Math.max(1,f[name]*.01),Math.min(14400,f[name]*64));
      return [f[name],size/f[name]];
    }
    const length=clamp(change[name],Math.max(1,scale),Math.min(14400,14400*scale));
    return [length/scale,scale];
  }
  const [width,scaleX]=dimension("width","scaleX"),[height,scaleY]=dimension("height","scaleY");
  const [u,v]=offsets(pin),[a,b,c,d]=basis(angle,skew);
  const x=(change.x??fixed.x)-a*u*width*scaleX-c*v*height*scaleY-width/2;
  const y=(change.y??fixed.y)-b*u*width*scaleX-d*v*height*scaleY-height/2;
  if (![x,y,width,height,scaleX,scaleY,angle,skew].every(Number.isFinite)) return framePose(base);
  const frame={...f,x:clamp(x,-14400,14400),y:clamp(y,-14400,14400),width,height};
  const transformed=angle||skew||Math.abs(scaleX-1)>1e-9||Math.abs(scaleY-1)>1e-9;
  return {frame,frameTransform:transformed?{scaleX,scaleY,angle,skew}:undefined};
}

export function resizePose(base,edge,dx,dy,linked,proportional) {
  const box=frameBox(base),t=base.frameTransform||unitTransform;
  const [a,b,c,d]=basis(t.angle,t.skew);
  const [u,v]=offsets(edge);
  const du=(d*dx-c*dy)*u*2,dv=(-b*dx+a*dy)*v*2;
  let width=box.width+du, height=box.height+dv;
  if (proportional) {
    // Project onto the actual drag axis. Edge grips use the midpoint of
    // the opposite side, expanding both transverse sides symmetrically.
    const vx=2*(a*box.width*u+c*box.height*v),vy=2*(b*box.width*u+d*box.height*v);
    const r=1+(dx*vx+dy*vy)/(vx*vx+vy*vy);
    const lo=linked?Math.max(.01/t.scaleX,.01/t.scaleY):Math.max(1/base.frame.width,1/base.frame.height);
    const hi=linked?Math.min(64/t.scaleX,64/t.scaleY):Math.min(14400/base.frame.width,14400/base.frame.height);
    const ratio=clamp(r,Math.max(lo,Math.min(1,Math.max(1/box.width,1/box.height))),
      Math.min(hi,14400/box.width,14400/box.height));
    width=box.width*ratio;
    height=box.height*ratio;
  }
  const pin=frameHandles[(frameHandles.indexOf(edge)+4)%8];
  return changeFrame(base,{width,height},pin,linked);
}

export function rotatePose(base,start,point,pin="c",snap=false) {
  const p=referencePoint(base,pin);
  const x=start.x-p.x,y=start.y-p.y,u=point.x-p.x,v=point.y-p.y;
  if (Math.hypot(x,y)<.001||Math.hypot(u,v)<.001) return framePose(base);
  const delta=Math.atan2(x*v-y*u,x*u+y*v)/radians;
  const angle=(base.frameTransform?.angle||0)+delta;
  return changeFrame(base,{angle:snap?Math.round(angle/15)*15:angle},pin);
}
