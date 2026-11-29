import { GithubLogoIcon, ListIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import { content } from "../content";
import { media } from "../media";
import { buttonClass, LinkButton } from "../ui/Button";
import { Container } from "../ui/Container";
import { cn } from "../ui/cn";

const links = [
  { href: "#demo", label: "Demo" },
  { href: "#how", label: "How it works" },
  { href: "#films", label: "Films" },
  { href: "#safety", label: "Safety" },
  { href: "#run", label: "Run it" },
] as const;

const linkClass =
  "rounded-control px-3 py-2 text-sm text-ink-2 transition-colors duration-200 " +
  "hover:bg-surface-2 hover:text-ink active:bg-surface";

export function Nav() {
  const sentinel = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setScrolled(!entry.isIntersecting);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      menuButton.current?.focus();
    };
    const wide = window.matchMedia("(min-width: 1024px)");
    const onWide = () => wide.matches && setOpen(false);
    const outside = (event: PointerEvent) => {
      if (!header.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", outside);
    wide.addEventListener("change", onWide);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", outside);
      wide.removeEventListener("change", onWide);
    };
  }, [open]);

  const solid = scrolled || open;

  return (
    <>
      {/* Anchored sections land below the bar instead of under it. */}
      <style>{"html{scroll-padding-top:5rem}"}</style>
      <div
        ref={sentinel}
        aria-hidden
        className="pointer-events-none absolute top-0 left-0 h-6 w-px"
      />
      <a
        href="#top"
        className={cn(
          buttonClass("primary", "md"),
          "fixed top-3 left-3 z-[60] -translate-y-20 focus-visible:translate-y-0",
        )}
      >
        Skip to content
      </a>
      <header ref={header} className="sticky top-0 z-50">
        {/* Over the hero's art, a soft fall of ground keeps the bar readable without drawing a bar. */}
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-ground/85 via-ground/45 to-transparent transition-opacity duration-300",
            solid ? "opacity-0" : "opacity-100",
          )}
        />
        <div
          aria-hidden
          className={cn(
            "absolute inset-0 border-b border-line bg-ground transition-opacity duration-300",
            solid ? "opacity-100" : "opacity-0",
          )}
        />
        <Container className="relative flex h-16 items-center gap-6 md:h-[72px] lg:grid lg:grid-cols-[1fr_auto_1fr]">
          <a
            href="#top"
            className="-mx-1.5 flex shrink-0 items-center gap-2.5 justify-self-start rounded-control px-1.5 py-1"
          >
            {media.brand.mark.src ? (
              <img
                src={media.brand.mark.src}
                width={22}
                height={22}
                alt=""
                className="size-[22px]"
              />
            ) : (
              <span className="size-[22px]" />
            )}
            <span className="text-[15px] font-semibold tracking-tight text-ink">
              {content.name}
            </span>
          </a>

          <nav aria-label="Sections" className="hidden lg:block">
            <ul className="flex items-center gap-1">
              {links.map((link) => (
                <li key={link.href}>
                  <a href={link.href} className={linkClass}>
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <div className="ml-auto flex items-center gap-2 lg:justify-self-end">
            <LinkButton href={content.links.repo} variant="quiet" className="max-md:hidden">
              <GithubLogoIcon size={18} aria-hidden />
              View on GitHub
            </LinkButton>
            <LinkButton href="#demo" onClick={() => setOpen(false)}>
              Try the live demo
            </LinkButton>
            <button
              ref={menuButton}
              type="button"
              aria-expanded={open}
              aria-controls={menuId}
              aria-label={open ? "Close menu" : "Open menu"}
              onClick={() => setOpen((o) => !o)}
              className={cn(buttonClass("quiet", "md"), "-mr-2 w-10 px-0! lg:hidden")}
            >
              {open ? <XIcon size={20} aria-hidden /> : <ListIcon size={20} aria-hidden />}
            </button>
          </div>
        </Container>

        <div
          id={menuId}
          hidden={!open}
          className="absolute inset-x-0 top-full border-b border-line bg-ground lg:hidden"
        >
          <Container className="pt-2 pb-5">
            <nav aria-label="Sections">
              <ul className="flex flex-col">
                {links.map((link) => (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      onClick={() => setOpen(false)}
                      className="-mx-3 flex h-12 items-center rounded-control px-3 text-base text-ink-2 hover:bg-surface-2 hover:text-ink active:bg-surface"
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
                <li className="mt-2 border-t border-line pt-2 md:hidden">
                  <a
                    href={content.links.repo}
                    target="_blank"
                    rel="noreferrer"
                    className="-mx-3 flex h-12 items-center gap-2.5 rounded-control px-3 text-base text-ink-2 hover:bg-surface-2 hover:text-ink active:bg-surface"
                  >
                    <GithubLogoIcon size={18} aria-hidden />
                    View on GitHub
                  </a>
                </li>
              </ul>
            </nav>
          </Container>
        </div>
      </header>
    </>
  );
}
