import { ArrowUpRightIcon } from "@phosphor-icons/react";

interface CommitLinkProps {
  /** The service, such as "checkout-api". */
  service: string;
  /** The commit's URL on GitHub: https://github.com/<owner>/<repo>/commit/<sha>. */
  url: string;
}

/** A merge commit on GitHub, shown as its repository and short sha, read straight from its URL. */
export function CommitLink({ service, url }: CommitLinkProps) {
  const [, repo = "", sha = ""] =
    /github\.com\/([^/]+\/[^/]+)\/commit\/([0-9a-f]+)/.exec(url) ?? [];
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="group flex h-full flex-col gap-5 rounded-panel border border-line bg-surface p-5 transition-[background-color,border-color,transform] duration-200 ease-out-expo hover:border-line-strong hover:bg-surface-2 active:scale-[0.99]"
    >
      <span className="flex items-start justify-between gap-4">
        <span className="min-w-0 font-mono text-[13px] [overflow-wrap:anywhere] text-ink-3">
          {repo}
        </span>
        <ArrowUpRightIcon
          aria-hidden
          weight="bold"
          className="size-4 shrink-0 text-ink-3 transition-[transform,color] duration-200 ease-out-expo group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-lens"
        />
      </span>
      <span className="font-mono text-3xl font-medium tracking-tight text-ink">
        {sha.slice(0, 7)}
      </span>
      <span className="text-[15px] text-ink-2 underline decoration-line-strong underline-offset-4 transition-colors group-hover:text-ink group-hover:decoration-lens">
        {service}: the merge commit on GitHub
      </span>
    </a>
  );
}
