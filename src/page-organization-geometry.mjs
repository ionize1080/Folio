import {PDFDocument,PDFName,PDFNumber,PDFArray} from './vendor/pdf-lib.js';

// ISO 32000-2 §7.9.5 allows any two diagonally opposite corners.
export function normalizedBox({x,y,width,height}) {
  return {x:width<0?x+width:x,y:height<0?y+height:y,width:Math.abs(width),height:Math.abs(height)};
}

// Preserve valid inherited values, even with reversed corners. A single
// malformed optional rectangle must not make every other page unreadable.
export function pageGeometry(page) {
  const repairs={};
  const read=(key,inherited=true)=>{
    const name=PDFName.of(key),node=page.node;
    const value=inherited ? node.getInheritableAttribute(name) : node.get(name);
    return value==null?null:node.context.lookup(value);
  };
  function rectangle(value) {
    if(!(value instanceof PDFArray)||value.size()!==4)return;
    const coords=[];
    for(let i=0;i<4;i++){
      const number=value.lookup(i);
      if(!(number instanceof PDFNumber)||!Number.isFinite(number.asNumber()))return;
      coords.push(number.asNumber());
    }
    const [x,y,r,t]=coords;
    if(x===r||y===t||!Number.isFinite(r-x)||!Number.isFinite(t-y))return;
    return normalizedBox({x,y,width:r-x,height:t-y});
  }
  let media=rectangle(read("MediaBox"));
  if(!media){
    media={x:0,y:0,width:612,height:792};
    repairs.MediaBox=[0,0,612,792];
  }
  const raw=read("CropBox");
  let crop=raw==null?media:rectangle(raw);
  let box=media;
  if(crop){
    const x=Math.max(media.x,crop.x),y=Math.max(media.y,crop.y);
    const width=Math.min(media.x+media.width,crop.x+crop.width)-x;
    const height=Math.min(media.y+media.height,crop.y+crop.height)-y;
    if(width>0&&height>0)box={x,y,width,height};
    else crop=null;
  }
  if(!crop){
    crop=media;
    repairs.CropBox=[media.x,media.y,media.x+media.width,media.y+media.height];
  }
  const turn=read("Rotate"),unit=read("UserUnit",false);
  let rotation=0,userUnit=1;
  if(turn!=null){
    if(turn instanceof PDFNumber&&Number.isInteger(turn.asNumber()/90))
      rotation=((turn.asNumber()%360)+360)%360;
    else repairs.Rotate=0;
  }
  if(unit!=null){
    if(unit instanceof PDFNumber&&Number.isFinite(unit.asNumber())&&unit.asNumber()>0)userUnit=unit.asNumber();
    else repairs.UserUnit=1;
  }
  return {media,crop,box,rotation,userUnit,repairs};
}

// PDF.js exposes only the visible box. Retain the actual MediaBox and CropBox
// so a media-size change can use the same scale factors as the PDF writer.
export async function readPageBoxes(bytes) {
  const pdf=await PDFDocument.load(bytes,{ignoreEncryption:true,updateMetadata:false});
  return pdf.getPages().map(page=>{
    const {media,crop,rotation,userUnit}=pageGeometry(page);
    return {media,crop,rotation,userUnit};
  });
}

export function organizerGeometry(item,info) {
  const base=info||{media:{x:0,y:0,width:item.width,height:item.height},crop:{x:0,y:0,width:item.width,height:item.height},rotation:0,userUnit:1};
  const media=normalizedBox(base.media),crop=normalizedBox(base.crop),userUnit=base.userUnit||1;
  if(![media.width,media.height,userUnit].every(n=>Number.isFinite(n)&&n>0))throw Error('页面尺寸无效');
  if(item.size&&(item.resize?.keepAspect||item.resize?.canvasOnly)){
    const [nw,nh]=item.size,canvasOnly=item.resize.canvasOnly,s=canvasOnly?1:Math.min(nw/media.width,nh/media.height);
    const dx=canvasOnly?-media.x:(nw-media.width*s)/2-media.x*s,dy=canvasOnly?-media.y:(nh-media.height*s)/2-media.y*s;
    const [left,top,right,bottom]=item.crop||[0,0,0,0],w=nw-left-right,h=nh-top-bottom;
    if(![w,h].every(v=>Number.isFinite(v)&&v>0))throw Error('裁剪须保留可见页面');
    const cx=Math.max(media.x,crop.x),cy=Math.max(media.y,crop.y),cw=Math.min(media.x+media.width,crop.x+crop.width)-cx,ch=Math.min(media.y+media.height,crop.y+crop.height)-cy;
    const rotation=((base.rotation+(item.rotation||0))%360+360)%360,turned=rotation%180!==0;
    return {width:w*userUnit,height:h*userUnit,rotation,displayedSize:turned?[h*userUnit,w*userUnit]:[w*userUnit,h*userUnit],sourceRect:[0,0,1,1],destRect:[(cx*s+dx-left)*userUnit,(nh-top-((cy+ch)*s+dy))*userUnit,cw*s*userUnit,ch*s*userUnit]};
  }
  const sx=item.size?item.size[0]/media.width:1,sy=item.size?item.size[1]/media.height:1;
  if(![sx,sy].every(n=>Number.isFinite(n)&&n>0))throw Error('页面尺寸无效');
  const scale=b=>[b.x*sx,b.y*sy,(b.x+b.width)*sx,(b.y+b.height)*sy];
  const intersect=(a,b)=>[Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])];
  const m=scale(media),c=scale(crop),original=intersect(m,c),[left,top,right,bottom]=item.crop||[0,0,0,0];
  if(![left,top,right,bottom].every(n=>Number.isFinite(n)&&n>=0))throw Error('裁剪须保留可见页面');
  const visible=intersect(m,[c[0]+left,c[1]+bottom,c[2]-right,c[3]-top]);
  const w=visible[2]-visible[0],h=visible[3]-visible[1],ow=original[2]-original[0],oh=original[3]-original[1];
  if(Math.min(w,h,ow,oh)<=0)throw Error('裁剪须保留可见页面');
  const rotation=((base.rotation+(item.rotation||0))%360+360)%360,turned=rotation%180!==0;
  return {width:w*userUnit,height:h*userUnit,rotation,
    displayedSize:turned?[h*userUnit,w*userUnit]:[w*userUnit,h*userUnit],
    sourceRect:[(visible[0]-original[0])/ow,(original[3]-visible[3])/oh,w/ow,h/oh]};
}
