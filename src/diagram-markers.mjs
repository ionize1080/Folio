// Xy-pic builds an arrowhead from two tiny, complementary font shows
// and a stroked shaft. Their byte values can look like '/', digits or
// control characters. They stay in the object editor and in the original
// stream, but must not become words when a nearby formula is edited.
const face = o => o?.fontName?.replace(/^[A-Z]{6}\+/, "");
function component(o, font) {
  return o?.type==="text" && o.flowEditable && !o.fontKey &&
    o.fontResolution==="unresolved" && face(o)===font && o.renderMode===0 &&
    o.flowGroup==null && o.structureParagraph==null && o.formScope==null &&
    (o.glyphs?.length??0)<=1 && o.text?.trimEnd().length<=1 &&
    o.size>0 && o.bounds[2]-o.bounds[0]<=.5*o.size && o.bounds[3]-o.bounds[1]<=.5*o.size;
}
function touches(o,x,y,eps) {
  const b=o.bounds;
  return b[0]-eps<=x && b[2]+eps>=x && b[1]-eps<=y && b[3]+eps>=y;
}

export function diagramMarkers(objects) {
  const markers=new Set();
  for (let i=0;i+2<objects.length;i++) {
    const a=objects[i], b=objects[i+1];
    if (!component(a,"XYCMAT-Medium") || !component(b,"XYCMBT-Medium")) continue;
    const [, , , , x,y]=a.matrix, em=a.size, eps=em*.03;
    if (Math.abs(b.size-em)>eps || Math.abs(b.matrix[4]-x)>eps || Math.abs(b.matrix[5]-y)>eps ||
        !touches(a,x,y,eps) || !touches(b,x,y,eps)) continue;
    const shaft=objects[i+2];
    if (shaft.type!=="path" || shaft.fillMode!==0 || !touches(shaft,x,y,eps)) continue;
    const [l,d,r,t]=shaft.bounds;
    if (Math.max(r-l,t-d)<em*.8) continue;
    // Diagonal shafts have a separate short terminal segment at the tip.
    if (Math.min(r-l,t-d)>em*.25) {
      const tip=objects[i+3];
      if (tip?.type!=="path" || tip.fillMode!==0 || !touches(tip,x,y,eps) ||
          Math.max(tip.bounds[2]-tip.bounds[0],tip.bounds[3]-tip.bounds[1])>em*.25) continue;
    }
    markers.add(a.index);
    markers.add(b.index);
    const u=objects[i-2], v=objects[i-1];
    // Two quarter-circle pieces can form a hook at the other end.
    if (component(u,"XYBSQL-Medium") && component(v,"XYBSQL-Medium") &&
        Math.abs(u.size-em)<eps && Math.abs(v.size-em)<eps &&
        Math.abs(u.bounds[0]-v.bounds[0])<eps && Math.abs(u.bounds[2]-v.bounds[2])<eps &&
        Math.abs(u.bounds[3]-v.bounds[1])<em*.08 && t-d<em*.25 &&
        Math.abs(x-r)<em*.15 && touches(u,l,(d+t)/2,eps)) {
      markers.add(u.index);
      markers.add(v.index);
    }
  }
  return markers;
}
