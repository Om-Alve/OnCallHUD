export interface RunbookSeed {
  title: string;
  service: string;
  severity: "P1" | "P2";
  signatures: string[];
  /** What the service is and how it works, for a runbook that covers one service's crashes. */
  about?: string;
  whenToUse: string;
  steps: string[];
  escalation: string;
}

export const RUNBOOK_SEEDS: RunbookSeed[] = [
  {
    title: "Checkout Crash Triage",
    service: "checkout-api",
    severity: "P1",
    signatures: [
      "TypeError",
      "RangeError",
      "ReferenceError",
      "Cannot read properties of undefined",
      "Cannot read properties of null",
      "is not a function",
      "unhandled exception",
      "500 Internal Server Error",
    ],
    about:
      "checkout-api is the cart and checkout pricing service. It keeps carts in memory, with prices in integer cents. POST /carts creates a cart, the /carts/:id/items routes add and change its lines, and POST /checkout prices it: the subtotal, the promotion, the discount code, shipping, then tax. The routes are in src/app.ts, the cart store in src/carts.ts, the pricing in src/checkout.ts and the request checks in src/validation.ts.",
    whenToUse:
      "checkout-api answers 500 and Sentry reports an unhandled exception from its own code. Use this for any crash that has no runbook of its own.",
    steps: [
      "Check whether the errors began with a release: compare the Sentry issue's first-seen time with the last deploy.",
      "Read the stack trace from the innermost frame in our code outwards, and note what the failing line assumes about its values.",
      "Find where the bad value comes from: follow it back to the caller, the request check or the stored data that produced it.",
      "Read the last commits that touched those lines to see what changed.",
      "Reproduce the failure in a test before changing any code.",
      "Fix the cause where the bad value is produced, then confirm that the new test and the whole suite pass.",
      "Watch the checkout-api error rate in Sentry for 15 minutes after the fix ships.",
    ],
    escalation:
      "If the cause is outside this repository, or the fix would change what customers are charged, stop and page the checkout owner.",
  },
  {
    title: "Payment Gateway Timeouts",
    service: "payments-api",
    severity: "P1",
    signatures: [
      "upstream connect error",
      "payment gateway",
      "504",
      "Gateway Timeout",
      "ETIMEDOUT",
      "authorization timed out",
    ],
    whenToUse:
      "Card authorizations fail or hang, and payments-api logs 504s or upstream connect errors from the payment provider.",
    steps: [
      "Check the provider's status page and our gateway latency dashboard to tell a provider incident from a fault on our side.",
      "Confirm the client timeout budget: 8 s per authorization with a single retry that reuses the same idempotency key.",
      "If the provider is degraded, turn on the queued-authorization fallback so orders are accepted and charged once the provider recovers.",
      "Search the last hour for duplicate idempotency keys to make sure no customer was charged twice.",
      "Post a status update for checkout and refresh it every 30 minutes until p95 authorization latency is under 2 s.",
    ],
    escalation:
      "If the provider confirms an outage longer than 30 minutes, page the payments lead to decide on switching to the secondary processor.",
  },
  {
    title: "Database Connection Pool Exhaustion",
    service: "checkout-api",
    severity: "P1",
    signatures: [
      "too many connections",
      "connection pool exhausted",
      "timeout acquiring a connection",
      "remaining connection slots are reserved",
      "KnexTimeoutError",
    ],
    whenToUse:
      "Requests queue and time out while the database itself looks healthy, and the service logs pool or connection-slot errors.",
    steps: [
      "Confirm the pool is the bottleneck: compare active connections with the pool size and with the database's max_connections.",
      "Find what holds the connections: list long-running queries and sessions idle in transaction in pg_stat_activity.",
      "Terminate sessions idle in transaction for more than 5 minutes; if a new query path shipped with the last release, roll it back.",
      "Never raise the pool size beyond what max_connections allows across all replicas; scale replicas down first if needed.",
      "Watch connection-acquire latency and the 5xx rate for 15 minutes before closing.",
    ],
    escalation:
      "If connections stay saturated after the rollback, page the database on-call before changing any database parameters.",
  },
  {
    title: "Auth Token Expiry",
    service: "auth-api",
    severity: "P2",
    signatures: [
      "401 Unauthorized",
      "jwt expired",
      "TokenExpiredError",
      "invalid signature",
      "JWKS",
      "clock skew",
    ],
    whenToUse:
      "Signed-in users are suddenly logged out or API calls fail with 401 across several services at once.",
    steps: [
      "Sample failing requests and decode the token header and exp claim to tell expired tokens from bad signatures.",
      "If signatures fail, confirm the signing key rotation finished and that every service fetched the new JWKS; restart services holding a stale key cache.",
      "If tokens expire early, check clock skew on the issuing hosts against NTP and allow at most 60 s of leeway.",
      "Sign in with the test account on web and mobile and confirm a refresh token still renews the session.",
      "Watch the auth-api 401 rate return to baseline before closing.",
    ],
    escalation:
      "If a signing key may have leaked, stop and page security; do not rotate keys again without them.",
  },
  {
    title: "Worker Queue Backlog",
    service: "worker",
    severity: "P2",
    signatures: [
      "queue depth",
      "consumer lag",
      "job timeout",
      "visibility timeout",
      "dead letter",
      "backlog",
    ],
    whenToUse:
      "Emails, receipts or webhooks arrive late, and the oldest message in the job queue keeps getting older.",
    steps: [
      "Check queue depth and the age of the oldest message to size the backlog.",
      "Look for a poison message: one job failing and retrying in a loop. Move it to the dead-letter queue.",
      "If jobs are healthy but slow, scale workers out while keeping total concurrency within the database connection budget.",
      "Confirm the job handlers are idempotent, then replay dead-lettered jobs in batches of 100.",
      "Watch the oldest-message age fall below 1 minute before closing.",
    ],
    escalation:
      "If the backlog keeps growing with workers scaled out, page the owner of the job type that dominates the queue.",
  },
];
