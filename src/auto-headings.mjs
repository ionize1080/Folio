// Infer an outline from page text and layout without consulting the document's
// existing bookmarks. Retain the original spelling and PDF anchor for review.
import { makeNode, validate } from "./model.mjs";
import { normalizeTitle } from "./bookmark-tools.mjs";
import { headingTarget } from "./heading-rules.mjs";
import { appendLine } from "./line-geometry.mjs";

const cn="[〇零一二三四五六七八九十百千万萬两兩壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]";
const chineseChapter=new RegExp("^第\\s*(?:"+cn+"|[0-9]){1,10}\\s*(编|編|部(?:分)?|卷|篇|章|节|節|条|條|款|项|項)");
const enumerator=new RegExp("^("+cn+"{1,6})[、.．](?![0-9])");
const bracket=new RegExp("^\\("+cn+"{1,6}\\)[.、]?");
const common=/^(?:(?:目\s*录|目\s*錄|前言|序言|引言|概述|序章|摘要|致谢|致謝|参考文献|參考文獻|结论|結論|索引|附录|附錄|后记|後記|绪论|緒論|修订说明|修訂說明)|(?:abstract|acknowledg(?:e)?ments|foreword|introduction|preface|summary|executive summary|contents|table of contents|references|bibliography|appendi(?:x|ces)|index|glossary|conclusions?|background|methods?|results|discussion|materials and methods|related work|overview|scope|normative references|terms and definitions))[:：]?$/iu;
const sentence=/[。！；;，,、？!?]$|[^.]\.\s*$/u;
const norm=s=>s.normalize("NFKC").replace(/[\s\u200B\u00AD]+/gu," ").trim();
const display=s=>s.replace(/[\s\u200B\u00AD]+/gu," ").trim();
const key=s=>normalizeTitle(s).toLowerCase();
const clamp=(v,low,high)=>Math.max(low,Math.min(v,high));
const quarter=v=>Math.round(v*4)/4;
const count=(map,id,n=1)=>map.set(id,(map.get(id)||0)+n);
const dominant=(map,initial)=>{
  let max=0;
  for(const [v,w] of map)if(w>max){initial=v;max=w;}
  return initial;
};

function prefix(s){
  // Each family has a relative order. Later we compress levels the
  // document never uses, e.g. an outline that starts with Chinese sections.
  let m=chineseChapter.exec(s);
  if(m){
    const token=m[1];
    const rank=/章/.test(token)?20:/节|節/.test(token)?30:/条|條/.test(token)?35:/款|项|項/.test(token)?45:10;
    return {family:"chapter"+rank,rank,strength:5,prefix:m[0]};
  }
  if((m=/^(part|chapter|section|appendix|annex|book|volume|module|unit|lesson)\s+(?:\d+(?:\.\d+)*|[IVXLCDM]+|[a-z]|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(s))){
    const label=m[1].toLowerCase();
    return {family:label,rank:/^(part|book|volume)$/.test(label)?10:label==="section"?30:20,strength:5,prefix:m[0]};
  }
  if((m=/^(?:附录|附錄|附件|附表|附則|附则)\s*[a-zA-Z0-9一二三四五六七八九十]{0,5}(?=\s|[:.、]|$)/u.exec(s)))
    return {family:"appendix",rank:20,strength:5,prefix:m[0]};
  if((m=enumerator.exec(s)))return {family:"cn",rank:40,strength:4,prefix:m[0]};
  if((m=bracket.exec(s)))return {family:"cn-bracket",rank:50,strength:4,prefix:m[0]};
  if((m=/^\(\d{1,3}\)[.、]?/.exec(s)))return {family:"number-bracket",rank:75,strength:2,prefix:m[0]};
  if((m=/^\d{1,3}、/.exec(s)))return {family:"number-list",rank:60,strength:3,prefix:m[0]};
  if((m=/^(\d{1,3}|[A-Z])((?:\.\d{1,3}){1,7})\.?(?=$|\s|[、:：]|\p{L})/u.exec(s))){
    const tier=m[2].split(".").length;
    return {family:"decimal"+tier,rank:60+tier,strength:4,prefix:m[0],tier};
  }
  if((m=/^(\d{1,3})(?:[.)](?!\d)|(?=\s))/.exec(s)))
    return {family:"decimal1",rank:60,strength:m[0].endsWith(")")?1:2,prefix:m[0],tier:1};
  if((m=/^[IVXLCDM]{1,8}\.(?=\s|[A-Z])/.exec(s)))
    return {family:"roman",rank:40,strength:3,prefix:m[0]};
  if((m=/^(?:[A-Z][.)]|\([a-zA-Z]\))(?=\s|\p{Script=Han})/u.exec(s)))
    return {family:"alpha",rank:50,strength:2,prefix:m[0]};
  return null;
}

function feature(line) {
  const text=norm(line.text), compact=text.replace(/\s/g,"");
  let face=null,width=-1,confidence=1;
  for (const s of line.segments||[]) {
    const units=Math.min(80,s.text.trim().length)*Math.max(1,s.size||s.bottom-s.top);
    if(units>width){width=units;face=s;}
    if(Number.isFinite(s.confidence))confidence=Math.min(confidence,s.confidence);
  }
  const size=quarter(face?.size||line.bottom-line.top);
  const bold=!!face?.bold||/bold|black|heavy|hei(?:ti)?$|黑体|黑體/i.test(face?.font||"");
  const style=[size,face?.font||"",face?.color||"",bold,!!face?.italic].join("/");
  const marker=prefix(text);
  const body=marker?text.slice(marker.prefix.length).trim():text;
  const centered=Math.abs(line.left+line.right-line.width)<Math.max(14,line.width*.045);
  return {line,text,compact,body,size,bold,style,marker,confidence,centered,
    common:common.test(text)||!!marker&&common.test(body),
    upper:/\p{Lu}/u.test(body)&&!/\p{Ll}/u.test(body)&&body.length>3,
    ratio:(line.right-line.left)/line.width,
    angle:face?.angle||0,italic:!!face?.italic,before:0,after:0,peers:0,
    margin:line.top<line.height*.12?"head":line.bottom>line.height*.89?"foot":""};
}

function geometry(rows){
  for(let i=0;i<rows.length;i++){
    const f=rows[i],l=f.line, em=f.size;
    let before=l.top, after=l.height-l.bottom;
    // Compare physical neighbours in the same column, even if several
    // short labels in the adjacent column share their baseline.
    for(let j=Math.max(0,i-22);j<Math.min(rows.length,i+23);j++){
      if(j===i)continue;
      const other=rows[j].line;
      if(Math.abs(other.top-l.top)<em*.42){f.peers++;continue;}
      if(other.right<l.left-em||other.left>l.right+em)continue;
      if(other.top<l.top)before=Math.min(before,l.top-other.bottom);
      else after=Math.min(after,other.top-l.bottom);
    }
    f.before=before/em;
    f.after=after/em;
  }
}

// Headers and footers repeat at a similar height on multiple pages.
// Keep the number in "Chapter 2", but omit a running page number.
function marginKey(f){
  if(!f.margin)return "";
  const name=key(f.text.replace(/^\d+\s+|\s+\d+$/g,""));
  return name.length>=2?f.margin+"/"+name:"";
}

// Process one page at a time. Don't retain the native runs or PDF.js page
// objects across a long scan. A later pass changes sensitivity without I/O.
export function createHeadingScan(){
  const body=new Map(),stats={
    rows:[],styles:new Map(),margins:new Map(),families:new Map(),
    isolated:new Map(),pages:0,lines:0,
  };
  function addPage(lines){
    const rows=[];
    for(const line of lines){
      if(!line.text?.trim()||!Number.isFinite(line.left+line.right+line.top+line.bottom+line.height+line.width)
        ||line.width<=0||line.height<=0||line.top< -2||line.top>line.height||line.right<=0||line.left>=line.width)continue;
      const f=feature(line);
      if(!f.compact||f.size<2||f.size>line.height||!Number.isFinite(f.size))continue;
      rows.push(f);
      if(!stats.styles.has(f.style))stats.styles.set(f.style,{lines:0,letters:0,numbered:0,short:0});
      const group=stats.styles.get(f.style);
      group.lines++;group.letters+=f.compact.length;
      if(f.marker||f.common)group.numbered++;
      if(f.compact.length<=60&&!sentence.test(f.text))group.short++;
      count(body,f.size,clamp(f.compact.length,2,80)*(f.margin ? .65 : 1));
      const token=marginKey(f);
      if(token){
        if(!stats.margins.has(token))stats.margins.set(token,new Set());
        stats.margins.get(token).add(line.page);
      }
    }
    if(rows.length)stats.pages++;
    stats.lines+=rows.length;
    geometry(rows);
    for(let i=0;i<rows.length;i++){
      const f=rows[i];
      if(f.marker){
        const k=f.marker.family;
        if(!stats.families.has(k))stats.families.set(k,{numbered:0,short:0,styles:new Map()});
        const group=stats.families.get(k);
        group.numbered++;
        if(f.compact.length<=28&&f.ratio<.72&&!f.peers)group.short++;
        count(group.styles,f.style);
      }
      // Printed A–Z indices may have a single large letter per group.
      if(/^[A-Z]$/.test(f.text)){
        if(!stats.isolated.has(f.style))stats.isolated.set(f.style,new Set());
        stats.isolated.get(f.style).add(f.text);
      }
      if(f.compact.length>180||f.angle||f.confidence<.45||f.size<4||f.ratio>.98)continue;
      const {page,text,left,right,top,bottom,width,height,upX,upY,x,y,segments,source}=f.line;
      const point=segments?.[0]?.point||[x,y];
      f.line={page,text,left,right,top,bottom,width,height,upX,upY,x:point[0],y:point[1],source};
      f.index=i;
      stats.rows.push(f);
    }
  }
  function finish(){
    stats.size=dominant(body,11);
    stats.bodyStyle=dominant([...stats.styles].map(([k,v])=>[k,v.letters]),"");
    stats.prominent=stats.rows.filter(f=>f.marker?.tier&&f.size>stats.size*1.12&&f.ratio<.78).length;
    const candidates=[];
    for(let i=0;i<stats.rows.length;i++){
      const f=stats.rows[i],score=rank(f,stats);
      if(!(score>=52))continue;
      const next=stats.rows[i+1];
      const second=next?.index===f.index+1&&compatible(f,next)?next:null;
      const repeated=(stats.margins.get(marginKey(f))?.size||0)>=(stats.pages<6?2:3);
      candidates.push({f,score,second,repeated});
    }
    return {candidates,bodySize:stats.size,lines:stats.lines};
  }
  return {addPage,finish};
}

function rank(f,stats) {
  const {line,text,compact,body,size,bold,common,marker,upper,before,after,ratio}=f;
  const style=stats.styles.get(f.style);
  const scale=size/stats.size;
  const typical=f.style===stats.bodyStyle;
  const signal=style.short/style.lines, numberRate=style.numbered/style.lines;
  const bodyLen=body.replace(/\s/gu,"").length;
  if (!/[\p{L}\p{N}]/u.test(compact)||/^[\d\s:,.·/()\[\]–—-]+$/u.test(text)||
      /[⋯…._·—–]{2,}\s*(?:\d+|[xivcl]+)$/i.test(text)||
      /^(?:https?:|doi[: ]|www\.|arxiv:|图\s*\d|表\s*\d|fig(?:ure)?[ .]+\d|table\s+\d)/i.test(text))return;
  const indexLetter=scale>=1.17&&bold&&/^[A-Z]$/.test(text)&&stats.isolated.get(f.style)?.size>=4;
  if(!marker&&!/\p{L}/u.test(body)||bodyLen<2&&!common&&!marker&&!indexLetter&&scale<1.4)return;
  if (/(?:[._·⋯…]\s*){4,}\s*(?:[0-9]+|[xivcl]+)?$/i.test(text))return;
  if (scale<.7||scale<.82&&!marker&&!common)return;
  const gap=before>.58,distinct=!typical&&signal>=.74&&style.lines>=2;
  const family=marker&&stats.families.get(marker.family);
  const sequence=family?.numbered>=3&&family.short/family.numbered>=.55&&
    family.styles.get(f.style)>=2&&bodyLen<35&&ratio<.74&&f.peers===0;
  const han= /\p{Script=Han}/u.test(body);
  let score=6;
  if(indexLetter)score+=22;
  if(common)score+=48;
  if(marker){
    if (stats.prominent>=4&&(marker.tier||marker.family==="alpha"||marker.family==="roman")&&scale<=1.06&&!common&&
      (typical||!bold&&scale<1.01)&&!(han&&sequence&&stats.families.has("cn-bracket")))score-=33;
    if(f.margin&&scale<=1.06&&!distinct&&!common&&!(sequence&&han))score-=23;
    if(marker.tier&&typical&&ratio>.55&&!common)score-=22;
    if(marker.tier&&typical&&!common&&marker.strength>2&&numberRate<.28&&!sequence)score-=19;
    score+=[0,15,23,34,42,54][marker.strength];
    if(marker.strength<=2&&(!bodyLen||/^[\p{N}.,;:/\-+]/u.test(body)))return;
    if(marker.strength<=3&&/^(?:[+-]?\d[.,\d]*\s*[%°]|[-+=$%:/]|\d+\s+\d+)/u.test(body))return;
    if(sequence&&han&&(marker.strength<=3||marker.family==="cn-bracket")){
      score+=marker.strength<=2?15:7;
      if(family.short>=10&&(stats.families.get("cn-bracket")?.short>=3||
        stats.families.get("number-list")?.short>=5)&&bodyLen<24)score+=5;
    }
    if(numberRate>.55&&style.numbered>=3)score+=10;
    if(marker.family==="number-bracket"&&/^\(\d+\)\./.test(text))score+=12;
    if(marker.family==="decimal1"&&marker.prefix===marker.prefix.replace(/[).]/g,"")&&
       /^\d{1,3}\s+(?:[a-z][a-z]*\b|[\d.,\s-]+)/u.test(text))score-=16;
  }
  score+=scale>=1.5?42:scale>=1.28?33:scale>=1.12?24:scale>=1.05?12:scale>=.95?0:scale>=.87?-9:-16;
  if(bold&&!typical)score+=17;
  if(upper)score+=7;
  if(f.italic&&!marker)score-=4;
  if(distinct)score+=9;
  if(distinct&&signal>.92&&style.lines>=3)score+=5;
  if(f.centered&&ratio<.82)score+=8;
  if(gap)score+=before>=1.5?12:7;
  if(after>.24&&after<before+.2)score+=4;
  if(after<-.08&&!f.peers)score-=9;
  if(before<.18&&!marker&&!common)score-=11;
  if(bodyLen>=2&&bodyLen<=48)score+=6;
  if(bodyLen>78)score-=18;
  if(bodyLen>115)score-=24;
  if(ratio>.85)score-=10;
  if(!marker&&!common&&scale<=1.14&&ratio>.54&&bodyLen>24)score-=20;
  if(!marker&&!common&&scale<=1.1&&after<.5)score-=8;
  if(!marker&&!common&&!indexLetter&&scale<1.5&&bodyLen===1)score-=24;
  if(f.peers)score-=scale>=1.65&&distinct&&bodyLen>=2?4:f.peers>=2?29:13;
  if(!marker&&!common&&!upper&&bold&&!typical&&before>.62&&f.peers===0&&
    ratio<.62&&bodyLen<52&&signal>.6&&scale>=.9)score+=13;
  if(before>=.95&&after>=.65&&f.peers===0&&(marker||!typical))score+=8;
  if(marker&&sequence&&before>=1.1&&after>.6)score+=4;
  if(!marker&&!common&&!bold&&scale>1.55&&f.peers<2&&ratio<.45&&signal>.7)score+=4;
  if(indexLetter)score+=8;
  if(sentence.test(body)&&!common)score-=sequence&&han&&body.endsWith("。")?1:24;
  if(/[,，、。;；].+[,，、。;；]/u.test(body)&&!common)score-=10;
  if(/[=≥≤∑∓±∫√]/u.test(body))score-=26;
  if(/\ufffd|[\x00-\x08\x0e-\x1f]/u.test(text))score-=35;
  if(!marker&&!common&&!bold&&scale<1.08)score-=16;
  if(!marker&&!common&&!upper&&scale<1.1&&/[，,。；;、]/u.test(body))score-=19;
  if(!marker&&!common&&bodyLen>54&&ratio>.60)score-=13;
  if(!marker&&!common&&f.margin&&scale<1.1)score-=9;
  if(f.confidence<.74)score-=14;
  if(f.confidence<.9)score-=4;
  return score;
}

function compatible(a,b){
  if(!b||b.line.page!==a.line.page||b.marker||b.common||a.style!==b.style||a.peers||b.peers||
    /[。.!！?？:：;；]$/u.test(a.text)||a.text.length+b.text.length>150)return false;
  const close=b.line.top-a.line.bottom;
  if(close<-.1*a.size||close>.45*a.size)return false;
  const aligned=Math.abs(a.line.left-b.line.left)<1.1*a.size||a.centered&&b.centered;
  return aligned && (a.ratio>.52||a.centered||/[-‐]$/u.test(a.text))&&
    (a.before>.7||b.after>.7||a.centered&&b.centered);
}

function assignLevels(found,maximum){
  // Numeric sections can coexist with "Appendix A" and "A.1". Treat
  // them as peers of 1 and 1.1. A lone cross-reference must not shift
  // every subsequent heading down one level.
  const priors=new Map(),bySize=new Map(),byStyle=new Map();
  for(const f of found){
    if(!f.marker)continue;
    count(priors,f.marker.family);
  }
  const decimal=[2,3,4].some(t=>priors.get("decimal"+t)>=3);
  const ranked=found.filter(f=>f.marker);
  const chinese=priors.has("cn")||priors.has("cn-bracket")||priors.has("number-list");
  function order(f){
    const {family,rank}=f.marker;
    if(decimal){
      if(family==="appendix"||family==="annex"||family==="chapter"||family==="section"
        ||family==="alpha"||family==="roman")return 60;
      if(!chinese&&/^chapter(20|30)$/.test(family))return 60;
    }
    if(family==="appendix"&&chinese&&!priors.has("chapter20"))return 30;
    return rank;
  }
  const ranks=[...new Set(ranked.map(order))].sort((a,b)=>a-b);
  const levels=new Map(ranks.map((v,i)=>[v,i+1]));
  for(const f of ranked){
    const level=levels.get(order(f));
    for(const [map,k] of [[bySize,f.size],[byStyle,f.style]]){
      if(!map.has(k))map.set(k,new Map());
      count(map.get(k),level);
    }
  }
  const sizes=[...new Set(found.filter(f=>!f.marker).map(f=>f.size))].sort((a,b)=>b-a);
  // Heading sizes between or below numbered styles follow that style's
  // depth. Iterate size buckets once, even on pages with thousands of runs.
  const sizeDepth=new Map();
  let inferred=0;
  for(const size of new Set([...sizes,...bySize.keys()].sort((a,b)=>b-a))){
    inferred=bySize.has(size)?dominant(bySize.get(size),1):inferred+1;
    sizeDepth.set(size,inferred);
  }
  for(const f of found){
    let level;
    if(f.marker)level=levels.get(order(f));
    else if(byStyle.has(f.style))level=dominant(byStyle.get(f.style),1);
    else if(f.common)level=1;
    else level=sizeDepth.get(f.size);
    f.level=clamp(level,1,maximum);
  }
}

export function selectHeadings(scan,options={}){
  const threshold=options.sensitivity==="strict"?84:options.sensitivity==="broad"?52:66;
  const depth=clamp(Math.floor(Number(options.depth)||6),1,12);
  const found=[];
  let consumed;
  for(const {f,score,second,repeated} of scan.candidates){
    if(score<threshold||consumed===f||repeated&&options.skipMargins!==false)continue;
    const value={...f,score,text:display(f.line.text)};
    if(options.join!==false&&second){
      consumed=second;
      value.line=appendLine(f.line,second.line);
      const suffix=display(second.line.text);
      const spacer=/\p{Script=Han}$/u.test(value.text)&&/^\p{Script=Han}/u.test(suffix)?"":" ";
      value.text+=spacer+suffix;
      value.wrapped=true;
    }
    found.push(value);
  }
  assignLevels(found,depth);
  return {items:found,bodySize:scan.bodySize,lines:scan.lines};
}

export function detectHeadings(lines,options={}){
  const scan=createHeadingScan();
  let page=[];
  for(const line of lines){
    if(page.length&&line.page!==page[0].page){scan.addPage(page);page=[];}
    page.push(line);
  }
  if(page.length)scan.addPage(page);
  return selectHeadings(scan.finish(),options);
}

// Excluding an entire parent promotes its children to the nearest retained
// ancestor. Never attach them to a preceding sibling on a different page.
export function headingHierarchy(items,emit){
  const stack=[];
  for(const item of items){
    if(!Number.isInteger(item.level)||item.level<1||item.level>12)throw Error("书签层级无效");
    while(stack.length&&stack.at(-1).level>=item.level)stack.pop();
    if(item.skip)continue;
    const id=emit(item,stack.at(-1)?.id??null,stack.length+1);
    stack.push({level:item.level,id});
  }
}

export function headingNodes(items,{offset=16,zoomMode="inherit",pageCount=Infinity}={}){
  if(!Number.isFinite(offset)||Math.abs(offset)>1000)throw Error("留白超出范围");
  if(!["inherit","FitH","Fit"].includes(zoomMode))throw Error("缩放模式无效");
  const nodes=[];
  headingHierarchy(items,({line,text,title=text},parent)=>{
    if(!title?.trim())throw Error("书签标题不能为空");
    const node=makeNode(title.trim(),line.page,parent);
    const anchor=[line.x+(line.upX||0)*offset,line.y+(line.upY??1)*offset];
    Object.assign(node.target,headingTarget({zoomMode},line,anchor));
    node.bold=!parent;
    node.origin={page:line.page,text:line.text,source:line.source||"PDF",anchor,rule:"正文标题"};
    nodes.push(node);
    return node.id;
  });
  return validate(nodes,pageCount);
}
