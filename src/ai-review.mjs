import { draftRow, pageNote, replyNote } from "./review-model.mjs";

const idOf = row => row.draft ? "d:"+row.draft.id : "p:"+row.page+":"+row.index;
const pageIndex = /^p:([1-9]\d{0,6}):(\d{1,9})$/;
const stale = "文档已更新，请重新读取批注后再应用";
const commentText = value => {
  if (typeof value!=="string" || !value.trim() || value.length>1600 || value.includes("\0"))
    throw Error("批注需要 1 至 1600 个字符");
  return value.trim();
};

export function reviewTools({S,rev,read,approve,apply,rotation,large}) {
  return async function review(name,args,timely) {
    if (!S.pdf || large?.()) throw Error("请先打开普通 PDF 文档");
    if (!args || typeof args!=="object" || Array.isArray(args)) throw Error("批注参数无效");
    const revision=rev(), session=S.sessionId, source=S.bytes;
    const writing=name==="folio_review_add";
    if (!writing && name!=="folio_review") throw Error("批注参数无效");
    const fresh=()=>{
      timely();
      if (S.busy) throw Error("文档正在处理");
      if (writing && (S.flowDraftDirty || S.imageEdit?.editing)) throw Error("请先完成当前页面编辑");
      if (large?.() || session!==S.sessionId || S.bytes!==source || rev()!==revision ||
          (writing || args.revision!=null) && args.revision!==revision) throw Error(stale);
    };
    fresh();
    const pageCount=S.info.pageCount;
    const validPage = page => {
      if (!Number.isSafeInteger(page) || page<1 || page>pageCount) throw Error("批注页码无效");
      return page;
    };
    const find=async id => {
      if (typeof id==="string" && id.length<=160) {
        if (id.startsWith("d:")) {
          const drafts=S.annotations.filter(a=>a.id===id.slice(2));
          if (drafts.length===1) return draftRow(drafts[0]);
        } else {
          const match=pageIndex.exec(id);
          if (match) {
            const page=validPage(Number(match[1])), index=Number(match[2]);
            const part=await read({page,index,endPage:page});
            fresh();
            const row=part.rows[0];
            if (row && row.page===page && row.index===index) return row;
          }
        }
      }
      throw Error("找不到这条批注，请刷新列表");
    };
    if (writing) {
      if (!Array.isArray(args.items) || !args.items.length || args.items.length>20)
        throw Error("每次请添加 1 至 20 条批注");
      // Resolve all parents before the one undoable commit. Never accept a
      // model-supplied /IRT, object reference, author or raw PDF dictionary.
      const notes=[], changes=[];
      for (const item of args.items) {
        const text=commentText(item?.text);
        let note;
        if (item.replyTo!=null) {
          if (item.page!=null || item.position!=null) throw Error("回复跟随原批注，不需要另设页码或位置");
          const parent=await find(item.replyTo);
          note=replyNote(parent,S.info.pages[parent.page-1].box,text);
        } else {
          const page=validPage(item.page);
          note=pageNote(page,S.info.pages[page-1].box,text,item.position??[0.94,0.06],rotation(page));
        }
        notes.push(note);
        changes.push({page:note.page,replyTo:item.replyTo,position:item.position,text});
      }
      fresh();
      if (!await approve({action:"添加批注和回复",items:changes})) throw Error("用户取消操作");
      fresh();
      apply([...S.annotations,...notes]);
      return {revision:rev(),applied:notes.length,ids:notes.map(a=>"d:"+a.id)};
    }

    const limit=args.limit??25;
    if (!Number.isSafeInteger(limit) || limit<1 || limit>100) throw Error("每次可读取 1 至 100 条批注");
    for (const k of ["query","author"])
      if (args[k]!=null && (typeof args[k]!=="string" || args[k].length>200)) throw Error("批注筛选条件无效");
    const q=args.query?.trim().toLowerCase()||"", author=args.author?.trim().toLowerCase()||"";
    const page=args.page==null ? null : validPage(args.page);
    if (!await approve({action:"读取批注",page,query:q,author})) throw Error("用户取消操作");
    fresh();
    const rows=[];
    const result={revision,rows,skipped:0,next:null};
    let chars=0;
    const collect=(row,cursor,full=false)=>{
      if (page && row.page!==page || author && !row.author?.toLowerCase().includes(author) ||
          q && ![row.text,row.author,row.subject].some(s=>s?.toLowerCase().includes(q))) return true;
      if (rows.length>=limit || chars>=24000) {result.next=cursor;return false;}
      const text=row.text||"",value=full?text:text.slice(0,800);
      chars+=value.length+(row.author?.length||0)+(row.subject?.length||0);
      rows.push({id:idOf(row),page:row.page,type:row.pdfType||row.type,
        author:row.author||"",subject:row.subject||"",text:value,
        truncated:!!row.truncated||text.length>value.length,reply:!!row.isReply,
        canReply:!!(row.replyTo || row.draft?.id),draft:!!row.draft});
      return true;
    };
    if (args.id!=null) {
      collect(await find(args.id),null,true);
      return result;
    }
    const cursor=args.cursor??("p:"+(page||1)+":0");
    if (typeof cursor!=="string" || cursor.length>24) throw Error("批注列表位置无效");
    const pdf=pageIndex.exec(cursor), draft=/^d:(\d{1,9})$/.exec(cursor);
    if (pdf) {
      const start=validPage(+pdf[1]);
      if (page && start!==page) throw Error("批注列表位置无效");
      let request={page:start,index:+pdf[2]};
      // Bound sparse searches too. Continue across an empty result page via next.
      for (let i=0;i<4 && request;i++) {
        const part=await read({...request,endPage:page||pageCount});
        fresh();
        result.skipped+=part.skipped;
        for (const row of part.rows) if (!collect(row,idOf(row))) return result;
        request=part.next;
      }
      if (request) {
        result.next="p:"+request.page+":"+request.index;
        return result;
      }
    } else if (!draft) throw Error("批注列表位置无效");
    const from=draft?+draft[1]:0;
    for (let i=from;i<S.annotations.length;i++) {
      if (i-from>=2048) {result.next="d:"+i;break;}
      if (!collect(draftRow(S.annotations[i]),"d:"+i)) break;
    }
    return result;
  };
}
