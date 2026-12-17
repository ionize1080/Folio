// Match only inside bookmark titles. Ranges refer to the original UTF-16
// strings until the user applies all reviewed changes in a single undo step.
const scripts = {
  Latn:/\p{Script=Latin}/u, Cyrl:/\p{Script=Cyrillic}/u, Grek:/\p{Script=Greek}/u,
  Arab:/\p{Script=Arabic}/u, Hebr:/\p{Script=Hebrew}/u, Deva:/\p{Script=Devanagari}/u,
};
function alphabet(tag) {
  if(!tag)return;
  try {
    const locale=new Intl.Locale(tag);
    if (["zh","ja","ko"].includes(locale.language))return;
    return scripts[locale.maximize().script];
  } catch {}
}

export function dictionaries(tags,preferred) {
  const languages=Array.from(new Set(tags.filter(alphabet)));
  const priority=tag=>tag===preferred?0:tag==="en-US"?1:2;
  return languages.sort((a,b)=>priority(a)-priority(b)||a.localeCompare(b));
}

// Skip web, email and file names. Ignore code identifiers, mixed-case
// product names, section markers, units with a number and short acronyms.
const paths=/(?<![\p{L}\p{N}_-])(?:(?:[a-z][\w+.-]*:\/\/|www\.|[a-z]:[\\/]|\\\\|[\w.+-]+@)[^\s<>()，。；]+|(?:[\p{L}\p{N}_-]+\.)+(?:pdf|docx?|xlsx?|p[pt]tx?|html?|xml|zip|org|com|net|edu|gov|io|cn)\b)/giu;
const word=/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
const roman=/^M{0,4}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/i;
const disrupt=/[\p{N}_]/u;

function* segments(s, script, capitals) {
  const skip=s.matchAll(paths);
  let area=skip.next().value;
  // Split at changes of script so Latin words remain checkable beside CJK.
  let from=-1;
  for(let i=0;i<=s.length;) {
    const c=i<s.length?String.fromCodePoint(s.codePointAt(i)):"";
    if(script.test(c)||from>=0&&/[\p{M}'’]/u.test(c)){
      if(from<0)from=i;
    } else if(from>=0) {
      while(area&&area.index+area[0].length<=from)area=skip.next().value;
      if(!area||area.index>=i) {
        for(const part of s.slice(from,i).matchAll(word)){
          const value=part[0], start=from+part.index, end=start+value.length;
          if (value.length<3||value.length>80||roman.test(value)||
              disrupt.test(s[start-1]||"")||disrupt.test(s[end]||"")||
              !/^\p{L}/u.test(value))continue;
          const upper=value.toUpperCase()===value;
          if (upper&&!capitals||!upper&&/\p{Lu}/u.test(value.slice(1)))continue;
          yield {start,end,value};
        }
      }
      from=-1;
    }
    i+=c.length||1;
  }
}

function typography(s) {
  const result=[];
  if(!s.trim())return result;
  const match=/^[ \t\u3000]+|[ \t\u3000]+$|[ \t\u3000]{2,}|([，。、；：,;:])\1+|[\ufffd\u0000-\u0008\u000b\u000c\u000e-\u001f]+/gu;
  for(const part of s.matchAll(match)){
    const value=part[0],start=part.index,end=start+value.length;
    if(part[1])result.push({start,end,value,kind:"punctuation",proposal:part[1]});
    else if(/^\s/u.test(value)){
      const trim=!start||end===s.length||
        /\p{Script=Han}$/u.test(s.slice(Math.max(0,start-2),start))&&/^\p{Script=Han}/u.test(s.slice(end,end+2));
      result.push({start,end,value,kind:"space",proposal:trim?"":" "});
    } else result.push({start,end,value,kind:"character"});
  }
  return result;
}

const batchSize=512;
export async function proofread(nodes,{language,capitals=false,format=true},check,current=()=>true,progress=()=>{}) {
  const script=alphabet(language);
  const matches=new Map(), issues=[];
  for (let i=0;i<nodes.length;i++) {
    const node=nodes[i],title=node.title||"";
    if(format)for(const hit of typography(title))issues.push({...hit,node,i});
    if(script)for(const hit of segments(title,script,capitals)){
      const key=hit.value.normalize("NFC");
      if(!matches.has(key))matches.set(key,[]);
      matches.get(key).push({...hit,node,i,kind:"spelling"});
    }
    if(i&&i%2048===0){
      await new Promise(resolve=>setTimeout(resolve,0));
      if(!current())return;
    }
  }
  const words=[...matches.keys()];
  for(let i=0;i<words.length;i+=batchSize){
    if(!current())return;
    progress(i,words.length);
    const group=words.slice(i,i+batchSize);
    const result=await check(language,group);
    if(!current())return;
    for(const {index,replacement} of result.issues){
      for(const hit of matches.get(group[index])||[])issues.push({...hit,proposal:replacement??undefined});
    }
  }
  issues.sort((a,b)=>a.i-b.i||a.start-b.start);
  for (const hit of issues)hit.key=JSON.stringify([hit.kind,hit.value,hit.proposal]);
  return {issues,unique:words.length,checked:nodes.length};
}

export function correctedTitle(node,changes) {
  const original=node.title;
  let cursor=0,title="";
  for(const {hit,text} of changes){
    if (hit.node!==node||hit.start<cursor||hit.end<=hit.start||
        original.slice(hit.start,hit.end)!==hit.value)throw Error("书签已更改，请重新打开工具");
    title+=original.slice(cursor,hit.start)+text;
    cursor=hit.end;
  }
  title+=original.slice(cursor);
  if(!title.trim())throw Error("书签标题不能为空");
  return title;
}

export function applyCorrections(nodes,issues,decisions) {
  const byId=new Map();
  for(const hit of issues) {
    const text=decisions.get(hit);
    if(typeof text!=="string"||text===hit.value)continue;
    if(!byId.has(hit.node.id))byId.set(hit.node.id,[]);
    byId.get(hit.node.id).push({hit,text});
  }
  const result=nodes.map(node=>{
    const pending=byId.get(node.id);
    if(!pending)return node;
    byId.delete(node.id);
    return {...node,title:correctedTitle(node,pending)};
  });
  if(byId.size)throw Error("书签已更改，请重新打开工具");
  return result;
}
