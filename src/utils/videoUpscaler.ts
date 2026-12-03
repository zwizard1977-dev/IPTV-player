import type { VideoUpscaleMode } from '../types/iptv';

export interface UpscaleModeMeta {
  id: VideoUpscaleMode;
  shortLabel: string;
  label: string;
  description: string;
  denoise: number;
  sharpness: number;
  contrast: number;
}

export const UPSCALE_MODE_META: Record<VideoUpscaleMode, UpscaleModeMeta> = {
  cas: {
    id: 'cas',
    shortLabel: '4K CAS',
    label: '4K Upscale + CAS oštrina (Preporučeno)',
    description:
      'Bicubic 4K skaliranje s prilagodljivim izoštravanjem rubova (FidelityFX CAS) i blagim uklanjanjem MPEG šuma.',
    denoise: 0.45,
    sharpness: 0.72,
    contrast: 1.04,
  },
  cinema: {
    id: 'cinema',
    shortLabel: 'Bez zrna',
    label: 'Čišćenje zrna + 4K Upscale (Za SD / 720p)',
    description:
      'Snažnije bilateralno zaglađivanje zrnate slike i blokova kompresije bez gubitka rubova, zatim 4K izoštravanje.',
    denoise: 0.85,
    sharpness: 0.58,
    contrast: 1.05,
  },
  sharp: {
    id: 'sharp',
    shortLabel: 'Ultra 4K',
    label: 'Ultra oštrina (Sport / FHD -> 4K)',
    description:
      'Maksimalna definicija rubova i detalja za sportske prijenose i kvalitetnije HD/FHD kanale na 65" TV-u.',
    denoise: 0.2,
    sharpness: 0.96,
    contrast: 1.06,
  },
  off: {
    id: 'off',
    shortLabel: 'Izvorno',
    label: 'Isključeno (Izvorni prikaz preglednika)',
    description: 'Standardni prikaz bez dodatne GPU obrade slike.',
    denoise: 0,
    sharpness: 0,
    contrast: 1,
  },
};

export const UPSCALE_MODE_ORDER: VideoUpscaleMode[] = ['cas', 'cinema', 'sharp', 'off'];

const VERTEX_SHADER_SOURCE = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Single-pass 5-tap Catmull-Rom bicubic upscaler + edge-preserving bilateral de-grain + FidelityFX-style CAS sharpening
const FRAGMENT_SHADER_SOURCE = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexSize;
uniform float uDenoise;
uniform float uSharpness;
uniform float uContrast;
varying vec2 vUv;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

// 5-tap Catmull-Rom bicubic filter using hardware bilinear sampling
vec3 sampleBicubic5(vec2 uv, vec2 texSize, vec2 invTexSize) {
  vec2 pos = uv * texSize;
  vec2 center = floor(pos - 0.5) + 0.5;
  vec2 f = pos - center;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = f2 - 0.5 * (f3 + f);
  vec2 w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  vec2 w3 = 0.5 * (f3 - f2);
  vec2 w2 = 1.0 - w0 - w1 - w3;

  vec2 s0 = w0 + w1;
  vec2 s1 = w2 + w3;
  vec2 f0 = w1 / max(s0, vec2(0.0001));
  vec2 f1 = w3 / max(s1, vec2(0.0001));

  vec2 t0 = (center - 1.0 + f0) * invTexSize;
  vec2 t1 = (center + 1.0 + f1) * invTexSize;
  vec2 tc = center * invTexSize;

  float c00 = s0.x * s0.y;
  float c10 = s1.x * s0.y;
  float c01 = s0.x * s1.y;
  float c11 = s1.x * s1.y;

  // Approximate 4-quadrant Catmull-Rom weighted blend
  vec3 res = texture2D(uTex, vec2(t0.x, t0.y)).rgb * c00
           + texture2D(uTex, vec2(t1.x, t0.y)).rgb * c10
           + texture2D(uTex, vec2(t0.x, t1.y)).rgb * c01
           + texture2D(uTex, vec2(t1.x, t1.y)).rgb * c11;

  // Blend slightly with exact bilinear sample at tc+f to prevent negative-lobe ringing on high-contrast text
  vec3 centerLin = texture2D(uTex, uv).rgb;
  return mix(centerLin, clamp(res, 0.0, 1.0), 0.85);
}

void main() {
  vec2 invTex = 1.0 / max(uTexSize, vec2(1.0));
  vec3 base = sampleBicubic5(vUv, uTexSize, invTex);

  // Sample 4 cardinal + 4 diagonal neighbors in source pixel space for de-grain & CAS
  vec3 b = texture2D(uTex, vUv + vec2(0.0, -invTex.y)).rgb;
  vec3 d = texture2D(uTex, vUv + vec2(-invTex.x, 0.0)).rgb;
  vec3 f = texture2D(uTex, vUv + vec2(invTex.x, 0.0)).rgb;
  vec3 h = texture2D(uTex, vUv + vec2(0.0, invTex.y)).rgb;

  vec3 e = base;

  // Edge-preserving bilateral de-graining (smooths flat compressed noise, preserves real edges)
  if (uDenoise > 0.01) {
    vec3 a = texture2D(uTex, vUv + vec2(-invTex.x, -invTex.y)).rgb;
    vec3 c = texture2D(uTex, vUv + vec2(invTex.x, -invTex.y)).rgb;
    vec3 g = texture2D(uTex, vUv + vec2(-invTex.x, invTex.y)).rgb;
    vec3 i = texture2D(uTex, vUv + vec2(invTex.x, invTex.y)).rgb;

    float le = luma(e);
    float invSigma2 = mix(180.0, 48.0, clamp(uDenoise, 0.0, 1.0));

    float da = luma(a) - le; float wa = exp(-da * da * invSigma2) * 0.707;
    float db = luma(b) - le; float wb = exp(-db * db * invSigma2);
    float dc = luma(c) - le; float wc = exp(-dc * dc * invSigma2) * 0.707;
    float dd = luma(d) - le; float wd = exp(-dd * dd * invSigma2);
    float df = luma(f) - le; float wf = exp(-df * df * invSigma2);
    float dg = luma(g) - le; float wg = exp(-dg * dg * invSigma2) * 0.707;
    float dh = luma(h) - le; float wh = exp(-dh * dh * invSigma2);
    float di = luma(i) - le; float wi = exp(-di * di * invSigma2) * 0.707;

    float wSum = 1.0 + wa + wb + wc + wd + wf + wg + wh + wi;
    vec3 smoothCol = (e + a * wa + b * wb + c * wc + d * wd + f * wf + g * wg + h * wh + i * wi) / wSum;
    e = mix(e, smoothCol, clamp(uDenoise, 0.0, 0.92));
  }

  // Contrast Adaptive Sharpening (FidelityFX CAS-inspired, clamped to prevent halos & grain amplification)
  if (uSharpness > 0.01) {
    vec3 minRGB = min(e, min(min(b, d), min(f, h)));
    vec3 maxRGB = max(e, max(max(b, d), max(f, h)));

    float minL = luma(minRGB);
    float maxL = luma(maxRGB);
    float contrastSpan = max(maxL - minL, 0.0);

    // Suppress sharpening on very tiny low-contrast grain fluctuations
    float grainGate = smoothstep(0.018, 0.075, contrastSpan);

    float amp = clamp(min(minL, 1.0 - maxL) / max(maxL, 0.0001), 0.0, 1.0);
    float w = -sqrt(amp) * mix(0.06, 0.21, clamp(uSharpness, 0.0, 1.0)) * grainGate;

    vec3 sharpCol = (e + (b + d + f + h) * w) / (1.0 + 4.0 * w);
    vec3 overshoot = vec3(0.035 * clamp(uSharpness, 0.0, 1.0));
    e = clamp(sharpCol, minRGB - overshoot, maxRGB + overshoot);
  }

  // Subtle dynamic range & contrast polish
  e = clamp((e - 0.5) * uContrast + 0.5, 0.0, 1.0);

  gl_FragColor = vec4(e, 1.0);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export interface VideoUpscalerHandle {
  updateMode: (mode: VideoUpscaleMode) => void;
  forceRedraw: () => void;
  destroy: () => void;
}

export function attachVideoUpscaler(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  initialMode: VideoUpscaleMode,
  onActiveChange: (active: boolean) => void,
): VideoUpscalerHandle {
  let mode: VideoUpscaleMode = initialMode;
  let destroyed = false;
  let active = false;
  let taintedOrFailed = false;
  let rafId: number | null = null;
  let vfcId: number | null = null;
  let lastVideoTime = -1;

  const setActive = (next: boolean) => {
    if (active !== next) {
      active = next;
      onActiveChange(next);
    }
  };

  const gl =
    (canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    }) as WebGLRenderingContext | null) ||
    (canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    }) as WebGLRenderingContext | null);

  if (!gl) {
    setActive(false);
    return {
      updateMode: () => {},
      forceRedraw: () => {},
      destroy: () => {},
    };
  }

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
  const program = vs && fs ? gl.createProgram() : null;
  if (!vs || !fs || !program) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    setActive(false);
    return {
      updateMode: () => {},
      forceRedraw: () => {},
      destroy: () => {},
    };
  }

  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    setActive(false);
    return {
      updateMode: () => {},
      forceRedraw: () => {},
      destroy: () => {},
    };
  }

  const posBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );

  const aPosLoc = gl.getAttribLocation(program, 'aPos');
  const uTexLoc = gl.getUniformLocation(program, 'uTex');
  const uTexSizeLoc = gl.getUniformLocation(program, 'uTexSize');
  const uDenoiseLoc = gl.getUniformLocation(program, 'uDenoise');
  const uSharpnessLoc = gl.getUniformLocation(program, 'uSharpness');
  const uContrastLoc = gl.getUniformLocation(program, 'uContrast');

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  let needsResizeOrRedraw = true;
  let cachedCssW = Math.max(1, canvas.clientWidth || 1280);
  let cachedCssH = Math.max(1, canvas.clientHeight || 720);
  let renderScale = 1;
  let slowFramesCount = 0;
  let verifiedNonBlankFrames = 0;
  let blankFrameChecks = 0;

  const drawFrame = (force = false) => {
    if (destroyed || taintedOrFailed || mode === 'off') {
      setActive(false);
      return;
    }
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return;
    }

    const curTime = video.currentTime;
    if (!force && !needsResizeOrRedraw && curTime === lastVideoTime) {
      return;
    }

    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const cssW = Math.max(1, cachedCssW);
    const cssH = Math.max(1, cachedCssH);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const maxW = Math.round(2560 * renderScale);
    const maxH = Math.round(1440 * renderScale);
    const targetW = Math.min(maxW, Math.max(2, Math.round(cssW * dpr * renderScale)));
    const targetH = Math.min(maxH, Math.max(2, Math.round(cssH * dpr * renderScale)));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      needsResizeOrRedraw = true;
    }

    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      taintedOrFailed = true;
      setActive(false);
      return;
    }

    lastVideoTime = curTime;
    needsResizeOrRedraw = false;

    const videoAspect = video.videoWidth / video.videoHeight;
    const canvasAspect = targetW / targetH;
    let vpW = targetW;
    let vpH = targetH;
    let vpX = 0;
    let vpY = 0;
    if (videoAspect > canvasAspect) {
      vpH = Math.max(1, Math.round(targetW / videoAspect));
      vpY = Math.floor((targetH - vpH) / 2);
    } else {
      vpW = Math.max(1, Math.round(targetH * videoAspect));
      vpX = Math.floor((targetW - vpW) / 2);
    }

    gl.viewport(0, 0, targetW, targetH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.viewport(vpX, vpY, vpW, vpH);
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.enableVertexAttribArray(aPosLoc);
    gl.vertexAttribPointer(aPosLoc, 2, gl.FLOAT, false, 0, 0);

    const meta = UPSCALE_MODE_META[mode];
    const effectiveDenoise =
      video.videoWidth >= 1920 && mode !== 'cinema' ? 0 : meta.denoise;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (uTexLoc) gl.uniform1i(uTexLoc, 0);
    if (uTexSizeLoc) gl.uniform2f(uTexSizeLoc, video.videoWidth, video.videoHeight);
    if (uDenoiseLoc) gl.uniform1f(uDenoiseLoc, effectiveDenoise);
    if (uSharpnessLoc) gl.uniform1f(uSharpnessLoc, meta.sharpness);
    if (uContrastLoc) gl.uniform1f(uContrastLoc, meta.contrast);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (verifiedNonBlankFrames === 0 && curTime > 0.4) {
      try {
        const sampleX = Math.max(0, Math.floor(targetW / 2) - 2);
        const sampleY = Math.max(0, Math.floor(targetH / 2) - 2);
        const probe = new Uint8Array(4 * 4 * 4);
        gl.readPixels(sampleX, sampleY, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, probe);
        let maxChannel = 0;
        for (let i = 0; i < probe.length; i += 4) {
          if (probe[i] > maxChannel) maxChannel = probe[i];
          if (probe[i + 1] > maxChannel) maxChannel = probe[i + 1];
          if (probe[i + 2] > maxChannel) maxChannel = probe[i + 2];
        }
        if (maxChannel > 2) {
          verifiedNonBlankFrames += 1;
        } else {
          blankFrameChecks += 1;
          if (blankFrameChecks >= 10) {
            taintedOrFailed = true;
            setActive(false);
            return;
          }
          return;
        }
      } catch {
        taintedOrFailed = true;
        setActive(false);
        return;
      }
    }

    setActive(true);

    if (t0 > 0 && !video.paused) {
      const elapsed = performance.now() - t0;
      if (elapsed > 15) {
        slowFramesCount += 1;
        if (slowFramesCount >= 8) {
          slowFramesCount = 0;
          if (renderScale > 0.72) {
            renderScale = 0.7;
            needsResizeOrRedraw = true;
          } else {
            // Fall back cleanly to hardware-composited native <video> if GPU cannot keep up
            taintedOrFailed = true;
            setActive(false);
          }
        }
      } else if (slowFramesCount > 0) {
        slowFramesCount = 0;
      }
    }
  };

  type VideoWithFrameCallback = HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };
  const vfcVideo = video as VideoWithFrameCallback;
  const hasVfc = typeof vfcVideo.requestVideoFrameCallback === 'function';

  const scheduleNext = () => {
    if (destroyed || taintedOrFailed || mode === 'off') return;
    if (hasVfc && vfcVideo.requestVideoFrameCallback) {
      vfcId = vfcVideo.requestVideoFrameCallback(() => {
        vfcId = null;
        if (!destroyed && mode !== 'off') {
          drawFrame(true);
          scheduleNext();
        }
      });
    } else {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!destroyed && mode !== 'off') {
          drawFrame(false);
          scheduleNext();
        }
      });
    }
  };

  const cancelScheduled = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (vfcId !== null && vfcVideo.cancelVideoFrameCallback) {
      try {
        vfcVideo.cancelVideoFrameCallback(vfcId);
      } catch {
        // ignore
      }
      vfcId = null;
    }
  };

  const onContextLost = (e: Event) => {
    e.preventDefault();
    taintedOrFailed = true;
    setActive(false);
  };

  const onVideoFrameReady = () => {
    if (!destroyed && mode !== 'off' && !taintedOrFailed) {
      drawFrame(true);
    }
  };

  const refreshCachedRect = () => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      cachedCssW = Math.round(rect.width);
      cachedCssH = Math.round(rect.height);
    }
  };

  const onResize = () => {
    refreshCachedRect();
    needsResizeOrRedraw = true;
    if (!destroyed && mode !== 'off' && !taintedOrFailed) {
      drawFrame(true);
    }
  };

  canvas.addEventListener('webglcontextlost', onContextLost);
  video.addEventListener('loadeddata', onVideoFrameReady);
  video.addEventListener('seeked', onVideoFrameReady);
  window.addEventListener('resize', onResize);

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          const entry = entries[0];
          if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
            cachedCssW = Math.round(entry.contentRect.width);
            cachedCssH = Math.round(entry.contentRect.height);
          } else {
            refreshCachedRect();
          }
          needsResizeOrRedraw = true;
          if (!destroyed && mode !== 'off' && !taintedOrFailed) {
            drawFrame(true);
          }
        })
      : null;
  resizeObserver?.observe(canvas);
  refreshCachedRect();

  if (mode !== 'off') {
    scheduleNext();
  }

  return {
    updateMode(nextMode: VideoUpscaleMode) {
      mode = nextMode;
      needsResizeOrRedraw = true;
      cancelScheduled();
      if (mode === 'off' || taintedOrFailed) {
        setActive(false);
        return;
      }
      drawFrame(true);
      scheduleNext();
    },
    forceRedraw() {
      needsResizeOrRedraw = true;
      drawFrame(true);
    },
    destroy() {
      destroyed = true;
      cancelScheduled();
      resizeObserver?.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      video.removeEventListener('loadeddata', onVideoFrameReady);
      video.removeEventListener('seeked', onVideoFrameReady);
      window.removeEventListener('resize', onResize);
      try {
        gl.deleteTexture(texture);
        gl.deleteBuffer(posBuffer);
        gl.deleteProgram(program);
      } catch {
        // ignore WebGL cleanup errors
      }
      setActive(false);
    },
  };
}
