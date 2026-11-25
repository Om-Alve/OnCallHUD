import { SPARKLINE_HEIGHT, SPARKLINE_WIDTH } from "./glass";

const LEVEL_STEP = 17;
const PAD_LEFT = 3;
const PAD_RIGHT = 8;
const PAD_TOP = 8;
const PAD_BOTTOM = 4;
const LINE_RADIUS = 1.3;
const MARKER_RADIUS = 4;
const MARKER_HALO = 6;
// A gradient would band into visible stripes at 16 levels, so the fill is flat.
const FILL_LEVEL = 51;
const BASELINE_LEVEL = 85;
const BRIGHT = 255;

type Point = { x: number; y: number };

function sanitize(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function maxPerBucket(values: number[], buckets: number): number[] {
  if (values.length <= buckets) return values;
  const out: number[] = [];
  for (let i = 0; i < buckets; i++) {
    const start = Math.floor((i * values.length) / buckets);
    const end = Math.floor(((i + 1) * values.length) / buckets);
    let max = 0;
    for (let j = start; j < end; j++) max = Math.max(max, values[j] as number);
    out.push(max);
  }
  return out;
}

function quantize(value: number): number {
  const clamped = Math.min(BRIGHT, Math.max(0, value));
  return Math.round(clamped / LEVEL_STEP) * LEVEL_STEP;
}

function distanceToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lengthSq));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function lineYAt(points: Point[], x: number): number {
  const first = points[0] as Point;
  if (x <= first.x) return first.y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    if (x <= b.x) return b.x === a.x ? b.y : a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
  }
  return (points[points.length - 1] as Point).y;
}

export function renderSparkline(
  series: number[],
  size: { width: number; height: number } = { width: SPARKLINE_WIDTH, height: SPARKLINE_HEIGHT },
): Uint8Array {
  const width = Math.max(0, Math.floor(size.width));
  const height = Math.max(0, Math.floor(size.height));
  const canvas = new Float32Array(width * height);
  const pixels = new Uint8Array(width * height);
  if (width === 0 || height === 0) return pixels;

  const left = Math.min(PAD_LEFT, width - 1);
  const right = Math.max(left, width - 1 - PAD_RIGHT);
  const top = Math.min(PAD_TOP, height - 1);
  const baseline = Math.max(top, height - 1 - PAD_BOTTOM);

  const plot = (x: number, y: number, level: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = y * width + x;
    canvas[i] = Math.max(canvas[i] as number, level);
  };

  for (let x = left; x <= right; x++) plot(x, baseline, BASELINE_LEVEL);

  const values = maxPerBucket(series.map(sanitize), right - left + 1);
  if (values.length > 0) {
    const max = Math.max(...values);
    const toY = (v: number) => (max === 0 ? baseline : baseline - (v / max) * (baseline - top));
    const span = values.length === 1 ? [values[0] as number, values[0] as number] : values;
    const points = span.map((v, i) => ({
      x: left + (i / (span.length - 1)) * (right - left),
      y: toY(v),
    }));

    for (let x = left; x <= right; x++) {
      const lineY = lineYAt(points, x);
      for (let y = Math.ceil(lineY); y < baseline; y++) plot(x, y, FILL_LEVEL);
    }

    const distance = new Float32Array(width * height).fill(Number.POSITIVE_INFINITY);
    const reach = LINE_RADIUS + 1;
    for (let s = 1; s < points.length; s++) {
      const a = points[s - 1] as Point;
      const b = points[s] as Point;
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - reach));
      const x1 = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + reach));
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - reach));
      const y1 = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) + reach));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * width + x;
          distance[i] = Math.min(distance[i] as number, distanceToSegment(x, y, a, b));
        }
      }
    }
    for (let i = 0; i < distance.length; i++) {
      const coverage = Math.min(1, Math.max(0, LINE_RADIUS + 0.5 - (distance[i] as number)));
      if (coverage > 0) canvas[i] = Math.max(canvas[i] as number, coverage * BRIGHT);
    }

    // A dark ring around the marker separates it from the line so it reads as a dot, not a bump.
    const last = points[points.length - 1] as Point;
    const cx = Math.round(last.x);
    const cy = Math.round(last.y);
    for (let y = cy - MARKER_HALO - 1; y <= cy + MARKER_HALO + 1; y++) {
      for (let x = cx - MARKER_HALO - 1; x <= cx + MARKER_HALO + 1; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const d = Math.hypot(x - cx, y - cy);
        const i = y * width + x;
        if (d <= MARKER_RADIUS + 0.5) {
          canvas[i] = Math.min(1, MARKER_RADIUS + 0.5 - d + 0.5) * BRIGHT;
        } else if (d <= MARKER_HALO) {
          canvas[i] = 0;
        }
      }
    }
  }

  for (let i = 0; i < canvas.length; i++) pixels[i] = quantize(canvas[i] as number);
  return pixels;
}
