// Rendering resolution policy for the browser host.
//
// The WebView adapter in the client forces window.devicePixelRatio = 1, which
// makes the Cocos canvas render at CSS resolution (for example 360x632 on a
// 1080px-wide phone) and then get stretched by the browser. This policy computes
// the minimum backing-store DPR we expose to the game, while preserving a real
// browser DPR that is already higher.
//
// Default: 3x (360x632 CSS -> 1080x1896 backing store on the current phone).
// Override: ?renderDpr=2 (or ?renderScale=2). Values are clamped to 2..8 so the
// default remains at least 2x and a low request cannot silently remove the fix.

export const DEFAULT_MIN_RENDER_DPR = 3;
export const MIN_RENDER_DPR = 2;
export const MAX_RENDER_DPR = 8;

export function parseRenderDpr(search, fallback = DEFAULT_MIN_RENDER_DPR) {
  let params;
  try {
    params = new URLSearchParams(search || "");
  } catch {
    return fallback;
  }
  let raw = params.get("renderDpr");
  if (raw === null || raw === "") raw = params.get("renderScale");
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_RENDER_DPR, Math.max(MIN_RENDER_DPR, value));
}

export function resolveRenderPolicy({
  realDpr = 1,
  search = "",
  cssWidth = 0,
  cssHeight = 0,
} = {}) {
  const real = Number(realDpr);
  const realValue = Number.isFinite(real) && real > 0 ? real : 1;
  const minDpr = parseRenderDpr(search);
  const width = Number(cssWidth) > 0 ? Number(cssWidth) : 0;
  const height = Number(cssHeight) > 0 ? Number(cssHeight) : 0;
  let renderDpr = Math.max(realValue, minDpr);
  const MAX_DIM = 4096;
  if (width > 0 && height > 0 && Math.max(width * renderDpr, height * renderDpr) > MAX_DIM) {
    renderDpr = Math.max(1, Math.min(renderDpr, MAX_DIM / Math.max(width, height)));
  }
  return {
    realDpr: realValue,
    minDpr,
    renderDpr,
    cssWidth: width,
    cssHeight: height,
    pixelWidth: Math.round(width * renderDpr),
    pixelHeight: Math.round(height * renderDpr),
    source: "xk-render-policy",
  };
}
