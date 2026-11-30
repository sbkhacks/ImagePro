/**
 * ImagePro - UI controller.
 *
 * Non-destructive model:  base (ImageData, changed only by crop/rotate/flip/resize)
 *                         + params (sliders + filter)  ->  IP.process()  ->  canvas
 * Pending params are baked into `base` only on explicit Apply edits; they are then reset
 * and undo/redo restores both pixels and slider state exactly.
 */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const MAX_DIM = 4096, MAX_PIXELS = 8_000_000, MAX_BYTES = 25 * 1024 * 1024, MAX_HISTORY = 40, MAX_HISTORY_BYTES = 400 * 1024 * 1024;
  const ADJ = { brightness: 'Brightness', contrast: 'Contrast', saturation: 'Saturation', exposure: 'Exposure', gamma: 'Gamma' };

  const state = {
    base: null, baseHist: null, out: null, name: 'image',
    params: { ...IP.DEFAULT_PARAMS }, zoom: 1, savedEntry: null, savedParams: null, imported: null, split: false,
    history: [], index: -1, crop: null
  };
  const view = $('mainCanvas');
  const ctx = view.getContext('2d');
  let thumbnailBase = undefined, thumbnailParams = null;
  let frame = 0, comparing = false, loadToken = 0, compareBase = null, outputHistogram = null, cachedAnalysis = null;
  const dirty = () => !!state.base && (state.base !== state.savedEntry?.base || JSON.stringify(state.params) !== state.savedParams);

  // ---------- Helpers ----------
  function setStatus(text, type = 'info') {
    const el = $('statusText');
    el.textContent = text;
    el.style.color = type === 'error' ? 'var(--error)' : type === 'success' ? 'var(--success)' : 'var(--ink-secondary)';
  }

  let toastTimer = 0;
  /** Errors are shown in a visible toast as well as the status bar. */
  function notify(text, type = 'error') {
    setStatus(text, type);
    if (type !== 'error') return;
    const t = $('toast');
    t.textContent = text; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 5000);
  }

  function setEnabled(on) {
    document.querySelectorAll('[data-needs-image]').forEach(el => { el.disabled = !on; });
  }

  function baseCanvas() {
    const c = document.createElement('canvas');
    c.width = state.base.width; c.height = state.base.height;
    c.getContext('2d').putImageData(state.base, 0, 0);
    return c;
  }

  // ---------- Rendering ----------
  function render() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (!state.base) return;
    const { width: w, height: h, data } = state.base;
    const t0 = performance.now();
    state.out = IP.process(data, w, h, state.params);
    const lastMs = Math.round(performance.now() - t0);
    ctx.putImageData(comparing ? state.base : new ImageData(state.out, w, h), 0, 0);
    outputHistogram = null; cachedAnalysis = null;
    drawHistogram();
    if ($('statusText').textContent.startsWith('Applying ')) setStatus(`${IP.FILTERS[state.params.filter].label} applied in ${lastMs} ms`, 'success');
    updateMetrics();
    updateBake();
    updateFilterPreviews();
  }
  const fmt = (n, digits=1) => n===null||n===undefined ? '—' : Number.isFinite(n) ? n.toFixed(digits) : '∞';
  const pct = n => n===null||n===undefined?'—':fmt(n)+'%';
  const previewHistogram = () => outputHistogram || (outputHistogram = IP.histogram(state.out));
  function getAnalysis() {
    return cachedAnalysis || (cachedAnalysis = {stats:IP.analysisStats(previewHistogram()), metrics:IP.qualityMetrics(state.base.data,state.out)});
  }
  function updateMetrics() {
    if (!state.base || $('analysisTab').hidden) return;
    const {stats:a,metrics:m}=getAnalysis(), l=a.luminance, {width:w,height:h}=state.base;
    const values={meanVal:fmt(l.mean),stdVal:fmt(l.std),entropyVal:fmt(l.entropy,2),rangeVal:l.count?`${l.min}–${l.max}`:'—',medianVal:fmt(l.median),otsuVal:a.otsu??'—',shadowVal:pct(a.nearBlack),highlightVal:pct(a.nearWhite),alphaVal:pct(a.transparent),sizeVal:`${w}×${h} · ${(w*h/1e6).toFixed(2)} MP`,mseVal:m.count?fmt(m.mse,2):'—',psnrVal:m.count?(Number.isFinite(m.psnr)?fmt(m.psnr)+' dB':'∞'):'—',changedVal:m.count?pct(m.changed):'—',maeVal:m.count?fmt(m.mae,2):'—',rmseVal:m.count?fmt(m.rmse,2):'—',maxErrorVal:m.count?m.maxError:'—'};
    for(const [id,v] of Object.entries(values)) $(id).textContent=v;
    for(const [key,id] of [['red','redStats'],['green','greenStats'],['blue','blueStats'],['luminance','lumStats']]) {const v=a[key];$(id).textContent=v.count?`Mean ${fmt(v.mean)} · σ ${fmt(v.std)}`:'No visible pixels';}
    const d=IP.diagnosticMaps(state.out,state.base.data,w,h);
    ['redView','greenView','blueView','lumView','diffView'].forEach((id,i)=>{const cv=$(id);cv.width=d.width;cv.height=d.height;cv.getContext('2d').putImageData(new ImageData(d.maps[i],d.width,d.height),0,0);});
    updatePixel();
  }
  function updatePixel(x=Number($('pixelX').value),y=Number($('pixelY').value)) {
    if(!state.out || $('analysisTab').hidden) return;
    const {width:w,height:h,data}=state.base;
    x=clamp(Math.floor(Number.isFinite(x)?x:0),0,w-1);y=clamp(Math.floor(Number.isFinite(y)?y:0),0,h-1);
    $('pixelX').max=w-1;$('pixelY').max=h-1;$('pixelX').value=x;$('pixelY').value=y;
    const i=(y*w+x)*4,o=state.out,[r,g,b,a]=o.subarray(i,i+4);
    const hex='#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('').toUpperCase();
    $('pixelSwatch').style.setProperty('--sample',`rgba(${r},${g},${b},${a/255})`);
    $('pixelHex').textContent=hex;$('pixelRGBA').textContent=`RGBA (${r}, ${g}, ${b}, ${a})`;
    $('pixelLuma').textContent=`Luminance ${fmt(IP.luma(r,g,b))} · Alpha ${pct(a/255*100)}`;
    $('pixelBase').textContent=Array.from(data.subarray(i,i+4)).join(', ');
  }
  function exportReport() {
    if(!state.out) return;flushRender();
    const {stats,metrics}=getAnalysis(), h=previewHistogram();
    const comparison=metrics.count?{...metrics,psnr:Number.isFinite(metrics.psnr)?metrics.psnr:'Infinity'}:{count:0,mse:null,psnr:null,changed:null,mae:null,rmse:null,maxError:null};
    const report={image:state.name,width:state.base.width,height:state.base.height,parameters:{...state.params},statistics:stats,histogram:{red:Array.from(h.r),green:Array.from(h.g),blue:Array.from(h.b),luminance:Array.from(h.bins)},comparison:{reference:'current base',...comparison},notes:'Luminance BT.601; fully transparent pixels excluded from intensity statistics. RGB metrics exclude pixels transparent in both images.'};
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download=`${state.name.replace(/[\\/:*?"<>|]/g,'_')}-analysis.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    setStatus('Analysis report download requested','success');
  }
  function restorePreview() {
    updateSplit();
    if(frame) flushRender();
    else if(state.out) ctx.putImageData(new ImageData(state.out,view.width,view.height),0,0);
  }
  const scheduleRender = () => { if (!frame) frame = requestAnimationFrame(render); };
  function flushRender() { if (frame) { cancelAnimationFrame(frame); render(); } }

  function drawHistogram() {
    if(!state.out) return;
    const cv=$('histCanvas'),g=cv.getContext('2d'),css=getComputedStyle(document.documentElement);
    const base=$('histSource').value==='base',h=base?state.baseHist:previewHistogram(),rgb=$('histMode').value==='rgb',sqrt=$('histScale').value==='sqrt';
    $('histTitle').textContent=rgb?'RGB histogram':'Luminance histogram';
    $('histLegend').hidden=!rgb;
    const layers=rgb?[[h.r,'#ed5263'],[h.g,'#20ad78'],[h.b,'#5283fa']]:[[h.bins,css.getPropertyValue('--accent').trim()]];
    let max=1;for(const [bins] of layers)for(const n of bins)max=Math.max(max,n);
    g.clearRect(0,0,cv.width,cv.height);
    g.strokeStyle=css.getPropertyValue('--line').trim();g.lineWidth=1;
    for(let i=1;i<4;i++){g.beginPath();g.moveTo(0,cv.height*i/4);g.lineTo(cv.width,cv.height*i/4);g.stroke();}
    const step=cv.width/256;
    for(const [bins,color] of layers){g.fillStyle=color;g.globalAlpha=rgb?.47:.7;for(let i=0;i<256;i++){const v=bins[i]/max,bh=(sqrt?Math.sqrt(v):v)*(cv.height-3);g.fillRect(i*step,cv.height-bh,step,bh);}g.globalAlpha=1;g.strokeStyle=color;g.lineWidth=1.6;g.beginPath();for(let i=0;i<256;i++){const v=bins[i]/max,y=cv.height-(sqrt?Math.sqrt(v):v)*(cv.height-3);if(i===0)g.moveTo(step/2,y);else g.lineTo((i+.5)*step,y);}g.stroke();}
    $('histStats').textContent=h.count?`Mean ${fmt(h.mean)} · σ ${fmt(h.std)}`:'No visible pixels';
  }

  // ---------- Zoom ----------
  function applyZoom() {
    if (!state.base) return;
    view.style.width = Math.max(1,Math.round(state.base.width * state.zoom)) + 'px';
    view.style.height = Math.max(1,Math.round(state.base.height * state.zoom)) + 'px';
    $('zoomDisplay').textContent = Math.round(state.zoom * 100) + '%';
    updateSplit();
  }
  function updateSplit() {
    const cv = $('compareCanvas'), line = $('splitLine'), pos = Number($('splitPosition').value);
    const splitActive = !!(state.split && state.base && !state.crop);
    const visible = splitActive && !comparing;
    cv.style.display = line.style.display = visible ? 'block' : 'none';
    $('splitControl').hidden = !splitActive;
    view.style.clipPath = visible ? `inset(0 0 0 ${pos}%)` : 'none';
    if (!visible) return;
    if (cv.width !== state.base.width || cv.height !== state.base.height) { cv.width = state.base.width; cv.height = state.base.height; }
    if (compareBase !== state.base) { cv.getContext('2d').putImageData(state.base,0,0); compareBase = state.base; }
    cv.style.clipPath = `inset(0 ${100-pos}% 0 0)`; line.style.left = pos+'%';
  }
  function fitToScreen() {
    if (!state.base) return;
    const box = $('canvasContainer');
    const s = Math.min((box.clientWidth - 48) / state.base.width, (box.clientHeight - 48) / state.base.height);
    state.zoom = clamp(s, 0.05, 1);
    applyZoom();
  }
  function zoomBy(f) { state.zoom = clamp(state.zoom * f, 0.05, 8); applyZoom(); }

  // ---------- Base image + history ----------
  /** Push the current base/params to the view and the side panels. */
  function syncBase(refit) {
    const { width: w, height: h } = state.base;
    if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
    $('canvasDimensions').textContent = `${w} × ${h} px`;
    $('widthInput').value = w; $('heightInput').value = h;
    refit ? fitToScreen() : applyZoom();
  }

  function setBase(imageData, label, refit = true) {
    cancelCrop();
    state.base = imageData;
    state.baseHist = IP.histogram(imageData.data);
    syncBase(refit);
    render();
    commit(label);
  }

  function commit(label, key) {
    const last = state.history[state.index];
    if (last && last.base === state.base && JSON.stringify(last.params) === JSON.stringify(state.params)) return; // nothing changed
    // Rapid changes to the same control (e.g. arrow keys on a slider) collapse into one entry.
    if (key && last && last !== state.savedEntry && last.key === key && last.base === state.base &&
        state.index === state.history.length - 1 && Date.now() - last.time < 1500) {
      Object.assign(last, { label, params: { ...state.params }, time: Date.now() });
      return renderHistory();
    }
    state.history.length = state.index + 1;
    state.history.push({ label, key, time: Date.now(), base: state.base, baseHist: state.baseHist, params: { ...state.params } });
    trimHistory();
    state.index = state.history.length - 1;
    renderHistory();
  }

  /** Drop the oldest snapshots when there are too many or they use too much memory. */
  function trimHistory() {
    const bytes = () => {
      const seen = new Set(); let n = 0;
      state.history.forEach(e => { if (!seen.has(e.base)) { seen.add(e.base); n += e.base.data.length; } });
      return n;
    };
    while (state.history.length > 1 && (state.history.length > MAX_HISTORY || bytes() > MAX_HISTORY_BYTES)) state.history.shift();
  }

  function restore(i) {
    const e = state.history[i];
    if (!e) return;
    cancelCrop();
    const resized = e.base.width !== state.base.width || e.base.height !== state.base.height;
    state.index = i; state.base = e.base; state.baseHist = e.baseHist; state.params = { ...e.params };
    syncBase(resized); syncControls(); render(); renderHistory();
    setStatus(`Restored: ${e.label}`, 'success');
  }
  const undo = () => { if (state.crop) return cancelCrop(); if (state.index > 0) restore(state.index - 1); };
  const redo = () => { if (state.index < state.history.length - 1) restore(state.index + 1); };

  function renderHistory() {
    const list = $('historyList');
    list.innerHTML = '';
    state.history.forEach((e, i) => {
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'history-item' + (i === state.index ? ' active' : '');
      d.textContent = e.label;
      if (i === state.index) d.setAttribute('aria-current', 'true');
      d.onclick = () => restore(i);
      list.appendChild(d);
    });
    $('undoBtn').disabled = state.index <= 0;
    $('redoBtn').disabled = state.index >= state.history.length - 1;
  }

  // ---------- Loading ----------
  const IMAGE_EXT = /\.(png|jpe?g|jfif|gif|webp|bmp|avif|svg|ico)$/i;

  function decodeWithImg(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight }); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }

  /** createImageBitmap honours EXIF rotation; fall back to <img> if unavailable or it fails. */
  function decode(file) {
    if (!window.createImageBitmap) return decodeWithImg(file);
    return createImageBitmap(file).then(
      bmp => ({ source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() }),
      () => decodeWithImg(file)
    );
  }

  function loadFile(file) {
    if (!file) return;
    // Some browsers report an empty MIME type for valid images, so fall back to the extension.
    const looksLikeImage = file.type.startsWith('image/') || (!file.type && IMAGE_EXT.test(file.name));
    if (!looksLikeImage) return notify(`"${file.name}" is not a supported image file`);
    if (file.size > MAX_BYTES) return notify('Image too large (max 25 MB)');
    if (dirty() && !confirm('Replace the current image and discard unsaved edits?')) return;
    closeSaveModal();
    const token = ++loadToken;
    setStatus('Loading image…');
    decode(file).then(img => {
      if(token !== loadToken) { if(img.close) img.close(); return; }
      try { openImage(img, file.name); } catch(e) { notify('Could not load image: '+e.message); }
    }, () => { if(token === loadToken) notify(`Could not decode "${file.name}". Try PNG, JPEG or WebP.`); });
  }

  /** @param img {source, width, height} where source is any CanvasImageSource */
  function openImage(img, filename) {
    if (!img.width || !img.height) { if(img.close) img.close(); return notify('This image has no pixels'); }
    const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height), Math.sqrt(MAX_PIXELS / (img.width*img.height)));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    try { g.drawImage(img.source, 0, 0, w, h); } finally { if(img.close) img.close(); }

    closeSaveModal();
    cancelCrop();
    state.split = false; comparing = false; compareBase = null; $('compareCanvas').width=1; $('compareCanvas').height=1; $('splitPosition').value=50; $('splitBtn').setAttribute('aria-pressed','false');
    state.name = filename.replace(/\.[^.]+$/, '') || 'image';
    $('imageName').textContent = filename; $('imageName').title = filename;
    $('cursorPosition').textContent='—';$('pixelX').value=0;$('pixelY').value=0;
    state.params = { ...IP.DEFAULT_PARAMS };
    state.history = []; state.index = -1;
    $('emptyState').style.display = 'none';
    $('stage').classList.add('has-image');
    $('exportFileName').value = state.name;
    setEnabled(true);
    syncControls();
    state.imported = g.getImageData(0, 0, w, h);
    setBase(state.imported, `Open ${filename}`);
    state.savedEntry = state.history[0]; state.savedParams = JSON.stringify(state.params);
    const note = scale < 1 ? ` (scaled down from ${img.width}×${img.height} for performance)` : '';
    setStatus(`Loaded ${filename}${note}`, 'success');
  }

  /** Synthetic test image with Gaussian + salt-and-pepper noise, ideal for trying the filters. */
  function sampleCanvas(width=960, height=640) {
    const W = 960, H = 640, c = document.createElement('canvas');
    c.width = width; c.height = height;
    const g = c.getContext('2d');
    g.scale(width/W, height/H);
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#4a5f7f'); sky.addColorStop(0.5, '#8ca0b8'); sky.addColorStop(1, '#b8c5d6');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.fillStyle = '#ffd966'; g.beginPath(); g.arc(720, 140, 60, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#5a6b7c'; g.beginPath();
    [[0, 450], [200, 200], [400, 350], [600, 180], [800, 320], [960, 280], [960, 640], [0, 640]]
      .forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.fill();
    g.fillStyle = '#3d4f5c'; g.beginPath(); g.moveTo(0, 480);
    g.quadraticCurveTo(240, 420, 480, 500); g.quadraticCurveTo(720, 460, 960, 520);
    g.lineTo(960, 640); g.lineTo(0, 640); g.fill();
    const d = g.getImageData(0, 0, width, height), px = d.data;
    let seed = 123456789;
    const rnd = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296); // deterministic
    for (let i = 0; i < px.length; i += 4) {
      const n = (rnd() - 0.5) * 30, r = rnd();
      for (let k = 0; k < 3; k++) px[i + k] += n;
      if (r < 0.01) px[i] = px[i + 1] = px[i + 2] = r < 0.005 ? 0 : 255; // impulse noise
    }
    g.putImageData(d, 0, 0);
    return c;
  }

  function loadSample() {
    if (dirty() && !confirm('Discard unsaved edits?')) return;
    ++loadToken;
    const c=sampleCanvas();
    openImage({source:c,width:c.width,height:c.height}, 'sample-noisy-landscape.png');
  }

  // ---------- Geometric transforms (operate on base only) ----------
  function transform(label, w, h, draw) {
    cancelCrop();
    const src = baseCanvas();
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    draw(g, src);
    setBase(g.getImageData(0, 0, w, h), label);
    setStatus(label, 'success');
  }

  function rotate(dir) {
    const { width: W, height: H } = state.base;
    transform(dir > 0 ? 'Rotate 90° right' : 'Rotate 90° left', H, W, (g, s) => {
      g.translate(H / 2, W / 2); g.rotate(dir * Math.PI / 2); g.drawImage(s, -W / 2, -H / 2);
    });
  }

  function flip(horizontal) {
    const { width: W, height: H } = state.base;
    transform(horizontal ? 'Flip horizontal' : 'Flip vertical', W, H, (g, s) => {
      if (horizontal) { g.translate(W, 0); g.scale(-1, 1); } else { g.translate(0, H); g.scale(1, -1); }
      g.drawImage(s, 0, 0);
    });
  }

  const readDim = id => Math.round(Number($(id).value)); // Number() handles "1e3"; parseInt would read 1

  function applyResize() {
    if (!state.base) return;
    const w = readDim('widthInput'), h = readDim('heightInput');
    if (!(w >= 1 && h >= 1) || w > MAX_DIM || h > MAX_DIM || w*h > MAX_PIXELS) {
      return notify(`Size must be 1–${MAX_DIM} px and at most 8 megapixels`);
    }
    if (w === state.base.width && h === state.base.height) return setStatus('Image is already that size');
    transform(`Resize ${w}×${h}`, w, h, (g, s) => g.drawImage(s, 0, 0, w, h));
  }

  /** Rotate by any angle; the canvas grows to fit and the corners become transparent. */
  function rotateAngle() {
    const deg = Number($('angle').value);
    if (!deg) return setStatus('Choose a non-zero angle first');
    const t = deg * Math.PI / 180, { width: W, height: H } = state.base;
    const c = Math.abs(Math.cos(t)), s = Math.abs(Math.sin(t));
    const nw = Math.ceil(W * c + H * s - 1e-9), nh = Math.ceil(W * s + H * c - 1e-9);
    if (nw > MAX_DIM || nh > MAX_DIM || nw*nh > MAX_PIXELS) return notify(`Rotated image would exceed the size limit`);
    transform(`Rotate ${deg}°`, nw, nh, (g, src) => {
      g.translate(nw / 2, nh / 2); g.rotate(t); g.drawImage(src, -W / 2, -H / 2);
    });
    $('angle').value = 0; $('angleValue').textContent = '0°';
  }

  function applyNoise() {
    const amount = Number($('noiseAmount').value), kind = $('noiseType').value;
    if (!amount) return setStatus('Set a noise amount above 0');
    cancelCrop();
    const { width: w, height: h, data } = state.base;
    const seed = (Math.random() * 2147483647) >>> 0;
    const name = kind === 'gaussian' ? 'Gaussian' : 'Salt & pepper';
    setBase(new ImageData(IP.addNoise(data, kind, amount, seed), w, h), `Noise: ${name} ${amount}%`, false);
    setStatus(`Added ${name.toLowerCase()} noise. Try the Median or Gaussian filter to remove it.`, 'success');
  }

  // ---------- Crop ----------
  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  function startCrop() {
    if (!state.base) return;
    if (state.crop) return cancelCrop();
    const { width: W, height: H } = state.base;
    state.crop = { x: W * 0.1, y: H * 0.1, w: W * 0.8, h: H * 0.8, ratio: null };
    $('cropSection').style.display = 'block';
    $('tabImage').click();
    $('cropNotice').hidden=false; $('cropBtn').setAttribute('aria-pressed','true');
    updateSplit(); fitToScreen();

    const overlay = document.createElement('div');
    overlay.className = 'crop-overlay';
    const box = document.createElement('div');
    box.className = 'crop-box';
    HANDLES.forEach(p => {
      const h = document.createElement('div');
      h.className = `crop-handle ${p}`; h.dataset.handle = p;
      box.appendChild(h);
    });
    const grid = document.createElement('div');
    grid.className = 'crop-grid';

    box.appendChild(grid);
    overlay.appendChild(box);
    $('overlayLayer').replaceChildren(overlay);

    let drag = null;
    box.addEventListener('pointerdown', e => {
      if(e.button !== 0 || !e.isPrimary) return;
      drag = { handle: e.target.dataset.handle || 'move', x: e.clientX, y: e.clientY, rect: { ...state.crop } };
      box.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    box.addEventListener('pointermove', e => {
      if (!drag || !state.crop) return;
      const rect=view.getBoundingClientRect(), {width:W,height:H}=state.base;
      const next = CropGeometry.dragCrop(drag.rect, drag.handle, (e.clientX-drag.x)*W/rect.width, (e.clientY-drag.y)*H/rect.height,W,H);
      Object.assign(state.crop, next);
      updateCropBox();
    });
    for(const event of ['pointerup','pointercancel']) box.addEventListener(event, () => { drag = null; });
    box.addEventListener('lostpointercapture', () => { drag = null; });
    updateCropBox();
    setStatus('Drag handles · Enter to apply · Double-click image or Esc to cancel');
  }

  function setCropRatio(r) {
    state.crop=CropGeometry.setRatio(state.crop,r,state.base.width,state.base.height);
    updateCropBox();
  }

  function updateCropBox() {
    const box = document.querySelector('.crop-box');
    if (!box || !state.crop) return;
    const { x, y, w, h } = state.crop, { width: W, height: H } = state.base;
    const rect=CropGeometry.pixelRect(state.crop,W,H);
    $('cropSize').textContent=`${rect.w} × ${rect.h} px`;
    // Percentages keep the box aligned at any zoom level.
    Object.assign(box.style, { left: x / W * 100 + '%', top: y / H * 100 + '%', width: w / W * 100 + '%', height: h / H * 100 + '%' });
  }

  function applyCrop() {
    if (!state.crop) return;
    const {x,y,w,h}=CropGeometry.pixelRect(state.crop,state.base.width,state.base.height);
    if(w===state.base.width && h===state.base.height) { cancelCrop(); return setStatus('Crop already covers the entire image'); }
    const data = baseCanvas().getContext('2d').getImageData(x, y, w, h);
    cancelCrop();
    setBase(data, `Crop ${w}×${h}`);
    setStatus(`Cropped to ${w}×${h}px`, 'success');
  }

  function cancelCrop() {
    if (!state.crop) return;
    state.crop = null;
    $('overlayLayer').replaceChildren();
    $('cropSection').style.display = 'none';
    $('cropNotice').hidden=true; $('cropBtn').setAttribute('aria-pressed','false');
    updateSplit();
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.toggle('active', b.dataset.ratio === 'free'));
    setStatus('Crop cancelled');
  }

  // ---------- Adjustments & filters ----------
  function showValue(id) {
    const v = state.params[id];
    $(id + 'Value').textContent = id === 'gamma' ? v.toFixed(1) : (v > 0 ? '+' + v : String(v));
  }

  function syncControls() {
    Object.keys(ADJ).forEach(id => { $(id).value = state.params[id]; showValue(id); });
    document.querySelectorAll('.filter-item').forEach(b => { const active=b.dataset.filter===state.params.filter; b.classList.toggle('active',active); b.setAttribute('aria-pressed',String(active)); });
    updateBake();
  }

  function updateBake() {
    const p=state.params;
    const changed=Object.keys(ADJ).some(k=>p[k]!==IP.DEFAULT_PARAMS[k]) || p.filter!=='none';
    $('bakeBtn').disabled=$('clearPreviewBtn').disabled=!state.base || !changed;
  }
  /** Small, genuine algorithm previews; never touch full-size pixels or history. */
  function updateFilterPreviews() {
    if ($('filtersTab').hidden) return;
    const base=state.base;
    const params=Object.fromEntries(Object.keys(ADJ).map(key=>[key,state.params[key]]));
    const key=JSON.stringify(params);
    if (thumbnailBase===base && thumbnailParams===key) return;
    const limit=112;
    let w,h,data;
    if (base) {
      const scale=Math.min(1,limit/Math.max(base.width,base.height));
      w=Math.max(1,Math.round(base.width*scale)); h=Math.max(1,Math.round(base.height*scale));
      data=new Uint8ClampedArray(w*h*4);
      for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
        const sx=Math.min(base.width-1,Math.floor((x+.5)*base.width/w));
        const sy=Math.min(base.height-1,Math.floor((y+.5)*base.height/h));
        const i=(sy*base.width+sx)*4, o=(y*w+x)*4;
        for(let c=0;c<4;c++) data[o+c]=base.data[i+c];
      }
    } else {
      const c=sampleCanvas(112,75); w=c.width; h=c.height;
      data=c.getContext('2d').getImageData(0,0,w,h).data;
    }
    const adjusted=IP.process(data,w,h,params);
    for(const card of document.querySelectorAll('.filter-item')) {
      const cv=card.querySelector('canvas'); cv.width=w; cv.height=h;
      const result=IP.process(adjusted,w,h,{filter:card.dataset.filter});
      cv.getContext('2d').putImageData(new ImageData(result,w,h),0,0);
    }
    thumbnailBase=base; thumbnailParams=key;
  }
  function setFilter(name) {
    if (state.params.filter === name) return;
    state.params.filter = name;
    syncControls();
    setStatus(`Applying ${IP.FILTERS[name].label}…`);
    commit(`Filter: ${IP.FILTERS[name].label}`);
    scheduleRender();
  }

  function resetAdjustments() {
    state.params = { ...IP.DEFAULT_PARAMS };
    syncControls(); render(); commit('Reset adjustments');
    setStatus('Pending preview reset. Applied edits are unchanged.','success');
  }

  // ---------- Export ----------
  function exportCanvas(format) {
    flushRender();
    const raw=document.createElement('canvas'); raw.width=view.width; raw.height=view.height;
    raw.getContext('2d').putImageData(new ImageData(state.out,raw.width,raw.height),0,0);
    if(format!=='jpeg') return raw;
    const c=document.createElement('canvas'); c.width=raw.width;c.height=raw.height;
    const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(raw,0,0);
    return c;
  }

  const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
  const EXT = { png: 'png', jpeg: 'jpg', webp: 'webp' };
  const formatBytes = n => (n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB');

  function toBlob(cb) {
    const f = $('exportFormat').value;
    exportCanvas(f).toBlob(cb, MIME[f], f === 'png' ? undefined : $('exportQuality').value / 100);
  }

  let sizeTimer = 0, sizeToken = 0, exportToken = 0;
  function updateExportSize() {
    $('qualityGroup').style.display = $('exportFormat').value === 'png' ? 'none' : 'block';
    $('qualityVal').textContent = $('exportQuality').value;
    clearTimeout(sizeTimer);
    $('exportSize').textContent = 'Estimating size…';
    const mine = ++sizeToken; // ignore results that arrive after a newer request
    sizeTimer = setTimeout(() => toBlob(b => {
      if (mine === sizeToken) $('exportSize').textContent = b && b.type===MIME[$('exportFormat').value] ? `Estimated file size: ${formatBytes(b.size)}` : 'This export format is unavailable.';
    }), 250);
  }

  function openSaveModal() { if (!state.base || $('saveModal').open) return; cancelCrop(); $('confirmSaveBtn').disabled=false; $('saveModal').showModal(); updateExportSize(); }
  function closeSaveModal() { if($('saveModal').open) $('saveModal').close(); clearTimeout(sizeTimer); ++sizeToken; ++exportToken; }

  function confirmSave() {
    if(!$('saveModal').open || $('confirmSaveBtn').disabled) return;
    $('confirmSaveBtn').disabled=true; const token=++exportToken;
    const f = $('exportFormat').value;
    const name = ($('exportFileName').value.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim()) || 'edited-image';
    const entry = state.history[state.index], params = JSON.stringify(state.params);
    toBlob(blob => {
      if(token!==exportToken || !$('saveModal').open) return;
      if (!blob || blob.type !== MIME[f]) { $('confirmSaveBtn').disabled=false; $('exportSize').textContent='This export format is unavailable. Choose another format.'; return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `${name}.${EXT[f]}`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      state.savedEntry = entry; state.savedParams = params;
      closeSaveModal();
      setStatus(`Download requested: ${name}.${EXT[f]} (${formatBytes(blob.size)})`, 'success');
    });
  }

  // ---------- Event wiring ----------
  function init() {
    // File input + drag & drop
    $('openFileBtn').onclick = $('openBtn').onclick = () => $('fileInput').click();
    $('fileInput').onchange = e => { loadFile(e.target.files[0]); e.target.value = ''; };
    const drop = $('canvasContainer');
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('dragover'); };
    drop.ondragleave = () => drop.classList.remove('dragover');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('dragover'); loadFile(e.dataTransfer.files[0]); };

    $('sampleBtn').onclick = loadSample;
    $('helpBtn').onclick = () => $('helpDialog').showModal();
    $('closeHelpBtn').onclick = () => $('helpDialog').close();
    $('splitBtn').onclick = () => { cancelCrop(); state.split = !state.split; $('splitBtn').setAttribute('aria-pressed', String(state.split)); updateSplit(); };
    $('splitPosition').oninput = updateSplit;
    $('resetImageBtn').onclick = () => { state.params = {...IP.DEFAULT_PARAMS}; syncControls(); setBase(state.imported, 'Restore imported image'); setStatus('Restored imported image','success'); };
    $('bakeBtn').onclick = () => {
      if(!state.base || $('bakeBtn').disabled) return;
      flushRender();
      const label=state.params.filter==='none'?'Adjustments':IP.FILTERS[state.params.filter].label;
      const pixels=new ImageData(new Uint8ClampedArray(state.out),state.base.width,state.base.height);
      state.params={...IP.DEFAULT_PARAMS}; syncControls();
      setBase(pixels, 'Apply preview: '+label, false);
      setStatus('Preview applied to base. Select another filter to stack edits.','success');
    };
    // A missed drop would make the browser navigate away from the page; block that.
    ['dragover', 'drop'].forEach(t => window.addEventListener(t, e => e.preventDefault()));

    // Hold to compare with the original (unprocessed) pixels
    const cmp = $('compareBtn');
    cmp.addEventListener('pointerdown', () => {
      if (!state.base) return;
      comparing = true; updateSplit(); ctx.putImageData(state.base, 0, 0); setStatus('Showing current base (release to return)');
    });
    cmp.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if(state.base) { comparing=true; updateSplit(); ctx.putImageData(state.base,0,0); } } });
    cmp.addEventListener('keyup', e => { if (comparing) { comparing=false; restorePreview(); } });
    cmp.addEventListener('blur', () => { if(comparing) { comparing=false; restorePreview(); } });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => cmp.addEventListener(t, () => {
      if (comparing) { comparing = false; restorePreview(); setStatus('Ready'); }
    }));

    // Toolbar
    $('saveBtn').onclick = openSaveModal;
    $('undoBtn').onclick = undo; $('redoBtn').onclick = redo;
    $('cropBtn').onclick = startCrop;
    $('rotateLeftBtn').onclick = () => rotate(-1); $('rotateBtn').onclick = () => rotate(1);
    $('flipHBtn').onclick = () => flip(true); $('flipVBtn').onclick = () => flip(false);
    $('zoomInBtn').onclick = () => zoomBy(1.25); $('zoomOutBtn').onclick = () => zoomBy(0.8);
    $('fitToScreenBtn').onclick = fitToScreen;
    $('canvasContainer').addEventListener('wheel', e => {
      if (e.ctrlKey && state.base) { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.1 : 0.9); }
    }, { passive: false });
    window.addEventListener('resize', () => { if (state.base && !state.crop) fitToScreen(); });

    // Crop panel
    $('applyCropBtn').onclick = applyCrop; $('cancelCropBtn').onclick = $('quickCancelCrop').onclick = cancelCrop;
    $('canvasContainer').addEventListener('dblclick',e=>{if(state.crop){e.preventDefault();cancelCrop();}});
    document.querySelectorAll('.preset-btn').forEach(btn => {
      btn.onclick = () => {
        if (!state.crop) return;
        document.querySelectorAll('.preset-btn').forEach(b => b.classList.toggle('active', b === btn));
        const [a, b] = btn.dataset.ratio.split(':').map(Number);
        setCropRatio(btn.dataset.ratio === 'free' ? null : a / b);
      };
    });

    // Resize panel
    $('applyResizeBtn').onclick = applyResize;
    const keepRatio = (from, to, inverse) => {
      const v = Number($(from).value);
      if (!$('lockAspect').checked || !state.base || !(v > 0)) return; // empty/invalid input: leave the other field alone
      const ratio = state.base.width / state.base.height;
      $(to).value = Math.max(1, Math.round(inverse ? v * ratio : v / ratio));
    };
    $('widthInput').oninput = () => keepRatio('widthInput', 'heightInput', false);
    $('heightInput').oninput = () => keepRatio('heightInput', 'widthInput', true);
    ['widthInput', 'heightInput'].forEach(id => $(id).addEventListener('keydown', e => { if (e.key === 'Enter') applyResize(); }));

    // Custom - / + steppers: hold to repeat, Shift for steps of 10
    document.querySelectorAll('.step-btn').forEach(btn => {
      let delay = 0, repeat = 0;
      const step = shift => {
        const el = $(btn.dataset.target);
        el.value = clamp((Math.round(Number(el.value)) || 0) + Number(btn.dataset.step) * (shift ? 10 : 1), 1, MAX_DIM);
        el.dispatchEvent(new Event('input'));
      };
      const stop = () => { clearTimeout(delay); clearInterval(repeat); };
      btn.addEventListener('pointerdown', e => {
        if (btn.disabled) return;
        step(e.shiftKey);
        delay = setTimeout(() => { repeat = setInterval(() => step(e.shiftKey), 60); }, 400);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => btn.addEventListener(t, stop));
      btn.addEventListener('click', e => { if (e.detail === 0) step(e.shiftKey); }); // keyboard activation
    });

    // Rotate by angle / noise
    $('angle').oninput = () => { $('angleValue').textContent = $('angle').value + '°'; };
    $('applyAngleBtn').onclick = rotateAngle;
    $('noiseAmount').oninput = () => { $('noiseAmountValue').textContent = $('noiseAmount').value + '%'; };
    $('applyNoiseBtn').onclick = applyNoise;
    for(const id of ['histMode','histSource','histScale']) $(id).onchange=()=>{flushRender();drawHistogram();};
    $('reportBtn').onclick=exportReport;
    for(const id of ['pixelX','pixelY']) $(id).onchange=()=>{flushRender();updatePixel();};
    $('zoomDisplay').onclick = () => { if (state.base) { state.zoom = 1; applyZoom(); } };

    // Paste an image from the clipboard; warn before closing with unsaved edits
    document.addEventListener('paste', e => {
      const f = [...((e.clipboardData && e.clipboardData.files) || [])].find(x => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); loadFile(f); }
    });
    window.addEventListener('beforeunload', e => {
      if (state.base && dirty()) { e.preventDefault(); e.returnValue = ''; }
    });

    // Adjustments: live preview on input, one history entry on release
    Object.keys(ADJ).forEach(id => {
      const el = $(id);
      el.addEventListener('input', () => { state.params[id] = parseFloat(el.value); showValue(id); updateBake(); scheduleRender(); });
      el.addEventListener('change', () => commit(`${ADJ[id]}: ${el.value}`, id));
    });
    $('resetAdjustmentsBtn').onclick = $('clearPreviewBtn').onclick = resetAdjustments;

    // Filter buttons are generated from the algorithm registry (single source of truth)
    const grid = $('filterGrid');
    const groups = [
      ['Color & tone',['none','grayscale','sepia','invert','posterize','equalize','stretch']],
      ['Smoothing & detail',['blur','gaussian','median','sharpen','unsharp']],
      ['Edge detection',['sobel','prewitt','laplacian','emboss']],
      ['Segmentation & morphology',['otsu','adaptive','erode','dilate']]
    ];
    for(const [label,keys] of groups) {
      const section=document.createElement('section'); section.className='filter-category';
      const heading=document.createElement('h3');heading.textContent=label;section.append(heading);
      const buttons=document.createElement('div');buttons.className='filter-grid';
      for(const key of keys) {
        const f=IP.FILTERS[key], b=document.createElement('button');
        b.className='filter-item';b.dataset.filter=key;b.disabled=true;b.dataset.needsImage='';b.title=f.desc;
        const preview=document.createElement('span');preview.className='filter-preview';
        const cv=document.createElement('canvas');cv.setAttribute('aria-hidden','true');preview.append(cv);
        const mark=document.createElement('span');mark.className='filter-check';mark.setAttribute('aria-hidden','true');
        mark.innerHTML='<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 8 3 3 7-7"/></svg>';preview.append(mark);
        const name=document.createElement('span');name.className='filter-name';name.textContent=f.label;
        b.append(preview,name);
        b.onclick=()=>setFilter(key);buttons.append(b);
      }
      section.append(buttons);grid.append(section);
    }

    // Tab navigation: only the current panel occupies layout space.
    const tabs=[...document.querySelectorAll('.panel-tab')];
    function selectTab(tab) {
      if(tab.dataset.tab!=='image' && state.crop) cancelCrop();
      for(const t of tabs) {const active=t===tab;t.classList.toggle('active',active);t.setAttribute('aria-selected',String(active));t.tabIndex=active?0:-1;$(t.dataset.tab+'Tab').hidden=!active;$(t.dataset.tab+'Tab').classList.toggle('active',active);}
      if(tab.dataset.tab==='filters') updateFilterPreviews();
      if(tab.dataset.tab==='analysis' && state.out) {if(frame) flushRender();else updateMetrics();}
    }
    tabs.forEach((tab,i)=>{tab.onclick=()=>selectTab(tab);tab.onkeydown=e=>{let j;if(e.key==='ArrowRight')j=(i+1)%tabs.length;else if(e.key==='ArrowLeft')j=(i+tabs.length-1)%tabs.length;else if(e.key==='Home')j=0;else if(e.key==='End')j=tabs.length-1;else return;e.preventDefault();selectTab(tabs[j]);tabs[j].focus();};});
    selectTab($('tabFilters'));

    // Export modal
    $('closeModalBtn').onclick = $('cancelSaveBtn').onclick = closeSaveModal;
    $('confirmSaveBtn').onclick = confirmSave;
    $('exportFormat').onchange = $('exportQuality').oninput = updateExportSize;
    $('saveModal').addEventListener('cancel',e=>{e.preventDefault();closeSaveModal();});

    // Pixel inspector
    $('stage').addEventListener('mousemove', e => {
      if (!state.out) return;
      const r = view.getBoundingClientRect();
      const x = Math.floor((e.clientX - r.left) * view.width / r.width), y = Math.floor((e.clientY - r.top) * view.height / r.height);
      if (x < 0 || y < 0 || x >= view.width || y >= view.height) return;
      const i = (y * view.width + x) * 4, o = comparing || (state.split && !state.crop && x/view.width < Number($('splitPosition').value)/100) ? state.base.data : state.out;
      $('cursorPosition').textContent = `x ${x}  y ${y}  RGB(${o[i]}, ${o[i + 1]}, ${o[i + 2]})`;
      if($('pixelFollow').checked&&!$('analysisTab').hidden) updatePixel(x,y);
    });
    $('stage').addEventListener('mouseleave', () => { $('cursorPosition').textContent = '—'; });

    // Theme
    const root = document.documentElement;
    try { const t=localStorage.getItem('imagepro-theme'); if(t==='dark'||t==='light') root.dataset.theme=t; } catch(e) {}
    $('themeToggle').onclick = () => {
      const cur = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      root.dataset.theme = cur === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('imagepro-theme',root.dataset.theme); } catch(e) {}
      if (state.out) drawHistogram();
    };

    // Keyboard shortcuts (ignored while typing in a field)
    document.addEventListener('keydown', e => {
      const typing = e.target.matches('input:not([type=range]), select, textarea');
      const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
      if ($('helpDialog').open) return;
      if (e.key === 'Escape') { if($('saveModal').open) closeSaveModal(); else cancelCrop(); return; }
      if (typing || $('saveModal').open) return;
      if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (mod && key === 'y') { e.preventDefault(); redo(); }
      else if (mod && key === 'o') { e.preventDefault(); $('fileInput').click(); }
      else if (mod && key === 's') { e.preventDefault(); openSaveModal(); }
      else if (!mod && !e.altKey && key === 'c' && !e.repeat) startCrop();
      else if (e.key === 'Enter' && state.crop && (!e.target.matches('button') || e.target.id==='cropBtn')) { e.preventDefault(); applyCrop(); }
    });

    syncControls();
    setEnabled(false);
    updateFilterPreviews();
    renderHistory();
    setStatus('Ready: open or drop an image to start');
  }

  init();
})();
