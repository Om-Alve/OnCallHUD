import { content } from "../content";
import { media } from "../media";
import { Container } from "../ui/Container";

const { links } = content;

const footerLinks = [
  { label: "View on GitHub", href: links.repo },
  { label: "For the judges", href: links.judges },
  { label: "Privacy", href: links.privacy },
  { label: "MIT license", href: links.license },
  { label: "Even G2", href: links.evenRealities },
];

const quiet =
  "rounded-[2px] text-ink-2 underline-offset-4 transition-colors duration-200 hover:text-ink hover:underline active:opacity-70";

export function Footer() {
  const mark = media.brand.mark;
  return (
    <footer className="border-t border-line">
      <Container className="py-10 text-sm md:py-12">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 self-start rounded-[2px] text-base font-medium tracking-tight text-ink md:self-auto"
          >
            <span className="size-7 shrink-0 overflow-hidden rounded-[6px] bg-black">
              {mark.src ? (
                <img
                  src={mark.src}
                  width={mark.width}
                  height={mark.height}
                  alt=""
                  className="size-full [image-rendering:pixelated]"
                />
              ) : null}
            </span>
            {content.name}
          </a>
          <nav aria-label="Footer">
            <ul className="flex flex-wrap gap-x-6 gap-y-2">
              {footerLinks.map((l) => (
                <li key={l.label}>
                  <a href={l.href} target="_blank" rel="noreferrer" className={quiet}>
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>

        <div className="mt-8 flex flex-col gap-2 border-t border-line pt-6 text-[13px] text-ink-3 md:flex-row md:items-baseline md:justify-between md:gap-10">
          <p className="max-w-[60ch] lg:max-w-none">
            <a href={links.hackathon} target="_blank" rel="noreferrer" className={quiet}>
              {content.hackathonLine}
            </a>{" "}
            The images of the Even G2 and the R1 ring are Even Realities' own.
          </p>
          <p className="shrink-0">
            By{" "}
            <a href={content.author.github} target="_blank" rel="noreferrer" className={quiet}>
              {content.author.name}
            </a>
          </p>
        </div>
      </Container>
    </footer>
  );
}
