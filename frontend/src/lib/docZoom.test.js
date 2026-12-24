import { describe, expect, it } from 'vitest';
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, clampZoom, nextRotation, nextZoom } from './docZoom';

describe('docZoom constants', () => {
  it('exposes the zoom bounds and step', () => {
    expect(ZOOM_MIN).toBe(0.5);
    expect(ZOOM_MAX).toBe(4);
    expect(ZOOM_STEP).toBe(0.25);
  });
});

describe('clampZoom', () => {
  it('clamps above the maximum', () => {
    expect(clampZoom(10)).toBe(4);
  });

  it('clamps below the minimum', () => {
    expect(clampZoom(0.1)).toBe(0.5);
  });

  it('keeps in-range values unchanged', () => {
    expect(clampZoom(1.3)).toBe(1.3);
  });
});

describe('nextZoom', () => {
  it('steps up by ZOOM_STEP', () => {
    expect(nextZoom(1, 1)).toBe(1.25);
  });

  it('does not go below the minimum', () => {
    expect(nextZoom(0.5, -1)).toBe(0.5);
  });

  it('does not go above the maximum', () => {
    expect(nextZoom(4, 1)).toBe(4);
  });
});

describe('nextRotation', () => {
  it('rotates clockwise by 90 degrees', () => {
    expect(nextRotation(0)).toBe(90);
  });

  it('wraps back to 0 after 270', () => {
    expect(nextRotation(270)).toBe(0);
  });
});
