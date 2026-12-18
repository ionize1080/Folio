import { pageCandidates, flowConflicts } from "./flow-page-model.mjs";
import { displayGlyphs, frameBoundsOnPage } from "./frame-transform.mjs";
import { editStyles, editSoftBreaks } from "./flow-style.mjs";
import { editWarnings } from "./edit-warnings.mjs";
import { canFast, FastFonts, fastLayout } from "./fast-layout.mjs";
import { inspectPage, nativeRequest } from "./native-source.mjs";

const expired = "正文已变化，请重新读取段落。首次查询只传 page 和可选的 query，省略旧 revision、id 和 offset。";
const isText = value => typeof value === "string" && !value.includes("\0") &&
  !/[\uD800-\uDFFF]/u.test(value);

function locate(text, before, occurrence) {
  const first = text.indexOf(before);
  if (first === -1) throw Error("段落内找不到指定原文，请按原文核对空格和标点");
  if (occurrence === undefined) {
    if (text.indexOf(before, first + 1) !== -1)
      throw Error("原文在这段中出现多次，请指定 occurrence 或提供更长的原文");
    return first;
  }
  if (!Number.isSafeInteger(occurrence) || occurrence < 1 || occurrence > text.length)
    throw Error("原文出现序号无效");
  let index = first;
  for (let i = 1; i < occurrence; i++) {
    index = text.indexOf(before, index + 1);
    if (index < 0) throw Error("原文出现序号无效");
  }
  return index;
}

// Only strings and identifiers cross the model boundary. The source signature,
// fonts, edit model, glyph geometry and PDF fragment always come from Folio.
export function replacePassages(original, edits) {
  const model = structuredClone(original);
  const replacements = edits.map(({before, after, occurrence}) => {
    if (!isText(before) || !before.trim() || before.length > 1600 ||
        !isText(after) || after.length > 1600 || before === after)
      throw Error("请提供不同的原文和替换文字，每项最多 1600 个字符");
    const start = locate(model.text, before, occurrence);
    return {start, oldEnd: start + before.length, newEnd: start + after.length, after};
  }).sort((a,b) => b.start - a.start);
  let bound = model.text.length;
  for (const change of replacements) {
    if (change.oldEnd > bound) throw Error("同一批修改的原文范围有重叠");
    const old = model.text;
    const text = old.slice(0,change.start) + change.after + old.slice(change.oldEnd);
    model.runs = editStyles(model.runs || [], old, text, model, change);
    model.softBreaks = editSoftBreaks(model.softBreaks || [], old, text, change);
    model.text = text;
    bound = change.start;
  }
  if (!model.text.trim()) throw Error("删除整段请使用页面编辑");
  delete model.fastLayout;
  delete model.acceptPaintOrder;
  delete model.fitFrame;
  delete model.allowOverflow;
  return model;
}

const isDraft = edit => edit.type === "flow" && edit.id && edit.model?.text?.trim() && !edit.delete;
const paragraphId = (page,index) => "t."+page+"."+(index+1);

// Drafts precede untouched PDF paragraphs in the current revision. Report the
// new position after a write without remodelling every source on a dense page.
export function currentParagraphIds(edits,page) {
  const ids=new Map();
  for (const edit of edits) if (edit.page===page && isDraft(edit))
    ids.set(edit.id,paragraphId(page,ids.size));
  return ids;
}

export function liveParagraphs(info, page, edits) {
  const used = new Set(), rows = [];
  // Native edits are measured against the original immutable PDF. A second
  // replacement updates the existing entry in place instead of deleting the
  // source twice. Suppress original candidates intersecting an edited run.
  for (const edit of edits) {
    if (edit.page !== page) continue;
    if (edit.index != null) used.add(edit.index);
    for (const s of edit.sources || []) used.add(s.index);
    if (isDraft(edit))
      rows.push({model:edit.model, existing:edit});
  }
  for (const {model,reason} of pageCandidates(info.objects,...info.size,[],info.tables || [])) {
    if (!model.text.trim() || !model.sources.length || model.sources.some(s => used.has(s.index))) continue;
    rows.push({model,reason});
  }
  return rows.map((row,index) => ({...row, id:paragraphId(page,index)}));
}

// Both MCP writing tools operate on the current draft. A second operation
// must retain the edit ID and replace its prior fragment in this same slot.
export function upsertParagraph(next,row,model,result,page) {
  if (!result.mappingComplete || !result.fragment || !result.glyphs?.length)
    throw Error("排版未能覆盖完整文字，请检查字体和输入内容");
  const id=row.existing?.id || crypto.randomUUID();
  const entry={...row.existing,id,type:"flow",page,index:null,sources:model.sources,model,
    fragment:result.fragment,ink:displayGlyphs(model,result.glyphs)};
  if (row.existing) {
    const index=next.indexOf(row.existing);
    if(index<0)throw Error(expired);
    next[index]=entry;
  }else next.push(entry);
  return entry;
}

export function checkParagraph(entry,info,next,result) {
  const conflicts=flowConflicts(entry.model,info.objects,next,entry.page,entry.id,entry.ink);
  const flags=editWarnings(entry.model,result,conflicts);
  if (flags.integrity) throw Error("段落与其他内容修改重叠，请重新读取段落");
  if (flags.pageClipped || flags.frameOverset)
    throw Error("新文字超出段落或页面，请缩短文字或在页面编辑中调整文本框");
  entry.preflight=flags;
  return flags.messages;
}

export function paragraphTools({
  S, rev, large, approve, apply, inspect = inspectPage,
  request = nativeRequest, layout, candidates = liveParagraphs,
}) {
  let fonts;
  async function measure(model) {
    if (layout) return layout(model);
    if (canFast(model)) {
      try {
        fonts ||= new FastFonts((command,options)=>request({command,...options}),()=>{},{preloadFallback:true});
        await fonts.prepare(model);
        await fonts.settle(model);
        model.fastLayout = fastLayout(model,fonts.measure);
      } catch {
        delete model.fastLayout;
      }
    }
    return window.desktop.flowLayout(model);
  }
  return async (name, args, timely) => {
    if (!S.pdf || large?.()) throw Error("请先打开普通 PDF 文档");
    const write = name === "folio_replace_text";
    if ((!write && name !== "folio_paragraphs") || !args || typeof args !== "object" || Array.isArray(args))
      throw Error("段落参数无效");
    const revision = rev(), session = S.sessionId, bytes = S.bytes, current = S.nativeEdits;
    const page = args.page;
    const fresh = () => {
      timely();
      if (S.busy) throw Error("文档正在处理");
      if (S.flowDraftDirty || S.imageEdit?.editing) throw Error("请先完成当前页面编辑");
      if (S.bytes !== bytes || S.sessionId !== session || current !== S.nativeEdits || rev() !== revision ||
          (write || args.offset || args.id || args.revision != null) && args.revision !== revision) throw Error(expired);
    };
    fresh();
    if (!Number.isSafeInteger(page) || page < 1 || page > S.info.pageCount) throw Error("页码无效");
    if (write) {
      if (!Array.isArray(args.changes) || !args.changes.length || args.changes.length > 12 ||
          (args.apply !== undefined && typeof args.apply !== "boolean")) throw Error("一次可替换 1 至 12 处正文");
      let total=0;
      for (const change of args.changes) {
        if (!isText(change?.id) || change.id.length>64 || !isText(change.before) || !isText(change.after))
          throw Error("替换文字参数无效");
        total += change.before.length + change.after.length;
      }
      if (total>6000) throw Error("一次替换的文字过多，请分批处理");
    } else {
      if ((args.query !== undefined && (!isText(args.query) || args.query.length > 200)) ||
          (args.id !== undefined && (!isText(args.id) || args.id.length > 64))) throw Error("段落筛选条件无效");
      if (!Number.isSafeInteger(args.limit ?? 16) || (args.limit ?? 16)<1 || (args.limit ?? 16)>40 ||
          !Number.isSafeInteger(args.offset ?? 0) || (args.offset ?? 0)<0) throw Error("段落分页范围无效");
    }
    if (!await approve({page, changes:write ? args.changes : undefined, apply:write && args.apply===true})) throw Error("用户取消操作");
    fresh();
    const info = await inspect(bytes,page);
    fresh();
    const box = S.info.pages[page-1].box;
    if (Math.abs(info.size[0]-box.width)>.1 || Math.abs(info.size[1]-box.height)>.1)
      throw Error("此页裁剪框与原页尺寸不同，暂不支持原位编辑");
    const rows = candidates(info,page,current);
    if (!write) {
      const offset=args.offset ?? 0, limit=args.limit ?? 16, query=args.query || "";
      const matches=rows.filter(r=>(args.id===undefined || r.id===args.id) && r.model.text.includes(query));
      const items=[];
      let remaining=12000;
      for (const {id,model,existing} of matches.slice(offset,offset+limit)) {
        const start=Math.max(0,model.text.indexOf(query)-200);
        const max=args.id ? 6000 : 900;
        const excerpt=Array.from(model.text.slice(start,start+max+2)).slice(0,max).join("");
        if (remaining<excerpt.length && items.length) break;
        remaining-=excerpt.length;
        const {x,y,width,height}=frameBoundsOnPage(model);
        items.push({id,text:excerpt,edited:!!existing,truncated:excerpt.length!==model.text.length,
          ...(model.characterWarning ? {inferredText:true,warning:model.characterWarning} : {}),
          bounds:[x,y,width,height].map(v=>Math.round(v*100)/100)});
      }
      return {revision,page,items,total:matches.length,
        nextOffset:offset+items.length<matches.length ? offset+items.length : null};
    }

    const groups=new Map();
    for (const change of args.changes) {
      const row=rows.find(r=>r.id===change.id);
      if (!row) throw Error("找不到对应段落，请重新读取段落");
      if (!groups.has(row)) groups.set(row,[]);
      groups.get(row).push(change);
    }
    const next=[...current], prepared=[], warnings=[];
    for (const [row,changes] of groups) {
      const model=replacePassages(row.model,changes);
      const result=await measure(model);
      fresh();
      const entry=upsertParagraph(next,row,model,result,page);
      prepared.push({row,result,entry});
    }
    for (const {row,result,entry} of prepared) {
      const messages=checkParagraph(entry,info,next,result);
      if (messages.length) warnings.push({id:row.id,messages});
    }
    // Validate even a non-visible page through the native writer before the
    // single undoable update. The model cannot grant paint-order exceptions.
    await request({command:"flow-background",bytes,page,edits:next,ocr:S.ocrReference?[]:S.ocr,ocrReference:S.ocrReference});
    fresh();
    if (args.apply===true) await apply(next,S.ocr);
    const updated=args.apply===true ? currentParagraphIds(S.nativeEdits,page) : null;
    return {revision:rev(),page,applied:args.apply===true,changes:args.changes.length,
      paragraphs:prepared.length,warnings,
      preview:prepared.map(({row,entry,result})=>({
        id:row.id,currentId:updated ? updated.get(entry.id) : row.id,oldLength:row.model.text.length,newLength:entry.model.text.length,
        lines:new Set(result.glyphs.map(g=>Math.round(g.baseline*2))).size,
        layout:result.layoutMode,substitutions:result.fallbackCount||0,
      }))};
  };
}
