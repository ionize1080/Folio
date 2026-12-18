import {localTarget} from "./model.mjs";

const canonical=value=>String(value||"").normalize("NFKC").replace(/[\u00ad\u200b\u2060]/g,"")
  .replace(/[\u2010-\u2015\u2212]/g,"-").replace(/\s+/g," ").trim();
const cleanCode=value=>canonical(value).replace(/\s*([#:/_.-])\s*/g,"$1");
const escape=text=>text.replace(/[.*+?^{}$()|[\]\\]/g,"\\$&");
const edge=/[\p{L}\p{N}]/u;
// Avoid accepting a fragment from a longer identifier, URL or numeric range.
const joined=/[#+/=_:@&?%\[\]-]/u;
const lead=/(?:^|[^\p{L}\p{N}_])(\p{L}[\p{L}\p{N}]{0,19}(?:[-_/][\p{L}\p{N}]{1,15}){0,2}(?:[.-]?\[[\p{L}\p{N}]{1,10}\])?[-_:#.+ ]?)$/u;
const tail=/^[-_][\p{L}]{1,8}(?![\p{L}\p{N}])/u;

export function batesScanner({digits=6,prefix="",suffix="",region="edges",margin=15,side="any"}={}) {
  if (!Number.isInteger(digits)||digits<1||digits>20||!(margin>=1&&margin<=50))
    throw Error("请检查编号位数和页边范围");
  const before=cleanCode(prefix),after=cleanCode(suffix);
  if (before.length>80||after.length>80) throw Error("编号前缀或后缀过长");
  // Treat user input literally. Bound both affixes and the serial number.
  const re=new RegExp("("+(before?escape(before)+"(?:[-_:#.]| )?":"")+")"+
    "([0-9]{"+digits+",24})"+(after?" ?"+escape(after):""),"giu");
  return lines=>{
    const matches=new Map();
    for (const line of lines) {
      if (region!=="labels") {
        const cy=(line.top+line.bottom)/(2*line.height),cx=(line.left+line.right)/(2*line.width);
        if (!(cy>=0&&cy<=1&&cx>=0&&cx<=1)) continue;
        const upper=cy<=margin/100,lower=cy>=1-margin/100;
        if (region==="top"&&!upper || region==="bottom"&&!lower || region==="edges"&&!upper&&!lower) continue;
        if (side==="left"&&cx>.5 || side==="right"&&cx<.5) continue;
      }
      const text=cleanCode(line.text);
      if (!text) continue;
      for (const m of text.matchAll(re)) {
        if (matches.size>=100)break;
        let afterIndex=m.index+m[0].length;
        if (!after)afterIndex+=text.slice(afterIndex,afterIndex+10).match(tail)?.[0].length||0;
        if (edge.test(text[afterIndex]||""))continue;
        let start=m.index;
        if (!before) {
          if (/[0-9]/.test(text[start-1]||""))continue;
          const left=text.slice(Math.max(0,start-65),start);
          const guess=left.match(lead);
          if (guess&&!/\d\s$/.test(guess[1]))start-=guess[1].length;
        }
        if (edge.test(text[start-1]||"") || joined.test(text[start-1]||"") ||
            joined.test(text[afterIndex]||"") || /\.\d$/.test(text.slice(afterIndex,afterIndex+2)) ||
            /\d\.$/.test(text.slice(Math.max(0,start-2),start)))continue;
        const value=text.slice(start,afterIndex);
        const parts=text.slice(start,m.index)+m[1];
        const code=value.toUpperCase(), serial=m[2];
        const low=line.source==="OCR"&&!(line.confidence>=.95);
        const found=matches.get(code);
        if (!found || found.low&&!low) matches.set(code,{
          value,serial,low,explicit:!!before||!!after||region==="labels",source:line.source,
          pattern:JSON.stringify([parts.toUpperCase().trim(),serial.length,text.slice(m.index+m[0].length,afterIndex).toUpperCase()||after.toUpperCase()]),
        });
      }
    }
    return [...matches.values()];
  };
}

// A matching affix or a sequence corroborated on another target page can
// be selected automatically. Repeated numbers on different pages cannot.
// Preserve leading zeros and do the sequence arithmetic at full precision.
export function batesSuggestions(byPage) {
  const series=new Map(),values=new Map();
  const signature=(v,page)=>v.pattern+"@"+(BigInt(v.serial)-BigInt(page));
  for (const [page,list] of byPage) for(const v of list) {
    const key=signature(v,page), name=v.value.toUpperCase();
    if (!series.has(key))series.set(key,new Set());
    series.get(key).add(page);
    if (!values.has(name))values.set(name,new Set());
    values.get(name).add(page);
  }
  const answers=new Map();
  for (const [page,list] of byPage) {
    const consistent=v=>series.get(signature(v,page)).size>=2;
    const options=list.filter(v=>v.explicit||consistent(v));
    const first=options.length===1?options[0]:list.length===1?list[0]:null;
    const repeated=first&&values.get(first.value.toUpperCase()).size>1;
    const safe=!!first&&!repeated&&!first.low&&options.length===1;
    answers.set(page,{options:list.map(v=>v.value),value:first?.value||"",safe,
      reason:!list.length?"empty":!first?"ambiguous":repeated?"repeated":first.low?"ocr":!safe?"single":"ready"});
  }
  return answers;
}

export function batesTitle(title,code,page,label,pattern) {
  const values={title,bates:code,page:String(page),label:label??String(page)};
  if (!pattern.includes("{bates}")) throw Error("标题格式需要包含 {bates}");
  if (!code || /[\x00-\x1f]/.test(code) || code.length>160 || !cleanCode(code))return "";
  const normalized=cleanCode(title).toUpperCase(), needle=cleanCode(code).toUpperCase();
  // A second run must not duplicate the code. A prefix shared by a longer
  // serial is not an exact match.
  for(let i=normalized.indexOf(needle);needle&&i>=0;i=normalized.indexOf(needle,i+1)){
    if (!/[0-9]/.test(normalized[i-1]||"")&&!/[0-9]/.test(normalized[i+needle.length]||""))return title;
  }
  return pattern.replace(/\{(title|bates|page|label)\}/g,(_,key)=>values[key]).trim();
}

export function applyBates(nodes,rows,names=null) {
  const changes=new Map(),used=new Set();
  let created=0,kept=0;
  if(names) {
    for(const d of names)if(d.name)used.add(d.name.normalize("NFC"));
    for(const n of nodes)if(n.target.named)used.add(n.target.named.normalize("NFC"));
  }
  const assigned=new Map();
  for (const row of rows) {
    const n=row.node,t=n.target;
    if (!row.checked || !row.after || row.after.length>32768 || !localTarget(t))continue;
    let target=t;
    if(names&&row.code) {
      const name=row.code.normalize("NFC"), key=JSON.stringify([t.page,t.mode,...t.args]);
      if (!t.hasNext&&!t.named&&(!used.has(name)||assigned.get(name)===key)) {
        target={kind:"dest",page:t.page,mode:t.mode,args:[...t.args],named:name};
        if(!used.has(name))created++;
        used.add(name);assigned.set(name,key);
      } else kept++;
    }
    if(row.after!==n.title||target!==t) changes.set(n.id,{...n,title:row.after,target});
  }
  return {nodes:nodes.map(n=>changes.get(n.id)??n),count:changes.size,created,kept};
}
