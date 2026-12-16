// PDF points, using the editor's top-down unrotated page coordinates.
// Always derive a drag from its initial frame. Integrating pointer events
// accumulates rounding error and makes reversing a clamped drag jump.
export const frameHandles = ["nw","n","ne","e","se","s","sw","w"];

export function resizeFrame(frame, edge, dx, dy, proportional = false) {
  const west=edge.includes("w"), north=edge.includes("n");
  const horizontal=west || edge.includes("e"), vertical=north || edge.includes("s");
  const minW=Math.min(frame.width,10), minH=Math.min(frame.height,10);
  let width=frame.width+(horizontal ? (west ? -dx : dx) : 0);
  let height=frame.height+(vertical ? (north ? -dy : dy) : 0);
  if (proportional && horizontal && vertical && frame.width>0 && frame.height>0) {
    const r=(width*frame.width+height*frame.height)/(frame.width**2+frame.height**2);
    const factor=Math.max(minW/frame.width,minH/frame.height,
      Math.min(14400/frame.width,14400/frame.height,r));
    width=frame.width*factor;
    height=frame.height*factor;
  } else {
    width=Math.min(14400,Math.max(minW,width));
    height=Math.min(14400,Math.max(minH,height));
  }
  return {...frame,x:west ? frame.x+frame.width-width : frame.x,
    y:north ? frame.y+frame.height-height : frame.y,width,height};
}

export function handleCursor(edge, rotation) {
  const step=Math.round(rotation/45);
  return ["nwse","ns","nesw","ew"][(frameHandles.indexOf(edge)+step+8)%4]+"-resize";
}
