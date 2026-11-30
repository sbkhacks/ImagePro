/** Pure crop geometry shared by the editor and regression tests. */
(function(root) {
  'use strict';
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  function dragCrop(o, handle, dx, dy, W, H) {
    if (handle === 'move') return {...o, x:clamp(o.x+dx,0,W-o.w), y:clamp(o.y+dy,0,H-o.h)};
    const east=handle.includes('e'), west=handle.includes('w'), north=handle.includes('n'), south=handle.includes('s');
    const minW=Math.min(20,o.w), minH=Math.min(20,o.h);
    if (!o.ratio) {
      const x1=west?clamp(o.x+dx,0,o.x+o.w-minW):o.x;
      const y1=north?clamp(o.y+dy,0,o.y+o.h-minH):o.y;
      const x2=east?clamp(o.x+o.w+dx,o.x+minW,W):o.x+o.w;
      const y2=south?clamp(o.y+o.h+dy,o.y+minH,H):o.y+o.h;
      return {...o,x:x1,y:y1,w:x2-x1,h:y2-y1};
    }
    const r=o.ratio;
    // Anchor the opposite corner/edge; edge-only drags expand symmetrically on the other axis.
    const ax=west?o.x+o.w:east?o.x:o.x+o.w/2;
    const ay=north?o.y+o.h:south?o.y:o.y+o.h/2;
    const capW=west?ax:east?W-ax:2*Math.min(ax,W-ax);
    const capH=north?ay:south?H-ay:2*Math.min(ay,H-ay);
    const maxW=Math.min(capW,capH*r);
    const targetW=o.w+(east?dx:west?-dx:0), targetH=o.h+(south?dy:north?-dy:0);
    let desired=east||west?targetW:targetH*r;
    if ((east||west)&&(north||south)) desired=(targetW*r*r+targetH*r)/(r*r+1);
    const w=clamp(desired,Math.min(maxW,Math.max(minW,minH*r)),maxW), h=w/r;
    return {...o,x:west?ax-w:east?ax:ax-w/2,y:north?ay-h:south?ay:ay-h/2,w,h};
  }
  function setRatio(o,ratio,W,H) {
    if (!ratio) return {...o,ratio:null};
    const w=Math.min(o.w,o.h*ratio,W,H*ratio), h=w/ratio;
    return {...o,ratio,w,h,x:clamp(o.x+(o.w-w)/2,0,W-w),y:clamp(o.y+(o.h-h)/2,0,H-h)};
  }
  function pixelRect(o,W,H) {
    const x=clamp(Math.round(o.x),0,W-1),y=clamp(Math.round(o.y),0,H-1);
    return {x,y,w:clamp(Math.round(o.x+o.w)-x,1,W-x),h:clamp(Math.round(o.y+o.h)-y,1,H-y)};
  }
  const api={dragCrop,setRatio,pixelRect};
  if(typeof module!=='undefined'&&module.exports) module.exports=api; else root.CropGeometry=api;
})(typeof window!=='undefined'?window:globalThis);
