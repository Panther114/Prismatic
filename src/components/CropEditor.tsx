import {forwardRef, useCallback, useLayoutEffect, useImperativeHandle, useRef, useState, type PointerEvent as ReactPointerEvent} from "react";

/** Square crop in the image's natural pixel space. */
export type Crop = {x: number; y: number; size: number};

export type CropEditorHandle = {
  /** JPEG data URL of the current crop, at most `maxSize` pixels square. */
  exportImage(maxSize?: number): string | null;
  reset(): void;
};

type Props = {
  src: string;
  onReady(): void;
  onError(): void;
  /** Edge length of the editing area in CSS pixels. */
  box?: number;
};

const MIN_FRACTION = 0.2;

export function clampCrop(crop: Crop, width: number, height: number): Crop {
  const largest = Math.min(width, height);
  const size = Math.min(largest, Math.max(largest * MIN_FRACTION, crop.size));
  return {
    size,
    x: Math.min(width - size, Math.max(0, crop.x)),
    y: Math.min(height - size, Math.max(0, crop.y)),
  };
}

export function centeredCrop(width: number, height: number): Crop {
  const size = Math.min(width, height);
  return {size, x: (width - size) / 2, y: (height - size) / 2};
}

type Drag =
  | {kind: "move"; startX: number; startY: number; crop: Crop}
  | {kind: "resize"; anchorX: number; anchorY: number; signX: number; signY: number};

/** Drag to move, drag a corner (or scroll, or use the slider) to resize. */
export const CropEditor = forwardRef<CropEditorHandle, Props>(function CropEditor({src, onReady, onError, box = 360}, ref) {
  const imageRef = useRef<HTMLImageElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{width: number; height: number} | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const drag = useRef<Drag | null>(null);

  // A data URL can finish loading before passive effects run. Never clear
  // the initialized crop after the image's load event.
  useLayoutEffect(() => {
    setNatural(null);
    setCrop(null);
  }, [src]);

  const scale = natural ? Math.min(box / natural.width, box / natural.height) : 1;
  const shown = natural ? {width: natural.width * scale, height: natural.height * scale} : {width: box, height: box};

  const update = useCallback((next: Crop) => {
    if (!natural) return;
    setCrop(clampCrop(next, natural.width, natural.height));
  }, [natural]);

  useImperativeHandle(ref, () => ({
    exportImage(maxSize = 1400) {
      const image = imageRef.current;
      if (!image || !crop) return null;
      const side = Math.max(1, Math.min(maxSize, Math.round(crop.size)));
      const canvas = document.createElement("canvas");
      canvas.width = side;
      canvas.height = side;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, crop.x, crop.y, crop.size, crop.size, 0, 0, side, side);
      return canvas.toDataURL("image/jpeg", 0.92);
    },
    reset() {
      if (natural) setCrop(centeredCrop(natural.width, natural.height));
    },
  }), [crop, natural]);

  const toNatural = (event: {clientX: number; clientY: number}) => {
    const rect = areaRef.current!.getBoundingClientRect();
    return {x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale};
  };

  const startMove = (event: ReactPointerEvent) => {
    if (!crop) return;
    event.preventDefault();
    (event.target as Element).setPointerCapture(event.pointerId);
    const point = toNatural(event);
    drag.current = {kind: "move", startX: point.x, startY: point.y, crop};
  };

  const startResize = (signX: number, signY: number) => (event: ReactPointerEvent) => {
    if (!crop) return;
    event.preventDefault();
    event.stopPropagation();
    (event.target as Element).setPointerCapture(event.pointerId);
    // The opposite corner stays fixed.
    drag.current = {
      kind: "resize",
      anchorX: signX > 0 ? crop.x : crop.x + crop.size,
      anchorY: signY > 0 ? crop.y : crop.y + crop.size,
      signX,
      signY,
    };
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current || !natural) return;
    const point = toNatural(event);
    if (current.kind === "move") {
      update({...current.crop, x: current.crop.x + point.x - current.startX, y: current.crop.y + point.y - current.startY});
      return;
    }
    const roomX = current.signX > 0 ? natural.width - current.anchorX : current.anchorX;
    const roomY = current.signY > 0 ? natural.height - current.anchorY : current.anchorY;
    const wanted = Math.max((point.x - current.anchorX) * current.signX, (point.y - current.anchorY) * current.signY);
    const size = Math.max(Math.min(natural.width, natural.height) * MIN_FRACTION, Math.min(wanted, roomX, roomY));
    update({
      size,
      x: current.signX > 0 ? current.anchorX : current.anchorX - size,
      y: current.signY > 0 ? current.anchorY : current.anchorY - size,
    });
  };

  const endDrag = () => {
    drag.current = null;
  };

  const zoomTo = (size: number) => {
    if (!crop) return;
    const centerX = crop.x + crop.size / 2;
    const centerY = crop.y + crop.size / 2;
    update({size, x: centerX - size / 2, y: centerY - size / 2});
  };

  const largest = natural ? Math.min(natural.width, natural.height) : 1;
  const previewScale = crop ? 64 / crop.size : 1;

  return (
    <div className="crop-editor">
      <div
        ref={areaRef}
        className="crop-area"
        style={{width: shown.width, height: shown.height}}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={(event) => crop && zoomTo(crop.size * (event.deltaY > 0 ? 1.06 : 0.94))}
      >
        <img
          ref={imageRef}
          src={src}
          alt=""
          draggable={false}
          style={{width: shown.width, height: shown.height}}
          onError={onError}
          onLoad={(event) => {
            const {naturalWidth: width, naturalHeight: height} = event.currentTarget;
            if (!width || !height) return onError();
            setNatural({width, height});
            setCrop(centeredCrop(width, height));
            onReady();
          }}
        />
        {crop ? (
          <div
            className="crop-box"
            role="slider"
            tabIndex={0}
            aria-label="Crop area"
            aria-valuemin={Math.round(largest * MIN_FRACTION)}
            aria-valuemax={Math.round(largest)}
            aria-valuenow={Math.round(crop.size)}
            style={{left: crop.x * scale, top: crop.y * scale, width: crop.size * scale, height: crop.size * scale}}
            onPointerDown={startMove}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 20 : 4;
              const moves: Record<string, [number, number]> = {
                ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
              };
              const move = moves[event.key];
              if (!move) return;
              event.preventDefault();
              update({...crop, x: crop.x + move[0] / scale, y: crop.y + move[1] / scale});
            }}
          >
            <i className="crop-grid" aria-hidden="true" />
            {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy]) => (
              <span
                key={`${sx}${sy}`}
                className={`crop-handle ${sy < 0 ? "top" : "bottom"} ${sx < 0 ? "left" : "right"}`}
                onPointerDown={startResize(sx, sy)}
                aria-hidden="true"
              />
            ))}
          </div>
        ) : null}
      </div>
      <div className="crop-controls">
        <div
          className="crop-preview"
          aria-hidden="true"
          style={crop && natural ? {
            backgroundImage: `url("${src}")`,
            backgroundSize: `${natural.width * previewScale}px ${natural.height * previewScale}px`,
            backgroundPosition: `${-crop.x * previewScale}px ${-crop.y * previewScale}px`,
          } : undefined}
        />
        <label className="crop-zoom">
          <span>Zoom</span>
          <input
            type="range"
            disabled={!crop}
            min={MIN_FRACTION}
            max={1}
            step={0.01}
            value={crop ? Math.min(1, Math.max(MIN_FRACTION, largest / crop.size * MIN_FRACTION)) : MIN_FRACTION}
            onChange={(event) => zoomTo(largest * MIN_FRACTION / Number(event.target.value))}
            aria-label="Zoom"
          />
        </label>
        <span className="crop-size mono">{crop ? `${Math.round(crop.size)} × ${Math.round(crop.size)}` : "—"}</span>
      </div>
    </div>
  );
});
