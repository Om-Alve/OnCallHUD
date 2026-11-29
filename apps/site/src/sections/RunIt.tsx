import { ArrowUpIcon } from "@phosphor-icons/react";
import { content } from "../content";
import { LensView, samplePages } from "../lens";
import { LinkButton } from "../ui/Button";
import { Container } from "../ui/Container";
import { Reveal } from "../ui/Reveal";
import { SectionHeading } from "../ui/SectionHeading";
import { TextLink } from "../ui/TextLink";
import { Terminal } from "./bottom/Terminal";

const { links } = content;

const docs = [
  { label: "View on GitHub", href: links.repo },
  { label: "For the judges", href: links.judges },
  { label: "Use it on your own project", href: links.setup },
  { label: "Limitations", href: links.limits },
  { label: "Download the plugin package", href: links.release },
];

export function RunIt() {
  return (
    <section id="run" aria-labelledby="run-title" className="pt-20 pb-16 md:pt-28 md:pb-20">
      <Container>
        <SectionHeading
          id="run-title"
          title="Run it yourself, no keys needed"
          lede={content.requirements}
        />

        <div className="mt-10 grid grid-cols-1 gap-x-10 gap-y-8 md:mt-12 md:grid-cols-12">
          <Reveal className="min-w-0 md:col-span-8" delay={0.06}>
            <Terminal lines={content.quickstart} label="Terminal" />
          </Reveal>
          <Reveal className="md:col-span-4 md:pt-1 lg:pl-4" delay={0.12}>
            <ul className="flex flex-col gap-3.5">
              {docs.map((d) => (
                <li key={d.label}>
                  <TextLink href={d.href}>{d.label}</TextLink>
                </li>
              ))}
            </ul>
          </Reveal>
        </div>

        <Reveal className="mt-20 overflow-hidden rounded-panel bg-black ring-1 ring-line md:mt-28">
          <div className="grid grid-cols-1 items-center gap-10 p-6 sm:p-10 md:grid-cols-12 md:gap-12 lg:p-14">
            <div className="md:col-span-6">
              <h3 className="text-balance text-3xl font-semibold leading-[1.05] tracking-tighter text-ink sm:text-4xl lg:text-5xl">
                Or crash it right here, in your browser
              </h3>
              <p className="mt-5 max-w-[48ch] leading-relaxed text-ink-2 md:text-lg">
                {content.simulatorNote}
              </p>
              <LinkButton href="#demo" size="lg" className="mt-8">
                Try the live demo
                <ArrowUpIcon aria-hidden weight="bold" className="size-4" />
              </LinkButton>
            </div>
            <div className="md:col-span-6">
              <LensView page={samplePages.cockpit} className="mx-auto max-w-[576px]" />
            </div>
          </div>
        </Reveal>
      </Container>
    </section>
  );
}
