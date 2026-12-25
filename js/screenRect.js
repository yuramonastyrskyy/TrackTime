// An element's box in on-screen pixels, the same ones as pointer events, whatever
// the CSS zoom on it (--tt-ui-scale). Chrome's getBoundingClientRect gives that
// already; Safari up to at least 26.2 gives it in the element's own, unzoomed pixels.

let ownPixels = null; // does this browser leave the zoom out?
function leavesZoomOut() {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:1px;visibility:hidden;zoom:0.5';
  document.body.append(el);
  const w = el.getBoundingClientRect().width;
  el.remove();
  return w > 75;
}

export function screenRect(el) {
  const r = el.getBoundingClientRect();
  ownPixels ??= leavesZoomOut();
  if (!ownPixels) return r;
  let z = 1;
  for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1;
  return new DOMRect(r.x * z, r.y * z, r.width * z, r.height * z);
}
