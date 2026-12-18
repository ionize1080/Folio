// Prefer an explicit file name (with extension) or its relative path. When a
// looser key collides, the reviewer has to choose a file for that row.
const ext=/\.[a-z0-9]{1,8}$/i;
function cleanTitle(value,loose){
  let s=value.normalize("NFKC").toLowerCase().replace(/\\/g,"/").replace(/^\.\//,"").trim();
  if(loose)s=s.replace(/^(?:(?:第\s*[一二三四五六七八九十百千〇零\d]+\s*[章节篇卷部])|(?:chapter|part|section)\s+\d+(?:\.\d+)*|(?:\d+(?:\.\d+)*|[一二三四五六七八九十百]{1,6})(?:[.、)]|\s+|[-_]))[ ._:、-]*/iu,"")
    .replace(/[\s._‐‑–—-]+/gu,"");
  return s;
}
function lookupFiles(files,loose) {
  const keys=new Map();
  for(const f of files){
    if(f.invalid)continue;
    for(const value of [f.name,f.relative].filter(Boolean)){
      for(const text of [value,value.replace(ext,"")]){
        const s=cleanTitle(text,loose);
        if(!s)continue;
        if(!keys.has(s))keys.set(s,f);
        else if(keys.get(s)!==f)keys.set(s,null);
      }
    }
  }
  return keys;
}
export function matchFiles(nodes,selected,files,{mode="title",policy="local",manual=new Map()}={}) {
  const strict=lookupFiles(files,false),relaxed=mode==="loose"?lookupFiles(files,true):null;
  const chosen=new Set(selected.map(n=>n.id)),byToken=new Map(files.map(f=>[f.token,f]));
  const usable=files.filter(f=>!f.invalid);
  const rows=[];
  let kept=0,sequence=0;
  for(const [index,node] of nodes.entries()){
    if(!chosen.has(node.id))continue;
    const target=node.target;
    const assignable=target.kind==="none"||policy!=="empty"&&(
      target.kind==="dest"||target.page&&!target.external||
      policy==="all"&&["GoTo","URI","GoToR","Launch"].includes(target.actionType));
    if(!assignable||target.hasNext){kept++;continue;}
    let match;
    if(mode==="order")match=usable[sequence++];
    else if(mode!=="manual"){
      match=strict.get(cleanTitle(node.title,false));
      if(match===undefined&&relaxed)match=relaxed.get(cleanTitle(node.title,true));
    }
    const override=manual.get(node.id);
    const file=override?byToken.get(override.token):match;
    rows.push({index,id:node.id,title:node.title,file:file||null,
      page:file&&override?override.page:1,ambiguous:match===null&&!override,existing:target.kind!=="none"});
  }
  return {rows,kept};
}
