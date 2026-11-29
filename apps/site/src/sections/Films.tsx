import { content } from "../content";
import { media } from "../media";
import { Container } from "../ui/Container";
import { Reveal } from "../ui/Reveal";
import { SectionHeading } from "../ui/SectionHeading";
import { TextLink } from "../ui/TextLink";
import { Filmstrip } from "./bottom/Filmstrip";
import { VideoPlayer } from "./bottom/VideoPlayer";

const { liveDemo, anime } = content.films;

export function Films() {
  return (
    <section id="films" aria-labelledby="films-title" className="py-20 md:py-28">
      <Container>
        <SectionHeading id="films-title" title="See it work, live and in anime" />

        <div className="mt-10 grid grid-cols-1 gap-x-8 md:mt-12 md:grid-cols-12 lg:gap-x-10">
          <Reveal className="md:col-span-7 md:col-start-1 md:row-start-1">
            <VideoPlayer
              videoId={liveDemo.id}
              poster={media.film.liveDemoPoster}
              title={liveDemo.title}
              playLabel="Play the live demo"
            />
          </Reveal>

          <FilmCaption
            className="mt-5 md:col-span-7 md:col-start-1 md:row-start-2 md:mt-6"
            title={liveDemo.title}
            length={liveDemo.length}
            blurb={liveDemo.blurb}
            href={liveDemo.url}
            linkLabel="Watch the live demo"
          />

          <Reveal
            className="mt-14 grid grid-rows-[auto_1fr] gap-2 md:col-span-5 md:col-start-8 md:row-start-1 md:mt-0"
            delay={0.1}
          >
            <VideoPlayer
              videoId={anime.id}
              poster={media.film.animePoster}
              title={anime.title}
              playLabel="Play the anime short"
            />
            <Filmstrip stills={media.film.animeStills} label="Stills from the anime short" />
          </Reveal>

          <FilmCaption
            className="mt-5 md:col-span-5 md:col-start-8 md:row-start-2 md:mt-6"
            title={anime.title}
            blurb={anime.blurb}
            href={anime.url}
            linkLabel="Watch the anime short"
            delay={0.1}
          />
        </div>
      </Container>
    </section>
  );
}

interface FilmCaptionProps {
  title: string;
  length?: string;
  blurb: string;
  href: string;
  linkLabel: string;
  className?: string;
  delay?: number;
}

function FilmCaption({
  title,
  length,
  blurb,
  href,
  linkLabel,
  className,
  delay,
}: FilmCaptionProps) {
  return (
    <Reveal className={className} delay={delay}>
      <h3 className="flex items-baseline gap-3 text-lg font-medium tracking-tight text-ink">
        {title}
        {length ? (
          <span className="font-mono text-[13px] font-normal text-ink-3">{length}</span>
        ) : null}
      </h3>
      <p className="mt-1.5 max-w-[52ch] leading-relaxed text-ink-2">{blurb}</p>
      <TextLink href={href} className="mt-3">
        {linkLabel}
      </TextLink>
    </Reveal>
  );
}
