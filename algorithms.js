/**
 * ImagePro - image processing algorithms.
 * Pure functions on RGBA Uint8ClampedArray buffers. No DOM access, so the
 * module can be unit-tested in Node (see bottom of file for the export).
 */
(function (root) {
  'use strict';

  const clamp = (v, lo = 0, hi = 255) => (v < lo ? lo : v > hi ? hi : v);
  const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b; // ITU-R BT.601

  const DEFAULT_PARAMS = Object.freeze({
    brightness: 0, contrast: 0, saturation: 0, exposure: 0, gamma: 1, filter: 'none', amount: 100
  });

  // ---------- Point operations ----------
  /**
   * Brightness, exposure, contrast and gamma are per-channel point operations,
   * so they are folded into one 256-entry lookup table. Saturation then
   * interpolates each pixel between its luminance and its colour.
   */
  function adjust(src, p) {
    const out = new Uint8ClampedArray(src.length);
    const c = p.contrast * 2;
    const contrastFactor = (259 * (c + 255)) / (255 * (259 - c));
    const gain = Math.pow(2, p.exposure / 50); // +-100 => +-2 stops
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      let v = i * gain + p.brightness * 1.5;
      v = contrastFactor * (v - 128) + 128;
      lut[i] = 255 * Math.pow(clamp(v) / 255, 1 / p.gamma);
    }
    const sat = 1 + p.saturation / 100;
    for (let i = 0; i < src.length; i += 4) {
      let r = lut[src[i]], g = lut[src[i + 1]], b = lut[src[i + 2]];
      if (sat !== 1) {
        const y = luma(r, g, b);
        r = y + (r - y) * sat; g = y + (g - y) * sat; b = y + (b - y) * sat;
      }
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = src[i + 3];
    }
    return out;
  }

  const mapRGB = fn => src => {
    const out = new Uint8ClampedArray(src);
    for (let i = 0; i < out.length; i += 4) fn(out, i, src[i], src[i + 1], src[i + 2]);
    return out;
  };

  const grayscale = mapRGB((o, i, r, g, b) => { o[i] = o[i + 1] = o[i + 2] = luma(r, g, b); });
  const invert = mapRGB((o, i, r, g, b) => { o[i] = 255 - r; o[i + 1] = 255 - g; o[i + 2] = 255 - b; });
  const sepia = mapRGB((o, i, r, g, b) => {
    o[i] = r * 0.393 + g * 0.769 + b * 0.189;
    o[i + 1] = r * 0.349 + g * 0.686 + b * 0.168;
    o[i + 2] = r * 0.272 + g * 0.534 + b * 0.131;
  });
  const posterize = mapRGB((o, i, r, g, b) => {
    const q = v => Math.round(Math.floor(v * 6 / 256) * 255 / 5); // 6 levels
    o[i] = q(r); o[i + 1] = q(g); o[i + 2] = q(b);
  });

  // ---------- Spatial filtering ----------
  /** 2-D convolution; border pixels use edge replication (no unfiltered frame). */
  function convolve(src, w, h, kernel, div = 1, offset = 0) {
    const out = new Uint8ClampedArray(src.length);
    const half = (Math.sqrt(kernel.length) | 0) >> 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, k = 0;
        for (let ky = -half; ky <= half; ky++) {
          const row = clamp(y + ky, 0, h - 1) * w;
          for (let kx = -half; kx <= half; kx++) {
            const i = (row + clamp(x + kx, 0, w - 1)) * 4;
            const kv = kernel[k++];
            r += src[i] * kv; g += src[i + 1] * kv; b += src[i + 2] * kv;
          }
        }
        const o = (y * w + x) * 4;
        out[o] = r / div + offset; out[o + 1] = g / div + offset;
        out[o + 2] = b / div + offset; out[o + 3] = src[o + 3];
      }
    }
    return out;
  }

  const GAUSS5 = [1, 4, 7, 4, 1, 4, 16, 26, 16, 4, 7, 26, 41, 26, 7, 4, 16, 26, 16, 4, 1, 4, 7, 4, 1];
  const boxBlur = (s, w, h) => convolve(s, w, h, [1, 1, 1, 1, 1, 1, 1, 1, 1], 9);
  const gaussian = (s, w, h) => convolve(s, w, h, GAUSS5, 273);
  const sharpen = (s, w, h) => convolve(s, w, h, [0, -1, 0, -1, 5, -1, 0, -1, 0]);
  const laplacian = (s, w, h) => convolve(s, w, h, [0, 1, 0, 1, -4, 1, 0, 1, 0], 1, 128);
  const emboss = (s, w, h) => convolve(s, w, h, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 1, 128);

  /** Unsharp mask: original + amount * (original - blurred). */
  function unsharp(src, w, h, amount = 1.5) {
    const blur = gaussian(src, w, h);
    const out = new Uint8ClampedArray(src);
    for (let i = 0; i < out.length; i += 4) {
      for (let c = 0; c < 3; c++) out[i + c] = src[i + c] + amount * (src[i + c] - blur[i + c]);
    }
    return out;
  }

  /** 3x3 median per channel (removes salt-and-pepper noise, keeps edges). */
  function median(src, w, h) {
    const out = new Uint8ClampedArray(src);
    const win = new Uint8Array(9);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 3; c++) {
          let n = 0;
          for (let ky = -1; ky <= 1; ky++) {
            const row = clamp(y + ky, 0, h - 1) * w;
            for (let kx = -1; kx <= 1; kx++) {
              const v = src[(row + clamp(x + kx, 0, w - 1)) * 4 + c];
              let j = n++;
              while (j > 0 && win[j - 1] > v) { win[j] = win[j - 1]; j--; } // insertion sort
              win[j] = v;
            }
          }
          out[(y * w + x) * 4 + c] = win[4];
        }
      }
    }
    return out;
  }

  /** Gradient-magnitude edge detector on luminance (Sobel / Prewitt). */
  function gradient(src, w, h, kx, ky) {
    const gray = new Float32Array(w * h);
    for (let i = 0; i < gray.length; i++) gray[i] = luma(src[i * 4], src[i * 4 + 1], src[i * 4 + 2]);
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let gx = 0, gy = 0, k = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const row = clamp(y + dy, 0, h - 1) * w;
          for (let dx = -1; dx <= 1; dx++, k++) {
            const v = gray[row + clamp(x + dx, 0, w - 1)];
            gx += v * kx[k]; gy += v * ky[k];
          }
        }
        const o = (y * w + x) * 4;
        out[o] = out[o + 1] = out[o + 2] = Math.hypot(gx, gy);
        out[o + 3] = src[o + 3];
      }
    }
    return out;
  }
  const sobel = (s, w, h) => gradient(s, w, h, [-1, 0, 1, -2, 0, 2, -1, 0, 1], [-1, -2, -1, 0, 0, 0, 1, 2, 1]);
  const prewitt = (s, w, h) => gradient(s, w, h, [-1, 0, 1, -1, 0, 1, -1, 0, 1], [-1, -1, -1, 0, 0, 0, 1, 1, 1]);

  /**
   * Histogram equalisation on luminance only. Each pixel is shifted by the
   * change in its luminance, so colour is preserved (no grayscale conversion).
   */
  function equalize(src) {
    const hist = new Uint32Array(256);
    let n = 0;
    for (let i = 0; i < src.length; i += 4) { if (!src[i+3]) continue; hist[Math.round(luma(src[i], src[i + 1], src[i + 2]))]++; n++; }
    if (!n || hist.some(v => v === n)) return new Uint8ClampedArray(src);
    const map = new Float32Array(256);
    let cdf = 0, cdfMin = 0;
    for (let v = 0; v < 256; v++) {
      cdf += hist[v];
      if (!cdfMin && cdf) cdfMin = cdf;
      map[v] = n === cdfMin ? v : (255 * (cdf - cdfMin)) / (n - cdfMin);
    }
    const out = new Uint8ClampedArray(src);
    for (let i = 0; i < out.length; i += 4) {
      if (!src[i+3]) continue;
      const y = luma(src[i], src[i + 1], src[i + 2]);
      const d = map[Math.round(y)] - y;
      out[i] = src[i] + d; out[i + 1] = src[i + 1] + d; out[i + 2] = src[i + 2] + d;
    }
    return out;
  }

  // ---------- Analysis ----------
  /** Luminance + per-channel histograms. Fully transparent pixels are ignored. */
  function histogram(data) {
    const bins = new Uint32Array(256), r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256);
    let sum = 0, sumSq = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const y = Math.round(luma(data[i], data[i + 1], data[i + 2]));
      bins[y]++; r[data[i]]++; g[data[i + 1]]++; b[data[i + 2]]++;
      sum += y; sumSq += y * y; n++;
    }
    const mean = n ? sum / n : 0;
    return { bins, r, g, b, count: n, total: data.length / 4, mean, std: Math.sqrt(Math.max(0, (n ? sumSq / n : 0) - mean * mean)) };
  }

  /** Otsu's method: the threshold that maximises between-class variance. */
  function otsuThreshold(bins) {
    let total = 0, sumAll = 0;
    for (let i = 0; i < 256; i++) { total += bins[i]; sumAll += i * bins[i]; }
    let wB = 0, sumB = 0, best = -1, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += bins[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * bins[t];
      const d = sumB / wB - (sumAll - sumB) / wF;
      const between = wB * wF * d * d;
      if (between > best) { best = between; thr = t; }
    }
    return thr;
  }

  /** Black/white image using an automatically chosen (Otsu) threshold. */
  function threshold(src) {
    const thr = otsuThreshold(histogram(src).bins);
    const out = new Uint8ClampedArray(src);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = out[i + 1] = out[i + 2] = luma(src[i], src[i + 1], src[i + 2]) > thr ? 255 : 0;
    }
    return out;
  }

  /**
   * Adds noise for testing denoising filters. Deterministic for a given seed.
   * kind: 'gaussian' (amount = 0-100 => sigma 0-60) or 'saltpepper' (amount => up to 10% of pixels).
   */
  function addNoise(src, kind, amount, seed = 1) {
    const out = new Uint8ClampedArray(src);
    let s = seed >>> 0;
    const rnd = () => ((s = (Math.imul(1664525, s) + 1013904223) >>> 0) / 4294967296);
    const sigma = amount * 0.6, p = (amount / 100) * 0.1;
    for (let i = 0; i < out.length; i += 4) {
      if (kind === 'saltpepper') {
        const r = rnd();
        if (r < p) out[i] = out[i + 1] = out[i + 2] = r < p / 2 ? 0 : 255;
      } else {
        const n = sigma * Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd()); // Box-Muller
        out[i] = src[i] + n; out[i + 1] = src[i + 1] + n; out[i + 2] = src[i + 2] + n;
      }
    }
    return out;
  }

  // Local threshold using an integral image (constant work per pixel).
  function adaptive(src, w, h) {
    const stride = w + 1, sums = new Float64Array(stride * (h + 1));
    for (let y = 1; y <= h; y++) {
      let row = 0;
      for (let x = 1; x <= w; x++) {
        const i = ((y-1)*w+x-1)*4;
        row += luma(src[i], src[i+1], src[i+2]);
        sums[y*stride+x] = sums[(y-1)*stride+x]+row;
      }
    }
    const out = new Uint8ClampedArray(src);
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      const x0=Math.max(0,x-7), x1=Math.min(w,x+8), y0=Math.max(0,y-7), y1=Math.min(h,y+8);
      const mean=(sums[y1*stride+x1]-sums[y0*stride+x1]-sums[y1*stride+x0]+sums[y0*stride+x0])/((x1-x0)*(y1-y0));
      const i=(y*w+x)*4;
      out[i]=out[i+1]=out[i+2]=luma(src[i],src[i+1],src[i+2]) > mean-8 ? 255 : 0;
    }
    return out;
  }
  // Grayscale morphology with a 3x3 square structuring element.
  function morphology(src,w,h,dilate) {
    const out=new Uint8ClampedArray(src), gray=new Uint8ClampedArray(w*h);
    for(let i=0;i<gray.length;i++) gray[i]=luma(src[i*4],src[i*4+1],src[i*4+2]);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      let v=dilate?0:255;
      for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) {
        const q=gray[clamp(y+dy,0,h-1)*w+clamp(x+dx,0,w-1)];
        v=dilate?Math.max(v,q):Math.min(v,q);
      }
      const i=(y*w+x)*4; out[i]=out[i+1]=out[i+2]=v;
    }
    return out;
  }
  function stretch(src) {
    const {bins}=histogram(src); let lo=0, hi=255;
    while(lo<255&&!bins[lo]) lo++; while(hi>0&&!bins[hi]) hi--;
    if(hi<=lo) return new Uint8ClampedArray(src);
    return mapRGB((o,i,r,g,b)=>{ const d=(luma(r,g,b)-lo)*255/(hi-lo)-luma(r,g,b); o[i]=r+d;o[i+1]=g+d;o[i+2]=b+d; })(src);
  }
  function qualityMetrics(before, after) {
    if(before.length!==after.length) throw new Error('Images must have equal dimensions');
    let sum=0,absolute=0,maxError=0,n=0,changed=0;
    for(let i=0;i<before.length;i+=4) {
      if(!before[i+3]&&!after[i+3]) continue;
      let diff=false;
      for(let c=0;c<3;c++) { const d=before[i+c]-after[i+c]; sum+=d*d; absolute+=Math.abs(d); maxError=Math.max(maxError,Math.abs(d)); if(d) diff=true; }
      n++; if(diff) changed++;
    }
    const mse=n?sum/(n*3):0;
    return {mse, psnr:mse?10*Math.log10(255*255/mse):Infinity, changed:n?100*changed/n:0, mae:n?absolute/(n*3):0, rmse:Math.sqrt(mse), maxError, count:n};
  }

  /** Exact statistics derived from 256 histogram bins, excluding fully transparent pixels. */
  function binStats(bins) {
    let count=0,sum=0,sq=0,min=null,max=null;
    for(let i=0;i<256;i++) if(bins[i]) { count+=bins[i];sum+=i*bins[i];sq+=i*i*bins[i];if(min===null) min=i;max=i; }
    if(!count) return {count:0,mean:null,std:null,min:null,max:null,median:null,entropy:null};
    let entropy=0,cumulative=0,lo=null,hi=null;
    const a=Math.floor((count-1)/2),b=Math.floor(count/2);
    for(let i=0;i<256;i++) if(bins[i]) { const p=bins[i]/count;entropy-=p*Math.log2(p);cumulative+=bins[i];if(lo===null&&cumulative>a)lo=i;if(hi===null&&cumulative>b)hi=i; }
    const mean=sum/count;
    return {count,mean,std:Math.sqrt(Math.max(0,sq/count-mean*mean)),min,max,median:(lo+hi)/2,entropy};
  }
  function analysisStats(h) {
    const luminance=binStats(h.bins), count=luminance.count;
    const percent=(lo,hi)=>{if(!count)return null;let n=0;for(let i=lo;i<=hi;i++)n+=h.bins[i];return 100*n/count;};
    return {luminance,red:binStats(h.r),green:binStats(h.g),blue:binStats(h.b),
      otsu:count&&luminance.min!==luminance.max?otsuThreshold(h.bins):null,
      nearBlack:percent(0,5),nearWhite:percent(250,255),transparent:h.total?100*(h.total-count)/h.total:null};
  }
  /** Nearest-sampled grayscale diagnostic maps; full-resolution statistics are computed separately. */
  function diagnosticMaps(src, base, w, h, limit=180) {
    if(src.length!==w*h*4||base.length!==src.length||w<1||h<1) throw new Error('Invalid diagnostic image dimensions');
    const scale=Math.min(1,limit/Math.max(w,h)),width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale));
    const maps=Array.from({length:5},()=>new Uint8ClampedArray(width*height*4));
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
      const i=(Math.min(h-1,Math.floor((y+.5)*h/height))*w+Math.min(w-1,Math.floor((x+.5)*w/width)))*4,j=(y*width+x)*4;
      const values=[src[i],src[i+1],src[i+2],luma(src[i],src[i+1],src[i+2]),Math.max(Math.abs(src[i]-base[i]),Math.abs(src[i+1]-base[i+1]),Math.abs(src[i+2]-base[i+2]))];
      for(let k=0;k<5;k++){const m=maps[k];m[j]=m[j+1]=m[j+2]=values[k];m[j+3]=k===4?Math.max(src[i+3],base[i+3]):src[i+3];}
    }
    return {width,height,maps};
  }

  // ---------- Filter registry (drives the UI and the explanation text) ----------
  const FILTERS = {
    none:      { label: 'Original',   fn: null, desc: 'No filter. Use the adjustment sliders for point operations.' },
    grayscale: { label: 'Grayscale',  fn: grayscale, desc: 'Luminance Y = 0.299R + 0.587G + 0.114B, which matches perceived brightness.' },
    sepia:     { label: 'Sepia',      fn: sepia, desc: 'Warm tone from a 3x3 colour transformation matrix.' },
    invert:    { label: 'Negative',   fn: invert, desc: 'Each channel becomes 255 - value (photographic negative).' },
    blur:      { label: 'Box Blur',   fn: boxBlur, desc: '3x3 mean filter. Smooths noise but also blurs edges.' },
    gaussian:  { label: 'Gaussian',   fn: gaussian, desc: '5x5 Gaussian kernel. Weights fall off with distance, so it blurs more naturally than a box filter.' },
    median:    { label: 'Median',     fn: median, desc: 'Replaces each pixel with the median of its 3x3 neighbourhood. Best for salt-and-pepper noise.' },
    sharpen:   { label: 'Sharpen',    fn: sharpen, desc: '3x3 high-pass kernel that boosts local contrast.' },
    unsharp:   { label: 'Unsharp Mask', fn: unsharp, desc: 'Adds back (original - Gaussian blur) to enhance fine detail.' },
    sobel:     { label: 'Sobel Edges', fn: sobel, desc: 'Gradient magnitude from horizontal and vertical Sobel kernels.' },
    prewitt:   { label: 'Prewitt Edges', fn: prewitt, desc: 'Like Sobel but with uniform weights, so it is slightly more sensitive to noise.' },
    laplacian: { label: 'Laplacian',  fn: laplacian, desc: 'Second-derivative edge detector. Responds to fine detail and noise.' },
    emboss:    { label: 'Emboss',     fn: emboss, desc: 'Directional derivative with a mid-gray offset, giving a relief effect.' },
    equalize:  { label: 'Equalize',   fn: equalize, desc: 'Histogram equalisation of luminance: spreads intensities across the full range to raise contrast.' },
    otsu:      { label: 'Threshold (Otsu)', fn: threshold, desc: "Black and white image. Otsu's method picks the threshold that best separates dark and bright pixels." },
    adaptive: { label: 'Adaptive Threshold', fn: adaptive, desc: 'Local mean threshold over a 15×15 window; useful for uneven illumination.' },
    erode: { label: 'Erosion', fn: (s,w,h) => morphology(s,w,h,false), desc: 'Grayscale minimum filter; shrinks bright regions.' },
    dilate: { label: 'Dilation', fn: (s,w,h) => morphology(s,w,h,true), desc: 'Grayscale maximum filter; expands bright regions.' },
    stretch: { label: 'Contrast Stretch', fn: stretch, desc: 'Expands the occupied luminance range.' },
    posterize: { label: 'Posterize',  fn: posterize, desc: 'Quantises each channel to 6 levels.' }
  };

  /** Full pipeline: point adjustments, then the selected spatial filter blended by `amount` (0-100). */
  function process(src, w, h, params) {
    params = { ...DEFAULT_PARAMS, ...params };
    const neutral = ['brightness','contrast','saturation','exposure','gamma'].every(k=>params[k]===DEFAULT_PARAMS[k]);
    const adjusted = neutral ? new Uint8ClampedArray(src) : adjust(src, params);
    const f = FILTERS[params.filter];
    if (!f || !f.fn || params.amount <= 0) return adjusted;
    const filtered = f.fn(adjusted, w, h);
    const k = (params.amount === undefined ? 100 : params.amount) / 100;
    if (k >= 1) return filtered;
    for (let i = 0; i < filtered.length; i += 4) {
      for (let c = 0; c < 3; c++) filtered[i + c] = adjusted[i + c] + (filtered[i + c] - adjusted[i + c]) * k;
    }
    return filtered;
  }

  const api = { DEFAULT_PARAMS, FILTERS, adjust, process, histogram, otsuThreshold, addNoise, convolve, median, equalize, luma, adaptive, morphology, qualityMetrics, binStats, analysisStats, diagnosticMaps };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.IP = api;
})(typeof window !== 'undefined' ? window : globalThis);
