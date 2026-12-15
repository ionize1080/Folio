import { annotationTitles } from "./annotation-style.mjs";
import { draftRow } from "./review-model.mjs";
import { t, onLanguageChange } from "./i18n.mjs";

const kinds = {
  Text: "便笺", FreeText: "文本框", Square: "矩形边框", Circle: "椭圆",
  Line: "直线", PolyLine: "折线", Polygon: "多边形", Highlight: "高亮",
  Underline: "下划线", StrikeOut: "删除线", Squiggly: "波浪下划线",
  Ink: "手绘笔", Stamp: "图章", Caret: "插入符号", FileAttachment: "附件",
  Sound: "声音", Redact: "密文标记",
};
const create = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
};
const literal = (cls, text) => {
  const el = create("span", cls, text);
  el.setAttribute("translate","no");
  el.dir = "auto";
  return el;
};

export function installCommentSidebar({ S, rpc, guarded, navigate, edit, reply, copy }) {
  const el = name => document.getElementById("comments-"+name);
  const panel = el("panel"), list = el("list"), filter = el("find");
  const order = el("order"), kind = el("type"), count = el("count");
  let session, version = 0, active = null, original = [], snapshot, loading = false;
  let cursor = {}, skipped = 0, failure = false, rows = [], matches = [], limit = 80;
  const byPage = (a,b) => a.page - b.page || b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0];
  const action = (label, fn) => {
    const b = create("button","",t(label));
    b.type = "button";
    b.onclick = () => guarded(fn);
    return b;
  };

  function draw(reset = false) {
    if (panel.hidden) return;
    const scroll = reset ? 0 : list.scrollTop;
    const q = filter.value.trim().toLocaleLowerCase();
    matches = rows.filter(row => (!kind.value || row.kind === kind.value) &&
      (!q || [row.text,row.subject,row.author,row.label,row.page].some(v =>
        String(v || "").toLocaleLowerCase().includes(q))));
    if (order.value === "author")
      matches.sort((a,b) => a.author.localeCompare(b.author) || byPage(a,b));
    const body = document.createDocumentFragment();
    let previous;
    for (const row of matches.slice(0,limit)) {
      const group = order.value === "author" ? row.author || t("匿名") : t("第 {0} 页",[row.page]);
      if (previous !== group) {
        const heading = create("div","comment-group");
        heading.append(literal("",group));
        body.append(heading);
        previous = group;
      }
      const item = create("div","comment-item");
      item.setAttribute("role","listitem");
      item.classList.toggle("is-reply",!!row.isReply);
      const select = action("", async () => {
        if (session !== S.sessionId || S.busy) return;
        active = row.key;
        list.querySelector("[aria-current=true]")?.removeAttribute("aria-current");
        select.setAttribute("aria-current","true");
        await navigate(row);
      });
      select.className = "comment-jump";
      select.setAttribute("translate","no");
      if (active === row.key) select.setAttribute("aria-current","true");
      const meta = create("span","comment-meta");
      meta.append(literal("comment-kind",row.label),
        literal("comment-author",order.value === "author" ? t("第 {0} 页",[row.page]) : row.author || t("匿名")));
      const contents = row.text || row.subject || t("无文字说明");
      select.append(meta,literal("comment-content", contents));
      select.title = [row.author, row.subject, row.text].filter(Boolean).join("\n");
      item.append(select);
      const controls = create("div","comment-actions");
      if (row.draft) controls.append(action("编辑",() => edit(row.draft)));
      if (row.replyTo || row.draft?.id) controls.append(action("回复",() => reply(row)));
      if (row.text) controls.append(action("复制文字",() => copy(row.text)));
      if (controls.childElementCount) item.append(controls);
      body.append(item);
    }
    if (!matches.length && !failure) {
      const hint = loading ? "正在读取批注…" : !S.pdf ? "打开文档后查看批注" :
        rows.length ? "未找到匹配的批注" : "文档中暂无批注";
      body.append(create("p","comments-empty",t(hint)));
    }
    if (matches.length > limit)
      body.append(action("显示更多",() => { limit += 80; draw(); }));
    else if (cursor && !loading && S.pdf)
      body.append(action(failure ? "重新读取批注" : "读取更多批注", load));
    if (skipped) body.append(create("p","comments-empty",t("有 {0} 条批注无法读取",[skipped])));
    list.replaceChildren(body);
    list.scrollTop = scroll;
    count.hidden = !S.pdf || !rows.length;
    count.textContent = rows.length + (cursor ? "+" : "");
    el("status").textContent = loading ? t("正在读取批注…") : t("{0} / {1} 条",[matches.length,rows.length]);
    el("copy").disabled = matches.length === 0;
  }
  function refresh() {
    if (panel.hidden) return;
    snapshot = S.annotations;
    rows = [...original,...snapshot.map(draftRow)]
      .map(row => {
        const kind = row.isReply ? "回复" : row.draft ? annotationTitles[row.type] : kinds[row.type];
        return {...row,kind,label:t(kind),key:row.draft ? "draft:"+row.id : row.page+":"+row.index};
      }).sort(byPage);
    const selected = kind.value;
    kind.replaceChildren(new Option(t("全部类型"),""));
    for (const label of new Set(rows.map(row => row.kind))) kind.add(new Option(t(label),label));
    // A deletion can temporarily empty a filter. Keep it active so undo brings
    // back the same thread instead of jumping to the whole document.
    if (selected && ![...kind.options].some(o=>o.value===selected))
      kind.add(new Option(t(selected),selected));
    kind.value = selected;
    draw();
  }
  async function load() {
    if (!cursor || !S.pdf || loading || panel.hidden) return;
    const generation = version;
    loading = true; failure = false;
    draw();
    try {
      const start = original.length;
      do {
        const page = await rpc("comments",cursor);
        if (generation !== version) return;
        original.push(...page.rows);
        skipped += page.skipped;
        cursor = page.next;
      } while (cursor && !panel.hidden && original.length-start < 2400);
    } catch {
      if (generation === version) failure = true;
    } finally {
      if (generation === version) { loading = false; refresh(); }
    }
  }
  function sync(opened = false) {
    if (session !== S.sessionId) {
      version++; session = S.sessionId; cursor = {}; snapshot = null;
      original = []; rows = []; skipped = 0; active = null; loading = failure = false;
      order.value = "page"; filter.value = ""; kind.value = ""; limit = 80;
      list.replaceChildren(); count.hidden = true;
    }
    if (panel.hidden) return;
    if (opened || snapshot !== S.annotations) refresh();
    if (cursor && !original.length && !failure) void load();
  }
  filter.addEventListener("input",() => {limit=80;draw(true);});
  for (const field of [kind, order])
    field.addEventListener("change",() => {limit=80;draw(true);});
  el("add").onclick = () => guarded(() => edit());
  el("copy").onclick = () => guarded(() => copy(matches.map(row =>
    [t("第 {0} 页",[row.page]),row.label,row.author,row.text || row.subject].filter(Boolean).join(" · ")
  ).join("\n")));
  onLanguageChange(refresh);
  return {sync};
}
