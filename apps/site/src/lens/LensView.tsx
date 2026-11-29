import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { Page } from "../sim/contract";
import { drawPage, LENS_HEIGHT, LENS_WIDTH } from "./draw";

export { LENS_HEIGHT, LENS_WIDTH };

export interface LensViewProps {
  /** What to draw: a page from the plugin's `render`. */
  page: Page;
  className?: string;
  style?: CSSProperties;
  /** The soft bloom of the lens's light around each stroke. On by default. */
  glow?: boolean;
  /** The accessible name. By default the page's text. */
  label?: string;
}

function pageText(page: Page): string {
  const text = page.containers
    .flatMap((c) => (c.kind === "text" ? [c.content.replace(/\s+/g, " ").trim()] : []))
    .filter((t) => t.length > 0)
    .join(". ");
  return text.length > 0 ? text : "The lens is dark";
}

/** The canvas's size in device pixels: its CSS width at the screen's pixel ratio, and half that. */
function deviceSize(entry: ResizeObserverEntry): { width: number; height: number } {
  const device = entry.devicePixelContentBoxSize?.[0];
  const width = Math.max(
    1,
    Math.round(device?.inlineSize ?? entry.contentRect.width * window.devicePixelRatio),
  );
  return { width, height: Math.max(1, Math.round(width / 2)) };
}

/**
 * The G2's display: 576 x 288, green light on nothing. It fills its container's width at 2:1, and
 * its background is transparent, because a pixel that is off on the lens is simply not there.
 * Composite it with `mix-blend-mode: screen` (or `plus-lighter`) over a photo or a dark panel.
 */
export function LensView({ page, className, style, glow = true, label }: LensViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      if (entry === undefined) return;
      const next = deviceSize(entry);
      setSize((previous) =>
        previous?.width === next.width && previous.height === next.height ? previous : next,
      );
    });
    try {
      observer.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
      observer.observe(canvas);
    }
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || size === null) return;
    if (canvas.width !== size.width) canvas.width = size.width;
    if (canvas.height !== size.height) canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (ctx !== null) drawPage(ctx, page, { glow });
  }, [page, glow, size]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={label ?? pageText(page)}
      width={LENS_WIDTH}
      height={LENS_HEIGHT}
      className={className}
      style={{ display: "block", width: "100%", aspectRatio: "2 / 1", ...style }}
    />
  );
}
