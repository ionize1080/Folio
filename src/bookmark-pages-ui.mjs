import {t} from "./i18n.mjs";
import {bookmarkPagePlan} from "./bookmark-pages.mjs";

export function pageFields({select,scope,level,range,parity}){
  return select("pageTask","操作",[["extract","提取到新文档"],["delete","删除书签及对应页"]])+
    select("extent","书签范围",[["page","只取书签目标页"],["section","整节（含子节）"],
      ["next","至下一个书签之前"],["none","仅按批注筛选"]])+
    scope+level+range+parity+
    select("reviewPages","批注筛选",[["none","不按批注筛选"],["any","全部审阅批注"],
      ["comments","评语和绘图批注"],["highlights","仅高亮"],["marks","所有文字标记"]])+
    select("condition","匹配条件",[["either","书签或批注"],["both","同时匹配书签和批注"]])+
    select("pageOutput","输出方式",[["copy","另存副本"],["current","调整当前文档（可撤销）"]]);
}

export function pageFieldsVisible({field,value,show,apply}){
  const remove=value("pageTask")==="delete";
  const option=field("extent").querySelector('[value="none"]');
  option.hidden=option.disabled=remove;
  if(remove&&value("extent")==="none")field("extent").value="page";
  const byBookmark=value("extent")!=="none";
  const noReview=field("reviewPages").querySelector('[value="none"]');
  noReview.disabled=noReview.hidden=!byBookmark;
  if(!byBookmark&&value("reviewPages")==="none")field("reviewPages").value="any";
  show("scope",byBookmark);show("level",byBookmark);
  show("reviewPages",!remove);
  show("condition",!remove&&byBookmark&&value("reviewPages")!=="none");
  show("pageOutput",remove);
  field("reviewPages").parentElement.dataset.span=field("condition").parentElement.hidden?"full":"";
  apply.closest(".bookmark-panel").dataset.removing=String(remove&&value("pageOutput")==="current");
  apply.textContent=t(!remove?"提取为 PDF…":value("pageOutput")==="current"?
    "删除预览中的页面":"另存删页副本…");
}

export async function reviewPages({S,nodes,scope,pages,value,inventory,active,rows,note,ready,
  status,applyBookmarkOrder,saveCopy,out}){
  const selection=pages();
  const remove=value("pageTask")==="delete";
  const survey=await inventory();
  if(!active())return;
  const result=bookmarkPagePlan(nodes,scope(),S.info.pageCount,{
    remove,pages:selection,extent:value("extent"),review:value("reviewPages"),
    both:value("condition")==="both",survey,
  });
  const {matches,pages:order}=result;
  if(!matches.length){status(t("没有符合条件的页面"));return;}
  const current=remove&&value("pageOutput")==="current";
  rows(matches,m=>{
    const reasons=[m.flags&1?t("书签范围"):"",m.flags&2?t("评语和绘图批注"):"",m.flags&4?t("文字标记"):""].filter(Boolean);
    const reason=reasons.join(" · "),label=S.labels?.[m.page-1];
    const sub=[m.title?reason:"",label&&label!==String(m.page)?t("页码标签 {0}",[label]):""];
    return [m.title||reason,sub.filter(Boolean).join(" · "),String(m.page)];
  });
  const warnings=[];
  if(remove)warnings.push(t("指向这些页面的 {0} 个书签将一并删除，保留页上的子书签会自动上移。",[result.removed]));
  else warnings.push(t("提取后保留 {0} 个书签。",[result.nodes.length]));
  if(current&&(S.nativeEdits.length||S.ocr.length))
    warnings.push(t("排页时将合入正文编辑和 OCR 文字，撤销排页可恢复原编辑记录。"));
  if(survey.signed)warnings.push(t("另存副本会使副本中的签名失效。"));
  warnings.push(t("页面提取与删除不会清除附件或共享资源。"));
  note(warnings.join(" "));
  const container=out.closest(".document-tool-detail");
  const previewRect=out.getBoundingClientRect(),box=container.getBoundingClientRect();
  const below=previewRect.top+Math.min(160,previewRect.height)-box.bottom;
  if(below>0){
    const after=Array.from(container.querySelectorAll(".bp-fields label:not([hidden])"),el=>
      el.getBoundingClientRect().top-box.top-10).find(y=>y>=below);
    container.scrollTop+=after??(below+12);
  }
  if(!order.length){status(t("请至少保留一页"));return;}
  ready(matches.length,()=>current?applyBookmarkOrder(result.nodes,order,true):
    saveCopy({operation:"subset",order},remove?"trimmed":"extracted",result.nodes));
  status(remove?t("删除 {0} 页，保留 {1} 页",[matches.length,order.length]):
    t("将提取 {0} 页",[order.length]));
}
