// Chromium shares a document-wide undo stack. After switching transcripts
// it can send historyUndo to the hidden field, changing the wrong draft.
// Only the two-reading dialog needs local histories.
export function readingHistory(area, active) {
  const histories=new WeakMap();
  const snapshot=field=>({value:field.value, start:field.selectionStart, end:field.selectionEnd,
    direction:field.selectionDirection, scroll:field.scrollTop});
  function bind(field) {
    const entries=[snapshot(field)];
    let index=0, last="", time=0, composing=false, restoring=false;
    const before=()=>{
      if (restoring || composing) return;
      const now=snapshot(field), previous=entries[index];
      if (now.start!==previous.start || now.end!==previous.end || now.start!==now.end) last="";
      entries[index]=now;
    };
    const record=e=>{
      if (restoring || composing || e.isComposing || entries[index].value===field.value) return;
      const type=e.inputType, now=performance.now();
      const combine=type && type===last && now-time<1000;
      entries.length=index+1;
      if (!combine) index++;
      entries[index]=snapshot(field);
      if (entries.length>64) { entries.shift(); index--; }
      last=["insertText","deleteContentBackward","deleteContentForward"].includes(type) ? type : "";
      time=now;
    };
    field.addEventListener("beforeinput",before);
    field.addEventListener("input",record);
    field.addEventListener("blur",()=>{last="";});
    field.addEventListener("compositionstart",()=>{
      before();
      composing=true;
      last="";
    });
    field.addEventListener("compositionend",e=>{
      composing=false;
      record(e);
    });
    histories.set(field,redo=>{
      const next=index+(redo?1:-1);
      if (field.disabled || composing || !entries[next]) return;
      last="";
      restoring=true;
      try {
        const saved=entries[index=next];
        field.value=saved.value;
        field.focus({preventScroll:true});
        field.setSelectionRange(saved.start,saved.end,saved.direction);
        field.scrollTop=saved.scroll;
        field.dispatchEvent(new Event("input",{bubbles:true}));
      } finally {
        restoring=false;
      }
    });
  }
  function move(e,redo) {
    e.preventDefault();
    e.stopImmediatePropagation();
    histories.get(active())?.(redo);
  }
  area.addEventListener("keydown",e=>{
    if (e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey)) return;
    const key=e.key.toLowerCase();
    if (key==="z" || key==="y") move(e,key==="y" || e.shiftKey);
  },true);
  area.addEventListener("beforeinput",e=>{
    if (e.cancelable && (e.inputType==="historyUndo" || e.inputType==="historyRedo"))
      move(e,e.inputType==="historyRedo");
  },true);
  return bind;
}
