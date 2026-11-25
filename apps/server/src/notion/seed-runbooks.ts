export interface RunbookSeed {
  title: string;
  service: string;
  severity: "P1" | "P2";
  signatures: string[];
  whenToUse: string;
  steps: string[];
  escalation: string;
}

export const RUNBOOK_SEEDS: RunbookSeed[] = [
  {
    title: "Null Cart Guard",
    service: "checkout-api",
    severity: "P1",
    signatures: [
      "Cannot read properties of undefined",
      "TypeError",
      "price",
      "cart items undefined",
      "null cart item",
      "empty cart",
    ],
    whenToUse:
      "checkout-api returns 500 on POST /checkout with a TypeError while reading a field of a cart item, usually right after a release that changed how carts are built or how promotions are applied.",
    steps: [
      "Confirm the spike started with the latest checkout-api release: compare the Sentry issue's first-seen time with the deploy time and note the release tag.",
      "Open a failing event in Sentry and inspect the cart payload: is items missing, empty, or holding a null entry?",
      "Guard the handler: reject a cart without valid items with 400 and a clear error code instead of dereferencing it.",
      "Add a regression test that posts an empty cart and a cart with a null item and expects 400.",
      "Ship the fix through the normal pipeline and watch the checkout-api error rate in Sentry for 15 minutes until it is back at baseline.",
    ],
    escalation:
      "If the error rate has not dropped 10 minutes after the fix is live, roll back to the previous release and page the checkout owner.",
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
