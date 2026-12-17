// All coordinates here are unrotated page units. A drag builds one index,
// then binary-searches it with a fixed tolerance in screen pixels.
const slots = [0, .5, 1];
function indexes(rects, axis, edge, cross, span, page, extent) {
  const sides = [], centers = [];
  const add = (r, page = false) => {
    const from = r[cross], to = from + r[span];
    for (const k of slots) {
      const pos = r[axis] + r[edge] * k;
      if (pos < 0 || pos > extent) continue;
      (k === .5 ? centers : sides).push({pos,from,to,page});
    }
  };
  add(page, true);
  for (const rect of rects) add(rect);
  // Deduplicate long aligned columns. Repeated identical coordinates need
  // only one guide, and the guide should span all aligned neighbours.
  const merge = list => {
    const out = [];
    for (const item of list.sort((a,b)=>a.pos-b.pos)) {
      const prev = out.at(-1);
      if (prev && item.pos - prev.pos < .0001) {
        prev.from = Math.min(item.from, prev.from);
        prev.to = Math.max(item.to, prev.to);
        prev.page ||= item.page;
      } else out.push(item);
    }
    return out;
  };
  return {sides:merge(sides),centers:merge(centers)};
}

function nearest(index, start, size, tolerance) {
  let best = null;
  for (const k of slots) {
    const pos = start + k * size;
    const list = k === .5 ? index.centers : index.sides;
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].pos < pos) lo = mid + 1;
      else hi = mid;
    }
    for (const item of [list[lo-1], list[lo]]) {
      if (!item) continue;
      const delta = item.pos - pos, dist = Math.abs(delta);
      if (dist <= tolerance && (!best || dist < best.dist ||
          (dist === best.dist && item.page && !best.page)))
        best = {...item, delta, dist};
    }
  }
  return best;
}

export function guideIndex(rects, width, height) {
  const page = {x:0,y:0,width,height};
  const targets = rects.filter(r=>r && r.width>0 && r.height>0 &&
    Number.isFinite(r.x+r.y+r.width+r.height) &&
    r.x+r.width>0 && r.x<width && r.y+r.height>0 && r.y<height);
  return {
    x:indexes(targets,"x","width","y","height",page,width),
    y:indexes(targets,"y","height","x","width",page,height),
  };
}

export function alignDrag(index, box, offset, scale, axisLocked=false) {
  const tolerance = 3 / scale;
  const x = axisLocked && !offset.x ? null : nearest(index.x,box.x+offset.x,box.width,tolerance);
  const y = axisLocked && !offset.y ? null : nearest(index.y,box.y+offset.y,box.height,tolerance);
  const dx = offset.x + (x?.delta || 0), dy = offset.y + (y?.delta || 0);
  const guide = (match, from, extent) => match && ({
    pos:match.pos, from:Math.min(match.from,from), to:Math.max(match.to,from+extent),
  });
  return {x:dx, y:dy, vertical:guide(x,box.y+dy,box.height), horizontal:guide(y,box.x+dx,box.width)};
}
