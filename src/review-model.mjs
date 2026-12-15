import { annotationTypes, annotationTitles } from "./annotation-style.mjs";
import { displayToPage, turn } from "./page-coordinates.mjs";

export function draftRow(a) {
  return { ...a, draft:a, author:"Folio", isReply:!!a.replyTo,
    subject:a.subject || annotationTitles[a.type], pdfType:annotationTypes[a.type] };
}

function note(page, box, x, y, text) {
  const side = Math.min(18,box.width,box.height);
  x = Math.max(box.x,Math.min(x,box.x+box.width-side));
  y = Math.max(box.y,Math.min(y,box.y+box.height-side));
  if (!(side>0 && Number.isFinite(x) && Number.isFinite(y)))
    throw Error("批注区域无效");
  return {id:crypto.randomUUID(),page,type:"note",text,color:"#F2C94C",opacity:1,
    rect:[x,y,x+side,y+side]};
}

export function replyNote(row,box,text) {
  const parent = row.draft?.id ? {draftId:row.draft.id} : row.replyTo;
  if (!parent) throw Error("该批注不支持回复");
  return { ...note(row.page,box,row.rect[2]+4,row.rect[3]-18,text), replyTo:parent };
}

export function pageNote(page,box,text,position,rotation) {
  if (!Array.isArray(position) || position.length!==2 ||
      !position.every(v=>Number.isFinite(v) && v>=0 && v<=1))
    throw Error("批注位置须为页面内的两个归一化坐标");
  const {width,height}=box, swap=turn(rotation)%180!==0;
  const p=displayToPage(position[0]*(swap?height:width),position[1]*(swap?width:height),
    width,height,rotation);
  return note(page,box,box.x+p.x-9,box.y+height-p.y-9,text);
}

export function removeComment(annotations,id) {
  // Deleting one marker must not discard somebody else's reply text.
  return annotations.filter(a=>a.id!==id).map(a=>{
    if (!id || a.replyTo?.draftId!==id) return a;
    const {replyTo,...standalone}=a;
    return standalone;
  });
}
