import { PlayIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { MediaImage } from "../../media";
import { cn } from "../../ui/cn";

interface VideoPlayerProps {
  /** The YouTube video id. */
  videoId: string;
  poster: MediaImage;
  /** The film's title, for the iframe. */
  title: string;
  /** The play button's accessible name, such as "Play the live demo". */
  playLabel: string;
  className?: string;
}

/**
 * A poster with a play button. Nothing from YouTube loads until the click, which swaps the poster
 * for the player in the same 16:9 box.
 */
export function VideoPlayer({ videoId, poster, title, playLabel, className }: VideoPlayerProps) {
  const [playing, setPlaying] = useState(false);

  return (
    <div
      className={cn("relative aspect-video rounded-panel bg-surface ring-1 ring-line", className)}
    >
      {playing ? (
        <iframe
          ref={(el) => el?.focus()}
          className="absolute inset-0 size-full rounded-panel"
          src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
          title={title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
        />
      ) : (
        <button
          type="button"
          onClick={() => setPlaying(true)}
          aria-label={playLabel}
          className="group absolute inset-0 size-full cursor-pointer overflow-hidden rounded-panel focus-visible:outline-offset-4"
        >
          {poster.src ? (
            <img
              src={poster.src}
              width={poster.width}
              height={poster.height}
              alt=""
              loading="lazy"
              decoding="async"
              className="absolute inset-0 size-full object-cover transition-transform duration-700 ease-out-expo group-hover:scale-[1.02]"
            />
          ) : null}
          <span
            aria-hidden
            className="absolute bottom-4 left-4 grid size-12 place-items-center rounded-full bg-lens text-lens-ink transition-transform duration-300 ease-out-expo group-hover:scale-110 group-active:scale-95 md:bottom-5 md:left-5 md:size-14"
          >
            <PlayIcon weight="fill" className="size-5 translate-x-px" />
          </span>
        </button>
      )}
    </div>
  );
}
