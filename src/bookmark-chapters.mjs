import { appendSystemFonts, fonts } from "./bookmark-contents.mjs";
import { t } from "./i18n.mjs";

export function chapterFields({scope,level,input,select,check}) {
  return '<div class="bp-subgrid">'+scope+level+
    select("position","标题位置",[["cover","在正文前插入封面"],["top","正文页眉"],["bottom","正文页脚"]])+
    select("align","标题对齐",[["center","居中"],["left","左对齐"],["right","右对齐"]])+
    select("font","字体",fonts)+
    input("size","字号（pt）","number",'required min="6" max="96" step="any" value="28"')+
    input("margin","页边距（pt）","number",'required min="0" max="720" step="any" value="42"')+
    input("labelPrefix","封面页码前缀","text",'maxlength="48" value="Cover-"')+
    input("color","文字颜色","color",'value="#193956"')+check("rule","显示装饰线")+
    check("bold","粗体")+check("italic","斜体")+
    check("style","沿用书签颜色和字形")+check("avoid","自动避开已有内容")+
    check("compact","留白不足时并排标题或缩小字号")+
    check("skipExisting","跳过已有的同类标题")+'</div>';
}

export function chapterEditor({field,value,yes,defaults}) {
  const sizes=new Map();
  let mode=value("position")==="cover"?"cover":"running";
  const font=field("font");
  appendSystemFonts(font).then(()=>{
    if(font.isConnected && defaults.font?.startsWith("system:") && !font.value)
      font.value=defaults.font;
  }).catch(()=>{});
  return {
    visibility(show) {
      const cover=value("position")==="cover";
      const next=cover?"cover":"running";
      if(mode!==next) {
        sizes.set(mode,{size:value("size"),margin:value("margin"),rule:yes("rule")});
        const preset=sizes.get(next)??(cover?{size:28,margin:42,rule:true}:{size:10,margin:18,rule:false});
        field("size").value=preset.size;
        field("margin").value=preset.margin;
        field("rule").checked=preset.rule;
        mode=next;
      }
      show("labelPrefix",cover);show("avoid",!cover);show("compact",!cover);
      for (const key of ["bold","italic"])field(key).disabled=yes("style");
      field("color").disabled=yes("style")&&!yes("rule");
      return t(cover?"同页标题合并为一张封面。点击标题跳到原位置，正文页码和书签保持不变。":
        "在书签指向的页面添加可搜索的标题。自动避让时会寻找附近留白，空间不足的页面会跳过。");
    },
    options(entries) {
      if (!value("font"))throw Error("请选择可用的标题字体");
      return {operation:"chapters",entries,position:value("position"),align:value("align"),font:value("font"),
        color:value("color"),bold:yes("bold"),italic:yes("italic"),rule:yes("rule"),avoid:yes("avoid"),
        size:Number(value("size")),margin:Number(value("margin")),labelPrefix:value("labelPrefix"),
        skipExisting:yes("skipExisting"),style:yes("style"),compact:yes("compact")};
    },
  };
}

export function chapterWarnings(result,skipped) {
  const warnings=[];
  const numbers=pages=>pages.join(", ");
  if(result.signed)warnings.push(t("原文件含签名，修改后的副本需重新签署。"));
  if(result.existing)warnings.push(t("已跳过 {0} 页已有标题",[result.existing]));
  if(result.occupied)warnings.push(t("有 {0} 页留白不足，已跳过。页码 {1}",[result.occupied,numbers(result.occupiedPages)]));
  if(result.compacted)warnings.push(t("有 {0} 页改为并排标题",[result.compacted]));
  if(result.moved)warnings.push(t("已在 {0} 页调整标题位置",[result.moved]));
  if(result.skipped)warnings.push(t("有 {0} 页无法排下标题，已跳过。页码 {1}",[result.skipped,numbers(result.invalidPages)]));
  if(result.smaller)warnings.push(t("已在 {0} 页缩小字号",[result.smaller]));
  if(result.narrower)warnings.push(t("已在 {0} 页缩小边距",[result.narrower]));
  if(result.continuations)warnings.push(t("标题较多，已增加 {0} 张续页",[result.continuations]));
  if(result.missing)warnings.push(t("有 {0} 种字符缺少字形，请检查预览。",[result.missing]));
  if(skipped)warnings.push(t("已跳过 {0} 项",[skipped]));
  return warnings.join(" · ");
}
