// Pure helpers for the KYC document image viewer (zoom + rotate).

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;
export const ZOOM_STEP = 0.25;

/** Keeps a zoom factor within [ZOOM_MIN, ZOOM_MAX]. */
export function clampZoom(z) {
  const n = Number(z);
  if (!Number.isFinite(n)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n));
}

/** Steps the zoom up (dir = 1) or down (dir = -1) by ZOOM_STEP, clamped. */
export function nextZoom(z, dir) {
  const step = dir < 0 ? -ZOOM_STEP : ZOOM_STEP;
  // Round to avoid floating-point drift (e.g. 0.75 + 0.25 steps).
  return clampZoom(Math.round((Number(z) + step) * 100) / 100);
}

/** Rotates clockwise by 90°, wrapping to 0 after 270. */
export function nextRotation(deg) {
  return (((Number(deg) || 0) + 90) % 360 + 360) % 360;
}
