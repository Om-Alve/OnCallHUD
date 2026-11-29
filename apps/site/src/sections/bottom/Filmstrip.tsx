import type { MediaImage } from "../../media";

interface FilmstripProps {
  stills: readonly MediaImage[];
  label: string;
}

// The climb from below, the close-up, and the hold that merges: the short's arc in three frames.
const FRAMES = [0, 2, 3];

/**
 * Frames from a film on one black band, in story order. On wide screens it stretches to fill the
 * height its column leaves it, cropping each frame from its centre.
 */
export function Filmstrip({ stills, label }: FilmstripProps) {
  const frames = FRAMES.flatMap((i) => stills[i] ?? []);
  return (
    <ul
      aria-label={label}
      className="grid min-h-0 grid-cols-3 gap-1 overflow-hidden rounded-panel bg-black p-1"
    >
      {frames.map((still) => (
        <li
          key={still.src || still.alt}
          className="aspect-video min-h-0 overflow-hidden rounded-control bg-surface md:aspect-auto md:h-full"
        >
          {still.src ? (
            <img
              src={still.src}
              width={still.width}
              height={still.height}
              alt={still.alt}
              loading="lazy"
              decoding="async"
              className="size-full object-cover"
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
