// Page coordinates are top-down. Keep a second set of coordinates along the
// line for caret navigation, selection bands and hit testing. They share the
// page origin, so SVG and pointer events can use opposite rotations.
export function rotatePoint(angle) {
  const a = angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return (x, y) => [c*x - s*y, s*x + c*y];
}

function box(g, point) {
  const [x,y] = point(g.x + g.w/2, g.y + g.h/2);
  const [a,b] = point(g.w,0), [c,d] = point(0,g.h);
  const w = Math.abs(a) + Math.abs(c), h = Math.abs(b) + Math.abs(d);
  return {x:x-w/2, y:y-h/2, w, h};
}

export function angledLayout(m, horizontal) {
  const angle = m.rotation, old = m.originalLayout, f = m.frame;
  const project = rotatePoint(-angle), back = rotatePoint(angle);
  const [dx,dy] = project(f.x-old.frame.x, f.y-old.frame.y);
  const [c,s] = back(1,0);
  const dw = f.width-old.frame.width, dh = f.height-old.frame.height;
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  const glyphs = old.glyphs.map(g => {
    const [originX,baseline] = project(g.originX,g.baseline);
    const ink = box(g,project);
    const size = g.style?.size || m.size;
    // Project individual glyphs. Projecting an axis-aligned paragraph box
    // would treat the empty corners as extra lines at diagonal angles.
    left = Math.min(left,originX);
    right = Math.max(right,ink.x+ink.w);
    top = Math.min(top,baseline-size*.85);
    bottom = Math.max(bottom,baseline+size*.25);
    return {...g, ...ink, originX, baseline};
  });
  const width = Math.max(1, right-left, m.size*2);
  const height = Math.max(1, bottom-top, m.size*m.lineHeight);
  const frame = {
    x:left+dx, y:top+dy,
    width:Math.max(1,width+Math.abs(c)*dw+Math.abs(s)*dh),
    height:Math.max(1,height+Math.abs(s)*dw+Math.abs(c)*dh),
  };
  const result = horizontal({
    ...m, rotation:0, frame, originalBaseline:glyphs[0].baseline, baselineOffset:undefined,
    originalLayout:{...old, glyphs, frame:{x:left,y:top,width,height}},
  });
  result.glyphs = result.glyphs.map((g,i) => {
    const [originX,baseline] = back(g.originX,g.baseline);
    // A projected axis-aligned ink box can extend past both caret stops.
    // Use the actual line interval to decide which half of the glyph was
    // clicked. Keep the larger ink bounds for clipping and collision checks.
    const next = result.glyphs[i+1];
    const step = next?.line===g.line ? next.originX-g.originX : 0;
    const slot = step>0 && step<g.size*2.5 ? step : g.advance;
    const local = {x:g.originX, y:g.baseline-g.size*.85, w:Math.max(slot || 0,.01),
      h:g.size, originX:g.originX, baseline:g.baseline};
    const before = glyphs[i], source = old.glyphs[i];
    // An axis-aligned ink box expands on each round trip. Preserve the
    // measured source ink for unchanged slots, even when the frame moves.
    const retained = before && before.start===g.start && before.text===g.text &&
      Math.abs(before.originX+dx-g.originX)<.001 && Math.abs(before.baseline+dy-g.baseline)<.001 &&
      Math.abs(before.w-g.w)<.001 && Math.abs(before.h-g.h)<.001;
    const ink = retained ? {x:source.x+(f.x-old.frame.x),y:source.y+(f.y-old.frame.y),
      w:source.w,h:source.h} : box(g,back);
    return {...g, ...ink, originX, baseline, rotation:angle, local};
  });
  result.anchors = result.anchors.map(a => {
    if (!a) return a;
    const [x,y] = back(a.x,a.y);
    return {...a, x,y, rotation:angle, local:{x:a.x,y:a.y}};
  });
  // The horizontal pass measured projected boxes, which include empty
  // corners. Use page-space ink here, as the native PDF writer does.
  result.frameOverset = result.glyphs.some(g => g.text.trim() &&
    (g.x<f.x-.5 || g.y<f.y-.5 || g.x+g.w>f.x+f.width+.5 || g.y+g.h>f.y+f.height+.5));
  result.overflow = result.frameOverset && !m.allowOverflow;
  return result;
}
