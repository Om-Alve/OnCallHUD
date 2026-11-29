/**
 * The facts and links the page states, in one place. Every number here is from the project's
 * README, JUDGES.md or docs/architecture.md; do not round them up or add to them.
 */
const REPO = "https://github.com/Om-Alve/OnCallHUD";
const doc = (path: string) => `${REPO}/blob/main/${path}`;

export const content = {
  name: "OnCall HUD",
  tagline: "Fix production crashes from your glasses.",
  summary:
    "When your app breaks, a Claude agent writes a fix and tests it, and you approve it on your Even G2 with a two-second hold.",
  /** The hero's sentence: the summary, a little shorter. */
  heroSummary:
    "When your app breaks, a Claude agent writes and tests a fix, and you approve it on your Even G2 with a two-second hold.",
  author: { name: "Om Alve", github: "https://github.com/Om-Alve" },

  links: {
    repo: REPO,
    readme: `${REPO}#readme`,
    judges: doc("JUDGES.md"),
    architecture: doc("docs/architecture.md"),
    safetyModel: doc("docs/safety-model.md"),
    setup: doc("docs/setup.md"),
    running: doc("docs/running.md"),
    limits: doc("docs/limits.md"),
    privacy: doc("PRIVACY.md"),
    license: doc("LICENSE"),
    release: `${REPO}/blob/main/release/oncall-hud-0.2.3.ehpk`,
    hackathon: "https://dorahacks.io/hackathon/even-realities/",
    evenRealities: "https://www.evenrealities.com/smart-glasses",
  },

  films: {
    liveDemo: {
      id: "YsiW6j8bgGM",
      url: "https://youtu.be/YsiW6j8bgGM",
      title: "The live demo",
      length: "3 minutes",
      blurb:
        "A real crash, Sentry's alert, Claude's pull request, a voice tweak, and the merge on GitHub, on the Even Hub simulator.",
    },
    anime: {
      id: "a02BT1VoLOs",
      url: "https://youtu.be/a02BT1VoLOs",
      title: "The anime short",
      blurb: "A short film about getting paged a long way from your laptop.",
    },
  },

  /** The five steps of an incident, as the README tells them. */
  steps: [
    {
      title: "A request crashes your app",
      body: "Sentry picks up the error and the server opens an incident.",
    },
    {
      title: "Claude writes the fix",
      body: "The agent reads the stack trace and the repo, fixes the bug, adds a test, runs the suite and opens a draft PR.",
    },
    {
      title: "Your glasses show one card",
      body: "The card has the error rate, the cause, and the fix with its test results.",
    },
    {
      title: "You decide",
      body: "Accept with a 2-second hold, reject, or hold the ring and say what you want changed.",
    },
    {
      title: "The server merges and keeps watching",
      body: "It merges the commit that was tested, and it offers a rollback if the errors don't stop.",
    },
  ],

  /** Typical times from live runs against the real services (docs/architecture.md, Timings). */
  timings: [
    { value: "20-22 s", label: "from the crash to the fix on the lens" },
    { value: "7-9 s", label: "from releasing the hold to the merge on GitHub" },
    { value: "2 s", label: "hold to accept, with a 3-second undo" },
    { value: "13-14 s", label: "for the agent's run, the push and the draft PR" },
  ],

  /** Merges approved from G2 glasses; each commit message names the glasses. */
  mergedFromGlasses: [
    {
      service: "checkout-api",
      url: "https://github.com/Om-Alve/checkout-api-demo/commit/871d99209b46f1f693da1fc6b3d26e83bf0d1f7c",
    },
    {
      service: "inventory-api",
      url: "https://github.com/Om-Alve/inventory-api-demo/commit/35352f5812256e33bbf9f3d109b26b3227a7bc85",
    },
  ],

  safety: [
    {
      title: "The agent proposes and you decide",
      body: "It can read, search and edit the files of a checkout, run the tests and submit. It has no shell or network access, and all it can do is open draft PRs.",
    },
    {
      title: "No fix without green tests",
      body: "The agent can't submit a fix unless every test passed after its last edit.",
    },
    {
      title: "Nothing merges without your hold",
      body: "A merge takes a 2-second hold on paired glasses or a paired phone, and only the exact commit that was tested gets merged.",
    },
  ],

  safetyWarning:
    "The test run is not sandboxed, so only point the server at a repository whose main you trust.",
  /** What the simulator on this page is, said plainly. */
  simulatorNote:
    "This runs the project's own server and plugin code in your browser. The agent, GitHub, Slack, Notion and Sentry are scripted fakes, the same ones the tests use.",

  /** Runs with no accounts or API keys: every external service is faked locally. */
  quickstart: [
    "git clone https://github.com/Om-Alve/OnCallHUD && cd OnCallHUD",
    "pnpm install",
    "cp .env.example .env   # set OWNER_SECRET to: openssl rand -hex 32",
    "pnpm sim:e2e           # plays a whole incident on the Even Hub simulator",
  ],
  requirements:
    "You need Node 22.19 or later and pnpm 11.24.0, and no accounts or API keys, because every external service is faked locally.",

  status:
    "Version 0.2.3 is on Even Hub as a beta and has run on G2 glasses: a live crash in each of the two demo services, from a dark lens to the hold that merged the fix.",
  hackathonLine:
    "Built for the Even Realities Heads Up Hackathon, in the AI Assistants & Work track.",
} as const;
