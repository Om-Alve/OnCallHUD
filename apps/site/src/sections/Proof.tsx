import { content } from "../content";
import { LensView, samplePages } from "../lens";
import { media } from "../media";
import { Container } from "../ui/Container";
import { Reveal } from "../ui/Reveal";
import { SectionHeading } from "../ui/SectionHeading";
import { TextLink } from "../ui/TextLink";
import { CommitLink } from "./bottom/CommitLink";
import { Figure, splitTiming } from "./bottom/Figure";

const [toFix, toMerge, hold, agentRun] = content.timings;
const ring = media.even.r1Ring;
// The X-ray of the G2's display module: dark like the page, so it sits in a panel without glare.
const module = media.even.displayModule;

export function Proof() {
  const giant = splitTiming(toFix.value);
  return (
    <section id="proof" aria-labelledby="proof-title" className="py-20 md:py-28">
      <Container>
        <SectionHeading
          id="proof-title"
          title="Timed on live runs, merged on real glasses"
          lede={
            <>
              These times are typical of live runs against the real services, and the architecture
              doc says{" "}
              <TextLink href={content.links.architecture} plain>
                how they were measured
              </TextLink>
              .
            </>
          }
        />

        <Reveal className="mt-10 md:mt-14">
          <div className="grid grid-cols-1 gap-x-10 gap-y-8 border-t border-line pt-8 md:grid-cols-12 md:items-end md:pt-10">
            <p className="font-mono text-[clamp(5.5rem,16vw,15.5rem)] font-medium leading-[0.8] tracking-[-0.06em] text-ink tabular-nums md:col-span-8 lg:col-span-9">
              {giant.amount}
              <span className="ml-[0.08em] text-[0.32em] font-normal tracking-normal text-ink-3">
                {giant.unit}
              </span>
            </p>
            <div className="md:col-span-4 md:pb-2 lg:col-span-3">
              <p className="text-balance text-xl leading-snug text-ink md:text-2xl">
                {toFix.label.charAt(0).toUpperCase()}
                {toFix.label.slice(1)}
              </p>
              <Figure
                value={agentRun.value}
                label={agentRun.label}
                size="sm"
                className="mt-6 border-t border-line pt-5"
              />
            </div>
          </div>
        </Reveal>

        <div className="mt-10 grid grid-cols-1 gap-px border-y border-line bg-line md:mt-14 md:grid-cols-12">
          <Reveal className="relative flex min-h-[22rem] flex-col justify-between bg-ground py-8 md:col-span-5 md:py-10 md:pr-10">
            <Figure value={hold.value} label={hold.label} className="relative z-[1]" />
            <div
              className="mt-6 w-44 self-end md:-mb-2 md:w-[52%]"
              style={{ aspectRatio: `${ring.width} / ${ring.height}` }}
            >
              {ring.src ? (
                <img
                  src={ring.src}
                  width={ring.width}
                  height={ring.height}
                  alt={ring.alt}
                  loading="lazy"
                  decoding="async"
                  className="size-full object-contain drop-shadow-[0_24px_30px_rgba(0,0,0,0.65)]"
                />
              ) : null}
            </div>
          </Reveal>

          <Reveal
            className="flex flex-col gap-8 bg-ground py-8 md:col-span-7 md:py-10 md:pl-10"
            delay={0.08}
          >
            <Figure value={toMerge.value} label={toMerge.label} inline />
            <figure className="m-0 w-full max-w-[512px]">
              <div className="rounded-panel bg-black p-3 ring-1 ring-line md:p-5">
                <LensView page={samplePages.resolved} />
              </div>
              <figcaption className="mt-3 text-[13px] text-ink-3">
                The lens after the merge, drawn by the plugin's own code
              </figcaption>
            </figure>
          </Reveal>
        </div>

        <div className="mt-16 grid grid-cols-1 gap-x-10 gap-y-10 md:mt-20 md:grid-cols-12 md:items-center">
          <Reveal className="md:col-span-7 lg:col-span-8">
            <h3 className="text-2xl font-semibold tracking-tight text-ink md:text-3xl">
              Merged from the glasses
            </h3>
            <p className="mt-4 max-w-[58ch] leading-relaxed text-ink-2 md:text-lg">
              {content.status} Each merge commit on GitHub names the glasses that approved it.
            </p>
            <ul className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
              {content.mergedFromGlasses.map((merge) => (
                <li key={merge.service}>
                  <CommitLink service={merge.service} url={merge.url} />
                </li>
              ))}
            </ul>
          </Reveal>

          {module ? (
            <Reveal className="md:col-span-5 lg:col-span-4" delay={0.1}>
              <div
                className="overflow-hidden rounded-panel bg-black ring-1 ring-line"
                style={{ aspectRatio: `${module.width} / ${module.height}` }}
              >
                {module.src ? (
                  <img
                    src={module.src}
                    width={module.width}
                    height={module.height}
                    alt={module.alt}
                    loading="lazy"
                    decoding="async"
                    className="size-full object-cover"
                  />
                ) : null}
              </div>
            </Reveal>
          ) : null}
        </div>
      </Container>
    </section>
  );
}
