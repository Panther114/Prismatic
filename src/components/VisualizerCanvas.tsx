import {memo, useEffect, useRef} from "react";
import {follow, mean, SPECTRUM_BINS, toBands} from "../lib/spectrum";

type Props = {
  analyser: AnalyserNode | null;
  playing: boolean;
  /** "low" halves the frame rate and draws at screen resolution without scaling. */
  quality: "high" | "low";
};

const STOPS = [
  [0, 38, 151],
  [18, 185, 255],
  [102, 69, 255],
  [242, 42, 185],
  [255, 90, 48],
  [255, 210, 63],
] as const;

const COLORS = Array.from({length: 256}, (_, i) => {
  const scaled = i / 255 * (STOPS.length - 1);
  const index = Math.min(STOPS.length - 2, Math.floor(scaled));
  return STOPS[index].map((value, channel) => Math.round(value + (STOPS[index + 1][channel] - value) * (scaled - index))).join();
});

const colorAt = (position: number, alpha: number) =>
  `rgba(${COLORS[Math.max(0, Math.min(255, Math.round(position * 255)))]},${alpha})`;

/** The browser's analysis window reads this much lower than the exported spectrum. */
const WINDOW_OFFSET_DB = 12;

function drawFrame(context: CanvasRenderingContext2D, w: number, h: number, bins: Float32Array) {
  const horizon = h * 0.52;
  const size = Math.min(w, h);
  const bass = mean(bins, 0, 20);
  const mid = mean(bins, 20, 57);
  const treble = mean(bins, 57, SPECTRUM_BINS);
  const energy = bass * 0.4 + mid * 0.38 + treble * 0.22;
  context.globalCompositeOperation = "source-over";
  context.fillStyle = "#050714";
  context.fillRect(0, 0, w, h);

  const glow = (x: number, y: number, radius: number, inner: string, middle: string) => {
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(0.5, middle);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, w, h);
  };
  glow(w * 0.14, horizon, size * 0.8, `rgba(25,122,222,${0.12 + bass * 0.22})`, `rgba(40,76,152,${0.07 + mid * 0.08})`);
  glow(w * 0.88, h * 0.4, size * 0.72, `rgba(207,56,151,${0.1 + treble * 0.2})`, `rgba(94,51,148,${0.06 + mid * 0.07})`);

  context.globalCompositeOperation = "lighter";
  for (let ray = 0; ray < 32; ray += 1) {
    const position = ray / 31;
    const response = bins[ray * 3];
    context.beginPath();
    context.moveTo(w * 0.52, horizon);
    context.lineTo(position * w, h);
    context.strokeStyle = colorAt(position, 0.025 + response * 0.09);
    context.lineWidth = 0.55 + response * 0.7;
    context.stroke();
  }

  const width = w / SPECTRUM_BINS;
  for (let i = 0; i < SPECTRUM_BINS; i += 1) {
    const position = i / SPECTRUM_BINS;
    const value = Math.max(0.01, bins[i]);
    const emphasis = 0.72 + Math.abs(position - 0.55) * 0.56;
    const height = Math.max(2, value * h * 0.36 * emphasis);
    const x = i * width;
    context.fillStyle = colorAt(position, 0.1 + energy * 0.1);
    context.fillRect(x - width * 0.35, horizon - height * 1.03, width * 1.7, height * 1.03);
    context.fillStyle = colorAt(position, 0.78 + value * 0.2);
    context.fillRect(x + width * 0.28, horizon - height, Math.max(1, width * 0.44), height);
    context.fillStyle = colorAt(position, 0.1 + value * 0.12);
    context.fillRect(x + width * 0.28, horizon + 2, Math.max(1, width * 0.44), height * 0.42);
  }

  context.globalCompositeOperation = "source-over";
  const vignette = context.createRadialGradient(w / 2, h / 2, h * 0.15, w / 2, h / 2, w * 0.72);
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, "rgba(0,0,0,.72)");
  context.fillStyle = vignette;
  context.fillRect(0, 0, w, h);
}

/** Live spectrum behind the record. The loop only runs while there is something to move. */
export const VisualizerCanvas = memo(function VisualizerCanvas({analyser, playing, quality}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bins = useRef(new Float32Array(SPECTRUM_BINS));

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", {alpha: false});
    if (!canvas || !context) return;
    const levels = analyser ? new Float32Array(analyser.frequencyBinCount) : null;
    const target = new Float32Array(SPECTRUM_BINS);
    const shown = new Float32Array(SPECTRUM_BINS);
    const interval = quality === "low" ? 1000 / 30 : 0;
    let ceiling = 0.6;
    let width = 1;
    let height = 1;
    let request = 0;
    let last = performance.now();

    const paint = () => drawFrame(context, width, height, shown);
    const tick = (now: number) => {
      request = requestAnimationFrame(tick);
      // Slightly early frames count, otherwise a 60 Hz screen would drop to 20 fps.
      if (now - last < interval - 4) return;
      // A frame can carry an earlier time than the effect that requested it.
      const seconds = Math.max(0, Math.min(0.1, (now - last) / 1000));
      last = now;
      if (analyser && levels && playing) {
        analyser.getFloatFrequencyData(levels);
        for (let i = 0; i < levels.length; i += 1) levels[i] += WINDOW_OFFSET_DB;
        toBands(levels, analyser.context.sampleRate / analyser.fftSize, target);
      } else target.fill(0);
      follow(bins.current, target, seconds);
      let peak = 0;
      for (const value of bins.current) peak = Math.max(peak, value);
      // Quiet passages stay visibly smaller; the scale adapts over several seconds.
      ceiling = Math.max(0.4, peak, ceiling - ceiling * seconds * 0.06);
      for (let i = 0; i < SPECTRUM_BINS; i += 1) shown[i] = (bins.current[i] / ceiling) ** 1.7;
      paint();
      if (!playing && peak < 0.004) cancelAnimationFrame(request);
    };
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = quality === "low" ? 1 : Math.min(2, window.devicePixelRatio || 1);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      paint();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    request = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
    };
  }, [analyser, playing, quality]);

  return <canvas ref={canvasRef} className="visualizer-canvas" aria-label="Live spectrum of the music" role="img" />;
});
