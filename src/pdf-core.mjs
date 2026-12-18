import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFNumber,
  PDFString,
  PDFHexString,
  PDFRef,
  PDFStream,
  PDFNull,
  rgb,
  degrees,
  StandardFonts,
} from "./vendor/pdf-lib.js";
import { pageGeometry } from "./page-organization-geometry.mjs";
import { pdfObjectBatch } from "./pdf-scheduling.mjs";
import { MODES, validate, uid } from "./model.mjs";
import { indexedView, linkOutlines } from "./outline-links.mjs";
import {forkDocument,graftDocument,incrementalRevision,joinRevision,reserveOriginalRefs,removeUnreachable,misplacedIndex} from './incremental-pdf.mjs';
import {annotationRect,annotationStyle,annotationTitles,annotationTypes,appearanceCommands,isHighlighter} from './annotation-style.mjs';
import {commentIndex, replyParent} from "./annotation-review.mjs";
import {byteKey, destinationNames, destinationArray, sameDestination, writeNamedDestinations} from "./named-destinations.mjs";
import {decodePdfText,pdfStringBytes} from "./pdf-text-string.mjs";
import {actionUri,externalAction,pageLinks,remoteDestination,remoteGoTo,uriText} from "./pdf-links.mjs";
const N = (s) => PDFName.of(s),
  str = (o) =>
    o instanceof PDFString || o instanceof PDFHexString
      ? decodePdfText(o)
      : o instanceof PDFName
        ? o.decodeText()
        : "";
const num = (o) => (o instanceof PDFNumber ? o.asNumber() : null);
// Show byte strings as hex so UTF-16 is never misrepresented as corrupt Unicode.
function readableRaw(o) {
  if (o instanceof PDFString)
    return (
      "<" +
      Array.from(pdfStringBytes(o), (b) => b.toString(16).padStart(2, "0")).join("") +
      ">"
    );
  if (o instanceof PDFArray)
    return "[ " + o.asArray().map(readableRaw).join(" ") + " ]";
  if (o instanceof PDFDict)
    return (
      "<<\n" +
      o
        .entries()
        .map(([k, v]) => k.toString() + " " + readableRaw(v))
        .join("\n") +
      "\n>>"
    );
  return o.toString();
}
export class PdfEngine {
  async open(bytes) {
    this.savedEngine=null;this.pendingSave=null;this.baseHash=null;
    this.bytes = bytes;
    this.doc = await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: true,
      parseSpeed: pdfObjectBatch,
    });
    this.pages = this.doc.getPages();
    this.incrementalSafe=reserveOriginalRefs(this.doc,bytes);
    this.refs = new Map(this.pages.map((p, i) => [p.ref.toString(), i + 1]));
    this.warnings = [];
    this.boxRepairs = new Map();
    const ctx = this.doc.context;
    this.lookup = (o) => {
      try {
        return ctx.lookup(o);
      } catch {
        return undefined;
      }
    };
    this.sources = new Map();
    this.named = this.readNames();
    const nodes = this.readOutlines();
    this.sourceSignatures = [...this.sources.values()].map((d) => {
      try {
        return this.outlineSignature(d);
      } catch (e) {
        this.warnings.push(e.message);
        return null;
      }
    });
    return {
      nodes,
      pageCount: this.pages.length,
      ...(!this.incrementalSafe && misplacedIndex(bytes) ? { misplacedIndex:true } : {}),
      pages: this.pages.map((p,i) => {
        const {box,rotation,userUnit,repairs}=pageGeometry(p);
        if(Object.keys(repairs).length)this.boxRepairs.set(i,repairs);
        return {userUnit,rotation,box,width:box.width,height:box.height,
          ...(p.node.has(N("Annots"))?{hasAnnotations:true}:{})};
      }),
      ...(this.boxRepairs.size ? {invalidPageGeometry:[...this.boxRepairs.keys()].map(i=>i+1)} : {}),
      warnings: this.warnings,
      metadata: {
        title: this.doc.getTitle() || "",
        author: this.doc.getAuthor() || "",
        subject: this.doc.getSubject() || "",
        keywords: this.doc.getKeywords() || "",
      },
    };
  }
  readNames() {
    const {legacy, modern, entries, byBytes, malformed} = destinationNames(this);
    this.unsafeDestinationTree = malformed || entries.length !== byBytes.size;
    this.legacyDests = legacy;
    this.treeDests = modern;
    this.byteDests = byBytes;
    this.destinationEntries = entries;
    return new Map([...legacy, ...modern]);
  }
  destinations({includeAliases=false,forTransfer=false}={}) {
    if (forTransfer) {
      if (this.unsafeDestinationTree) return null;
      return [
        ...Array.from(this.legacyDests.keys(), name=>({name})),
        ...this.destinationEntries.map(({name,value})=>({name,...this.parseDest(value)})),
      ];
    }
    if (includeAliases) {
      return [
        ...Array.from(this.legacyDests, ([name,d]) => ({name, ...this.parseDest(d)})),
        ...this.destinationEntries.map(({name,value}) => ({name, ...this.parseDest(value)})),
      ];
    }
    return Array.from(this.named, ([name,d]) => ({name, ...this.parseDest(d)}));
  }
  resolveStructurePage(ref) {
    // ISO 32000-2 §12.3.2.3. Only use page one once all descendants
    // have been searched. Empty branches must not mask a later content item.
    const root = this.lookup(ref);
    if (!(root instanceof PDFDict) ||
        (str(root.get(N("Type")))!=="StructElem" &&
        !(root.has(N("S")) && (root.has(N("K")) || root.has(N("Pg")))))) return null;
    const stack=[{item:root}], seen=new Set();
    const pageOf=r=>r instanceof PDFRef ? this.refs.get(r.toString()) : undefined;
    while (stack.length) {
      const {item,parentPage}=stack.pop(), node=this.lookup(item);
      if (node instanceof PDFNumber) {
        if (parentPage && Number.isSafeInteger(num(node)) && num(node)>=0) return parentPage;
        continue;
      }
      if (!(node instanceof PDFDict || node instanceof PDFArray) || seen.has(node)) continue;
      seen.add(node);
      if (node instanceof PDFArray) {
        for (let i=node.size()-1;i>=0;i--) stack.push({item:node.get(i),parentPage});
        continue;
      }
      const type=str(this.lookup(node.get(N("Type"))));
      const pg=pageOf(node.get(N("Pg")));
      if (type==="MCR" || type==="OBJR" || node.has(N("MCID")) || node.has(N("Obj"))) {
        const obj=this.lookup(node.get(N("Obj")));
        const objectPage=obj instanceof PDFDict && pageOf(obj.get(N("P")));
        if (pg || objectPage || parentPage) return pg || objectPage || parentPage;
      } else if (node.has(N("K"))) {
        stack.push({item:node.get(N("K")),parentPage:pg});
      } else if (pg && (type==="StructElem" || node.has(N("S")))) {
        // Older files may supply only the leaf's page pointer.
        return pg;
      }
    }
    return this.pages.length ? 1 : null;
  }
  destinationView(a,structureOnly=false) {
    if (!(a instanceof PDFArray) || a.size()<2) return null;
    const pageRef=a.get(0), view=this.lookup(a.get(1));
    if (!(pageRef instanceof PDFRef) || !(view instanceof PDFName)) return null;
    const mode=str(view);
    if (!Object.hasOwn(MODES,mode)) return null;
    const page=(structureOnly?null:this.refs.get(pageRef.toString())) ??
      this.resolveStructurePage(pageRef);
    if (!page) return null;
    const args=[];
    for (let i=0; i<MODES[mode]; i++) {
      if (i+2>=a.size()) {
        args.push(null);
        continue;
      }
      const item=this.lookup(a.get(i+2));
      if (item!==PDFNull && !Number.isFinite(num(item))) return null;
      args.push(num(item));
    }
    if (mode==="FitR" && (args.some(v=>v===null) || args[2]<=args[0] || args[3]<=args[1])) return null;
    if (mode==="XYZ" && args[2]!==null && args[2]<0) return null;
    return {page,mode,args};
  }
  parseDest(obj) {
    let a=this.lookup(obj), named;
    const seen=new Set();
    for (;;) {
      if (a instanceof PDFDict) {
        const sd=this.destinationView(this.lookup(a.get(N("SD"))),true);
        if (sd) return named===undefined ? sd : {...sd,named};
        a=this.lookup(a.get(N("D")));
      }
      const legacy=a instanceof PDFName;
      if (!legacy && !(a instanceof PDFString || a instanceof PDFHexString)) break;
      const bytes=legacy?null:pdfStringBytes(a);
      const name=legacy?str(a):decodePdfText(a,bytes,false), key=legacy ? name : byteKey(bytes);
      const token=(legacy?"N":"S")+key;
      if (seen.has(token)) return null;
      seen.add(token);
      named??=name;
      a=this.lookup((legacy?this.legacyDests:this.byteDests)?.get(key));
    }
    const dest=this.destinationView(a);
    return dest && named!==undefined ? {...dest,named} : dest;
  }
  readOutlines() {
    const root = this.lookup(this.doc.catalog.get(N("Outlines")));
    if (!(root instanceof PDFDict)) return [];
    let recovered = false;
    const out = [],
      stack = [],
      visited = new Set();
    if (root.get(N("First")))
      stack.push({ ref: root.get(N("First")), parent: null });
    while (stack.length) {
      const { ref, parent } = stack.pop(),
        key = ref.toString();
      if (visited.has(key)) {
        this.warnings.push("原书签包含循环引用，已跳过重复节点");
        continue;
      }
      visited.add(key);
      if (out.length >= 200000) throw Error("文档书签超过 200,000 条");
      const d = this.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      const id = uid(),
        sourceRef = key;
      this.sources.set(sourceRef, d);
      const action = this.lookup(d.get(N("A"))),
        dest =
          d.get(N("Dest")) ||
          (action instanceof PDFDict && str(this.lookup(action.get(N("S")))) === "GoTo"
            ? action
            : null),
        normal = this.parseDest(dest);
      // A PDF-XChange transfer into a document without a matching name
      // tree may leave both /N and /Dest as indexed arrays. ISO 32000-2
      // §12.3.2.2 requires a page reference here. Only repair a corroborated
      // local view, never a remote action, a chain or a conflicting pair.
      let parsed = normal;
      if (!normal && dest && !d.has(N("A")) && d.has(N("N"))) {
        const fallback = indexedView(this.lookup(d.get(N("N"))), this.lookup, this.pages.length);
        const value = this.lookup(dest);
        if (fallback && (value instanceof PDFName || value instanceof PDFString ||
            value instanceof PDFHexString || sameDestination(fallback,
              indexedView(value, this.lookup, this.pages.length)))) {
          parsed = fallback;
          recovered = true;
        }
      }
      let remote,uri;
      try { if(!dest && action instanceof PDFDict){
        remote=remoteGoTo(action);
        uri=actionUri(this,action);
      } }
      catch { /* Preserve a malformed action without enabling it. */ }
      let structure;
      // ISO 32000-2 12.3.3. /SE is a link from an outline item to an
      // existing structure element. It is distinct from a /GoTo /SD view.
      try {
        const se=this.lookup(d.get(N("SE")));
        const tag=se instanceof PDFDict && this.lookup(se.get(N("S")));
        if(tag instanceof PDFName)structure={tag:tag.decodeText(),
          linkedView:action instanceof PDFDict && action.has(N("SD"))};
      } catch { /* Preserve unknown structure associations. */ }
      const c = this.lookup(d.get(N("C"))),
        color =
          c instanceof PDFArray && c.size() === 3
            ? "#" +
              c
                .asArray()
                .map((x) =>
                  Math.round(
                    Math.max(0, Math.min(1, num(this.lookup(x)) || 0)) * 255,
                  )
                    .toString(16)
                    .padStart(2, "0"),
                )
                .join("")
            : "#263449";
      const flags = num(this.lookup(d.get(N("F")))) || 0;
      // Preserve all original action dictionaries and named destinations until explicitly edited.
      out.push({
        id,
        parent,
        title: str(this.lookup(d.get(N("Title")))),
        open: (num(this.lookup(d.get(N("Count")))) ?? 0) >= 0,
        bold: !!(flags & 2),
        italic: !!(flags & 1),
        color,
        sourceRef,
        ...(structure?{structure}:{}),
        target: {
          kind: parsed && !normal ? "dest" : d.has(N("Dest")) || d.has(N("A")) ? "preserve" : "none",
          ...(parsed && !normal ? {exchangeFallback:true} : {}),
          actionType: action instanceof PDFDict ? str(action.get(N("S"))) : null,
          uri:uri || (action instanceof PDFDict ? uriText(this.lookup(action.get(N("URI")))) : null),
          ...(uri?{web:true}:{}),
          hasNext:action instanceof PDFDict && !!action.get(N("Next")),
          external:action instanceof PDFDict && ["URI","GoToR","Launch"].includes(str(action.get(N("S")))),
          ...(remote?{remote}:{}),
          ...(parsed || {}),
          label: parsed
            ? parsed.named
              ? `命名目标：${parsed.named}`
              : parsed.mode
            : action instanceof PDFDict
              ? `原始动作：${str(action.get(N("S")))}`
              : "无可解析目标",
        },
        raw: readableRaw(d),
        decoded: {
          Title: str(this.lookup(d.get(N("Title")))),
          target: parsed,
          sourceRef,
        },
      });
      if (d.get(N("Next"))) stack.push({ ref: d.get(N("Next")), parent });
      if (d.get(N("First"))) stack.push({ ref: d.get(N("First")), parent: id });
    }
    if (recovered)
      this.warnings.push("已从书签交换信息恢复本地跳转，保存时将写入对应页面引用。");
    return out;
  }
  outlineSignature(dict) {
    const seen = new Map();
    let count = 0;
    const visit = (object, depth = 0) => {
      if (depth > 64 || ++count > 10000)
        throw Error("原始书签动作过于复杂，无法安全核对来源");
      if (object instanceof PDFRef && this.refs.has(object.toString()))
        return ["page", this.refs.get(object.toString())];
      const value = this.lookup(object);
      if (value instanceof PDFStream) {
        if (seen.has(value)) return ["cycle", seen.get(value)];
        seen.set(value, seen.size);
        // Native writers may reorder a stream dictionary without changing its
        // content (e.g. /Length after /Type in an outline's /SE metadata).
        // Preserve the payload check; serialization order is not identity.
        return [
          "stream",
          visit(value.dict, depth + 1),
          Array.from(value.getContents()),
        ];
      }
      if (value instanceof PDFDict || value instanceof PDFArray) {
        if (seen.has(value)) return ["cycle", seen.get(value)];
        seen.set(value, seen.size);
        if (value instanceof PDFArray)
          return value.asArray().map((v) => visit(v, depth + 1));
        return value
          .entries()
          .sort(([a], [b]) => a.toString().localeCompare(b.toString()))
          .map(([k, v]) => [k.toString(), visit(v, depth + 1)]);
      }
      if (value instanceof PDFString || value instanceof PDFHexString)
        return ["bytes", Array.from(value.asBytes())];
      if (value instanceof PDFNumber) {
        // Native writers remove binary floating-point noise (e.g.
        // 746.1490100000001 -> 746.14901). Only collapse a handful of ULPs
        // around their eight-decimal serialization grid. Real coordinate,
        // zoom and action changes still fail source-identity validation.
        const number = value.asNumber(), rounded = Number(number.toFixed(8));
        if (Number.isFinite(number) && Math.abs(number - rounded) <= Number.EPSILON * Math.max(1, Math.abs(number)) * 4)
          return String(rounded);
      }
      if (value === undefined && object !== undefined)
        throw Error("原始书签包含失效引用，无法安全核对来源");
      return value?.toString() ?? null;
    };
    const outlineValue = (key, object) => {
      const value = this.lookup(object);
      // The editor writes 8-bit RGB components as byte / 255. Native PDF
      // writers may round those fractions to eight decimal places on a later
      // save. Recognize only that tiny serialization error for outline colors;
      // destinations, actions, arbitrary numbers and non-8-bit colors stay exact.
      if (
        key.decodeText() === "C" &&
        value instanceof PDFArray &&
        value.size() === 3
      )
        return value.asArray().map((component) => {
          const number = this.lookup(component);
          if (number instanceof PDFNumber) {
            const v = number.asNumber(),
              byte = Math.round(v * 255);
            if (v >= 0 && v <= 1 && Math.abs(v - byte / 255) <= 5e-9)
              return ["rgb-byte", byte];
          }
          return visit(component);
        });
      return visit(object);
    };
    return JSON.stringify(
      dict
        .entries()
        .filter(
          ([k]) =>
            !["Parent", "Next", "Prev", "First", "Last", "Count"].includes(
              k.decodeText(),
            ),
        )
        .sort(([a], [b]) => a.toString().localeCompare(b.toString()))
        .map(([k, v]) => [k.toString(), outlineValue(k, v)]),
    );
  }
  writeOutlines(nodes, previousNames) {
    validate(nodes, this.pages.length);
    const destinationRefs = writeNamedDestinations(this,nodes,previousNames);
    const ctx = this.doc.context;
    if (!nodes.length) {
      this.doc.catalog.delete(N("Outlines"));
      return;
    }
    const root = ctx.obj({ Type: "Outlines" }),
      previousRoot=this.doc.catalog.get(N('Outlines')),
      rootRef = previousRoot instanceof PDFRef?previousRoot:ctx.register(root),
      dicts = new Map(),
      refs = new Map(),
      usedRefs = new Set([rootRef.toString()]);
    ctx.assign(rootRef,root);
    for (const n of nodes) {
      const src = this.sources.get(n.sourceRef),
        d = ctx.obj({});
      if (src)
        for (const [k, v] of src.entries())
          if (
            ![
              "Parent",
              "Prev",
              "Next",
              "First",
              "Last",
              "Count",
              "Title",
              "C",
              "F",
            ].includes(k.decodeText())
          )
            d.set(k, v);
      // Retain the original encoding and inline language tags on style,
      // order or destination edits. Replacement titles use UTF-16BE.
      const title=src?.get(N("Title"));
      const original=title && this.lookup(title);
      d.set(N("Title"), (original instanceof PDFString || original instanceof PDFHexString) &&
        str(original)===n.title ? title : PDFHexString.fromText(n.title));
      d.set(N("F"), PDFNumber.of((n.bold ? 2 : 0) + (n.italic ? 1 : 0)));
      d.set(
        N("C"),
        ctx.obj(
          [1, 3, 5].map((i) => parseInt(n.color.slice(i, i + 2), 16) / 255),
        ),
      );
      if(n.structure?.detached===true)d.delete(N("SE"));
      if (n.target.kind === "external") {
        d.delete(N("Dest"));
        if (n.target.exchangeFallback) d.delete(N("N"));
        d.set(N("A"),externalAction(ctx,n.target));
      } else if (n.target.kind === "dest" || n.target.kind === "none") {
        if (n.target.exchangeFallback) d.delete(N("N"));
        d.delete(N("A"));
        d.delete(N("Dest"));
        if (n.target.kind === "dest")
          d.set(N("Dest"), destinationRefs.get(n.id) || destinationArray(this,n.target));
      } else if (!src) throw Error("原始动作已失去来源，请重新指定该书签目标");
      dicts.set(n.id, d);
      let ref=this.outlineRefs?.get(n.id);
      if(!ref&&this.reuseSourceRefs!==false&&src){const match=/^(\d+) (\d+) R$/.exec(n.sourceRef||'');if(match)ref=PDFRef.of(+match[1],+match[2]);}
      if(ref&&usedRefs.has(ref.toString()))ref=null;
      if(ref)ctx.assign(ref,d);else ref=ctx.register(d);
      usedRefs.add(ref.toString());
      refs.set(n.id,ref);
    }
    linkOutlines(nodes,dicts,refs,root,rootRef);
    this.doc.catalog.set(N("Outlines"), rootRef);
    this.outlineRefs=refs;
  }
  // Never rewrite the source or coerce a signature into a repaired copy.
  // Append a page-only revision to an independent graph. If the input
  // cannot be updated incrementally, leave it to the regular recovery path.
  async pageBoxCopy() {
    if(!this.boxRepairs.size||!this.incrementalSafe||this.doc.isEncrypted||
        this.doc.catalog.has(N("Perms")))return null;
    // A directly embedded field dictionary may not have an indirect ID.
    const seen=new Set(),stack=[];
    for(const [,obj] of this.doc.context.enumerateIndirectObjects()){
      stack.push(obj);
      while(stack.length){
        const value=stack.pop(),o=value instanceof PDFStream?value.dict:value;
        if(!(o instanceof PDFDict||o instanceof PDFArray)||seen.has(o))continue;
        seen.add(o);
        if(o instanceof PDFDict){
          if(o.has(N("ByteRange"))||o.lookup(N("Type"))===N("Sig")||
             o.lookup(N("Type"))===N("DocTimeStamp")||o.lookup(N("FT"))===N("Sig"))return null;
          for(const [,child] of o.entries())if(child instanceof PDFDict||child instanceof PDFArray)stack.push(child);
        }else for(let i=0;i<o.size();i++){
          const child=o.get(i);
          if(child instanceof PDFDict||child instanceof PDFArray)stack.push(child);
        }
      }
    }
    const {doc}=forkDocument(this.doc);
    const pages=doc.getPages();
    for(const [index,fields] of this.boxRepairs){
      for(const [key,value]of Object.entries(fields))
        pages[index].node.set(N(key),doc.context.obj(value));
    }
    const revision=await incrementalRevision(this.doc,doc,this.bytes);
    return revision?joinRevision(this.bytes,revision.delta):null;
  }
  async acceptsPageContent(patch) {
    const ref = this.pages[patch.page - 1]?.ref;
    if (!this.incrementalSafe || patch.pages !== this.pages.length ||
        !Number.isSafeInteger(patch.page) || !ref || !Array.isArray(patch.ref) ||
        ref.objectNumber !== patch.ref[0] || ref.generationNumber !== patch.ref[1] ||
        typeof patch.data !== "string" || !patch.data.length || patch.data.length > 3 * 1024 * 1024)
      return false;
    if (!this.baseHash) {
      const digest = await crypto.subtle.digest("SHA-256", this.bytes);
      this.baseHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    }
    return patch.sourceHash === this.baseHash;
  }
  async save({
    nodes,
    rotations = {},
    annotations = [],
    metadata = null,
    showBookmarks = true,
    contentBytes = null,
    contentPatch = null,
    contentRevision = null,
    incrementalResult = false,
    baseHash = null,
    compact = false,
  }, progress = () => {}) {
    progress({stage:'准备保存',completed:0,total:1});
    const previous=this.savedEngine||this;
    const reuseContent=!!contentRevision&&previous.contentRevision===contentRevision;
    const patch = !contentBytes && contentPatch;
    if (patch && (!incrementalResult || compact || !contentRevision ||
        !await this.acceptsPageContent(patch))) return {needsContent: true};
    let base=previous;
    if(contentBytes&&!reuseContent){base=new PdfEngine();await base.open(contentBytes);}
    else if(patch) {
      // A patch describes the full page relative to the opened source.
      // Never stack it on top of a different page's previous edit.
      if(previous.contentRevision && previous.patchedPage !== patch.page)base=this;
    }
    else if(!contentBytes&&previous.contentRevision)base=this;
    const working = new PdfEngine();
    const fork=forkDocument(base.doc);
    working.doc=fork.doc;working.bytes=base.bytes;
    working.pages=working.doc.getPages();working.refs=base.refs;
    working.lookup=o=>working.doc.context.lookup(o);
    working.sources=new Map([...base.sources].map(([key,value])=>[key,fork.copy(value)]));
    working.sourceSignatures=base.sourceSignatures;
    if (patch) {
      working.patchedPage = patch.page;
      if (!reuseContent) {
        const context = working.doc.context;
        const data = Uint8Array.from(atob(patch.data), c => c.charCodeAt(0));
        const stream = context.register(context.flateStream(data));
        working.pages[patch.page - 1].node.set(N("Contents"), stream);
      }
    }
    if (contentBytes&&!reuseContent) {
      const keys = [...this.sources.keys()],
        values = [...working.sources.values()];
      if (
        keys.length !== values.length ||
        this.sourceSignatures.some(
          (key, i) => key === null || key !== working.sourceSignatures[i],
        )
      )
        throw Error("内容预览的原始书签来源发生变化，请重新打开文档");
      working.sources = new Map(keys.map((key, i) => [key, values[i]]));
    }
    // Previous Folio annotations are replaced by the current undoable snapshot.
    // Existing annotations belonging to other editors remain untouched.
    for(const [number,refs] of base.addedAnnotations||[]) {
      const page=working.pages[number-1],list=page.node.lookup(N('Annots'));
      if(list instanceof PDFArray)page.node.set(N('Annots'),working.doc.context.obj(list.asArray().filter(r=>!refs.has(r.toString()))));
    }
    working.addedAnnotations=new Map();
    for(const p of Object.keys(base.appliedRotations||{}))if(!Object.hasOwn(rotations,p))
      working.pages[Number(p)-1].setRotation(degrees(pageGeometry(this.pages[Number(p)-1]).rotation));
    working.appliedRotations=rotations;
    working.contentRevision=contentBytes||patch?contentRevision||crypto.randomUUID():null;
    working.outlineRefs=base.outlineRefs;working.reuseSourceRefs=!contentBytes||reuseContent;
    working.writeOutlines(nodes, base.addedDestinations);
    for (const [p, a] of Object.entries(rotations)) {
      if (!working.pages[Number(p) - 1] || !Number.isFinite(a) || a % 90)
        throw Error("旋转参数无效");
      working.pages[Number(p) - 1].setRotation(degrees(a));
    }
    const notes = new Map(), duplicateIds = new Set(), seenIds = new Set();
    for (const {id} of annotations) {
      if (!id) continue;
      if (seenIds.has(id)) duplicateIds.add(id);
      seenIds.add(id);
    }
    for (const a of annotations) {
      // Legacy imports can have duplicated local ids. Give the copies distinct
      // /NM values. Do not silently bind an ambiguous reply to the wrong note.
      const duplicate = duplicateIds.has(a.id);
      const ref = working.addAnnotation(duplicate ? {...a,id:uid()} : a,notes);
      if (typeof a.id === "string" && a.id) {
        if (!duplicate) notes.set(a.id,{ref,page:a.page});
      }
    }
    if (metadata) {
      working.doc.setTitle(metadata.title || "");
      working.doc.setAuthor(metadata.author || "");
      working.doc.setSubject(metadata.subject || "");
      working.doc.setKeywords(
        (metadata.keywords || "")
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean),
      );
    }
    if (showBookmarks) working.doc.catalog.set(N("PageMode"), N("UseOutlines"));
    else if(working.doc.catalog.get(N('PageMode'))===N('UseOutlines'))working.doc.catalog.delete(N('PageMode'));
    if(base!==previous&&!compact&&previous.incrementalSafe!==false){
      const imported=await graftDocument(previous.doc,working.doc,progress);
      working.doc=imported.doc;working.pages=working.doc.getPages();working.refs=new Map(working.pages.map((p,i)=>[p.ref.toString(),i+1]));
      working.sources=new Map([...working.sources].map(([k,v])=>[k,imported.copy(v)]));
      working.outlineRefs=new Map([...(working.outlineRefs||[])].map(([k,v])=>[k,imported.copy(v)]));
      working.addedAnnotations=new Map([...working.addedAnnotations].map(([k,v])=>[k,new Set([...v].map(ref=>imported.refs.get(ref).toString()))]));
      base=previous;working.bytes=base.bytes;
    }
    const revision=compact||base.incrementalSafe===false?null:await incrementalRevision(base.doc,working.doc,base.bytes,progress);
    const complete=revision?null:forkDocument(working.doc).doc;
    working.doc.folioWrittenRefs=revision?revision.writtenRefs:removeUnreachable(complete);
    const bytes=revision?joinRevision(base.bytes,revision.delta):await complete.save({
      useObjectStreams: true,
      objectsPerTick: pdfObjectBatch,
      addDefaultPage: false,
    });
    if(incrementalResult){
      working.incrementalSafe=reserveOriginalRefs(working.doc,bytes);
      working.bytes=bytes;this.pendingSave=working;
      // The first unprotected save can append to the opened file too. Bind the
      // immutable source bytes to the desktop ticket before selecting that
      // path; a same-name file or a different Save As target is not evidence.
      if(revision && baseHash && !base.baseHash){
        const digest=await crypto.subtle.digest('SHA-256',base.bytes);
        base.baseHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      }
      const append=!!revision && !!baseHash && baseHash===base.baseHash;
      return {bytes:append?revision.delta:bytes.slice(),append,baseLength:base.bytes.length,baseHash:base.baseHash,
        mode:revision?'incremental':'full',objects:revision?.objects,deltaBytes:revision?.delta.length,totalBytes:bytes.length};
    }
    return bytes;
  }
  pendingCopy() {
    if(!this.pendingSave)throw Error('没有待确认的保存');
    // The original IPC payload may have contained only the incremental tail.
    // Return the exact same revision, including its immutable base.
    return this.pendingSave.bytes.slice();
  }
  discardSave() {
    this.pendingSave=null;
  }
  commitSave({sha256}){if(!this.pendingSave)throw Error('没有待确认的保存');this.pendingSave.baseHash=sha256;this.savedEngine=this.pendingSave;this.pendingSave=null;return true;}
  comments(cursor) { return commentIndex(this.pages, cursor); }
  pageLinks({page,includeWeb=false}) { return pageLinks(this,page,includeWeb); }
  remoteDestination(request) { return remoteDestination(this,request); }
  addAnnotation(a,notes) {
    const page = this.pages[a.page - 1];
    if (!page) throw Error("批注页码无效");
    const r = annotationRect(a);
    if (
      !Array.isArray(r) ||
      r.length !== 4 ||
      r.some((x) => !Number.isFinite(x))
    )
      throw Error("批注坐标无效");
    const style=annotationStyle(a);
    const ctx = this.doc.context,
      color = [1, 3, 5].map(
        (i) => parseInt(style.color.slice(i, i + 2), 16) / 255,
      ),
      sub =
        annotationTypes[a.type];
    const obj = {
      Type: "Annot",
      Subtype: sub,
      Rect: r,
      C: color,
      F: 4,
      P: page.ref,
      Subj: PDFHexString.fromText(a.subject || annotationTitles[a.type]),
      NM: PDFHexString.fromText("Folio-" + (typeof a.id === "string" && a.id.length <= 128 && a.id || uid())),
      Contents: PDFHexString.fromText(a.text || ""),
      T: PDFHexString.fromText("Folio"),
      M: PDFString.of(
        "D:" +
          new Date()
            .toISOString()
            .replace(/[-:TZ.]/g, "")
            .slice(0, 14) +
          "Z",
      ),
    };
    if (a.replyTo) {
      if (a.type !== "note") throw Error("回复必须使用便笺批注");
      if (a.replyTo.draftId != null) {
        const parent=notes?.get(a.replyTo.draftId);
        if (!parent || parent.page!==a.page) throw Error("无法定位本页的原批注，请检查回复关系");
        obj.IRT=parent.ref;
      } else obj.IRT = replyParent(page, a.replyTo);
      obj.RT = N("R");
    }
    // ISO 32000-2 12.5.2, 12.5.5 and 12.5.6. Every visible annotation,
    // including Text, has its own normal appearance. No reader-specific icon
    // or line-ending synthesis is needed when rendering or printing it.
    if (['Highlight','Underline','StrikeOut','Squiggly'].includes(sub)) {
      obj.QuadPoints = [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]];
    } else if (sub === "Text") {
      obj.Name = N("Comment");
    } else {
      const {pattern} = style;
      const pen = sub === "Square" || sub === "Circle"
        ? Math.min(style.width, (r[2] - r[0]) / 2, (r[3] - r[1]) / 2) : style.width;
      obj.BS = ctx.obj(pattern.length ? { W: pen, S: "D", D: pattern } : { W: pen, S: "S" });
      if (sub === "Ink") obj.InkList = a.paths;
      if (sub === "Line") {
        obj.L = a.line;
        obj.LE = [N("None"), N(a.type === "arrow" ? "OpenArrow" : "None")];
      }
    }
    obj.CA = style.opacity;
    const gs = ctx.obj({ Type: "ExtGState", CA: style.opacity, ca: style.opacity,
      BM: isHighlighter(a.type) ? "Multiply" : "Normal" });
    const appearance = ctx.flateStream(appearanceCommands({...a, rect: r}, style, color), {
      Type: "XObject", Subtype: "Form", BBox: r,
      Resources: ctx.obj({ExtGState: ctx.obj({GS: gs})}),
    });
    obj.AP = ctx.obj({ N: ctx.register(appearance) });
    const ref=ctx.register(ctx.obj(obj)),list=page.node.lookup(N('Annots'));
    page.node.set(N('Annots'),ctx.obj([...(list instanceof PDFArray?list.asArray():[]),ref]));
    if(this.addedAnnotations){if(!this.addedAnnotations.has(a.page))this.addedAnnotations.set(a.page,new Set());this.addedAnnotations.get(a.page).add(ref.toString());}
    return ref;
  }
  async extractPages(indices) {
    if (
      !indices.length ||
      indices.some(
        (i) => !Number.isInteger(i) || i < 0 || i >= this.pages.length,
      )
    )
      throw Error("提取页码无效");
    const out = await PDFDocument.create();
    for (const p of await out.copyPages(this.doc, indices)) out.addPage(p);
    return out.save({ objectsPerTick: pdfObjectBatch });
  }
  async merge(bytes) {
    const out = await PDFDocument.create();
    for (const p of await out.copyPages(this.doc, this.doc.getPageIndices()))
      out.addPage(p);
    const other = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: pdfObjectBatch });
    for (const p of await out.copyPages(other, other.getPageIndices()))
      out.addPage(p);
    return out.save({ objectsPerTick: pdfObjectBatch });
  }
}
