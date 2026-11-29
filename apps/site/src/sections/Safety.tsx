import { WarningIcon } from "@phosphor-icons/react";
import { content } from "../content";
import { Container } from "../ui/Container";
import { Reveal } from "../ui/Reveal";
import { SectionHeading } from "../ui/SectionHeading";
import { TextLink } from "../ui/TextLink";

export function Safety() {
  return (
    <section id="safety" aria-labelledby="safety-title" className="py-20 md:py-28">
      <Container>
        <SectionHeading id="safety-title" title="Three rules the server holds to" />

        <ol className="mt-10 border-b border-line md:mt-12">
          {content.safety.map((rule, i) => (
            <li key={rule.title} className="border-t border-line">
              <Reveal
                delay={i * 0.06}
                className="grid grid-cols-1 gap-x-10 gap-y-3 py-7 md:grid-cols-12 md:py-9"
              >
                <h3 className="text-balance text-2xl font-medium leading-[1.15] tracking-tight text-ink md:col-span-7 md:text-3xl lg:text-[2.5rem] lg:tracking-tighter">
                  {rule.title}
                </h3>
                <p className="max-w-[48ch] leading-relaxed text-ink-2 md:col-span-5 md:pt-1.5 md:text-lg">
                  {rule.body}
                </p>
              </Reveal>
            </li>
          ))}
        </ol>

        <Reveal className="mt-8 grid grid-cols-1 gap-x-10 gap-y-5 md:mt-10 md:grid-cols-12 md:items-baseline">
          <p role="note" className="flex gap-3 text-ink md:col-span-7 md:text-lg">
            <WarningIcon
              aria-label="Warning"
              weight="bold"
              className="mt-[0.3em] size-[1.05em] shrink-0 text-alert"
            />
            <span className="max-w-[46ch] leading-relaxed">{content.safetyWarning}</span>
          </p>
          <div className="md:col-span-5">
            <TextLink href={content.links.safetyModel}>Read the safety model</TextLink>
          </div>
        </Reveal>
      </Container>
    </section>
  );
}
