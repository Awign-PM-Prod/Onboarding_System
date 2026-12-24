import { useEffect, useRef, useState } from 'react';
import { ZOOM_MAX, ZOOM_MIN, clampZoom, nextRotation, nextZoom } from '../lib/docZoom';

const INITIAL_VIEW = { zoom: 1, rotation: 0, x: 0, y: 0 };

/** Applies a new zoom level; pan offset is dropped once the image is back at fit size. */
function withZoom(view, zoom) {
  const z = clampZoom(zoom);
  return z > 1 ? { ...view, zoom: z } : { ...view, zoom: z, x: 0, y: 0 };
}

const toolbarButtonClass =
  'inline-flex h-7 min-w-7 items-center justify-center rounded-md border border-slate-200 bg-white px-1.5 text-sm font-semibold text-slate-600 transition hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-slate-600';

/**
 * Image preview with zoom (buttons / Ctrl+wheel), drag-to-pan when zoomed in, and 90° rotation.
 * Zoom 1 = fit to the panel width (same look as a plain max-w-full image).
 * Render with key={src} so state resets when the document changes.
 */
export default function ZoomableImage({ src, alt }) {
  const [view, setView] = useState(INITIAL_VIEW);
  const [aspect, setAspect] = useState(1);
  const [isDragging, setIsDragging] = useState(false);
  const viewportRef = useRef(null);
  const dragRef = useRef(null);

  const { zoom, rotation, x, y } = view;
  const canPan = zoom > 1;
  const sideways = rotation % 180 !== 0;
  // When rotated 90°/270°, shrink so the rotated image still fits the box the image occupies.
  const rotationFit = sideways && aspect > 0 ? Math.min(aspect, 1 / aspect) : 1;

  // Ctrl/Cmd + wheel zooms; plain wheel keeps scrolling the panel. Needs a non-passive listener.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const dir = event.deltaY < 0 ? 1 : -1;
      setView((v) => withZoom(v, nextZoom(v.zoom, dir)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (dir) => setView((v) => withZoom(v, nextZoom(v.zoom, dir)));
  const rotate = () => setView((v) => ({ ...v, rotation: nextRotation(v.rotation) }));
  const reset = () => setView(INITIAL_VIEW);

  const handlePointerDown = (event) => {
    if (!canPan || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originX: x, originY: y };
    setIsDragging(true);
  };

  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    setView((v) => (v.zoom > 1 ? { ...v, x: drag.originX + dx, y: drag.originY + dy } : v));
  };

  const endDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setIsDragging(false);
  };

  const handleLoad = (event) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth > 0 && naturalHeight > 0) setAspect(naturalWidth / naturalHeight);
  };

  const isPristine = zoom === 1 && rotation === 0 && x === 0 && y === 0;
  const cursorClass = canPan ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : '';

  return (
    <>
      <div
        role="toolbar"
        aria-label="Image zoom controls"
        className="absolute left-2 top-2 z-10 flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm"
      >
        <button
          type="button"
          onClick={() => zoomBy(-1)}
          disabled={zoom <= ZOOM_MIN}
          aria-label="Zoom out"
          title="Zoom out (Ctrl + scroll)"
          className={toolbarButtonClass}
        >
          −
        </button>
        <span className="min-w-[3rem] text-center text-xs font-semibold tabular-nums text-slate-700" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => zoomBy(1)}
          disabled={zoom >= ZOOM_MAX}
          aria-label="Zoom in"
          title="Zoom in (Ctrl + scroll)"
          className={toolbarButtonClass}
        >
          +
        </button>
        <button
          type="button"
          onClick={reset}
          disabled={isPristine}
          aria-label="Reset zoom and rotation"
          title="Reset"
          className={`${toolbarButtonClass} text-xs`}
        >
          Reset
        </button>
        <button
          type="button"
          onClick={rotate}
          aria-label="Rotate 90 degrees clockwise"
          title="Rotate"
          className={toolbarButtonClass}
        >
          ↻
        </button>
      </div>
      <div
        ref={viewportRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className={`flex min-h-full items-start justify-center overflow-hidden select-none ${cursorClass}`}
        style={canPan ? { touchAction: 'none' } : undefined}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          onLoad={handleLoad}
          className={`h-auto max-w-full rounded ${isDragging ? '' : 'transition-transform duration-150 ease-out'}`}
          style={{
            transform: `translate(${x}px, ${y}px) scale(${zoom * rotationFit}) rotate(${rotation}deg)`,
            transformOrigin: 'center center',
          }}
        />
      </div>
    </>
  );
}
