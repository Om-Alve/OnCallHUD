import type { AlertFacts } from "./incident";

const SCHEMES = /^(?:file|app|webpack(?:-internal)?):\/{2,3}/;

/**
 * A frame path as the same build reports it on any host: no URL scheme, forward slashes, no
 * query or hash. The path is otherwise kept whole, because within one release every host runs
 * the same build, and a basename alone would merge two files that share a name.
 */
export function normalizeFramePath(file: string): string {
  return file
    .replace(/\\/g, "/")
    .replace(SCHEMES, "/")
    .replace(/[?#].*$/, "")
    .replace(/\/{2,}/g, "/");
}

/**
 * The key that decides which incident an alert belongs to. Two alerts share a key when they come
 * from the same service and release and throw in the same in-app function, so one fix will very
 * likely cover both. Without a release or an in-app frame there is no suspect to share, and the
 * key is the Sentry issue itself, so the alert is never grouped. Anonymous functions add the line,
 * since every closure in a file has the same name.
 */
export function groupKey(alert: AlertFacts): string {
  const frame = alert.stack?.find((f) => f.inApp);
  if (alert.release === undefined || frame === undefined) return `issue:${alert.issueId}`;
  const anonymous = frame.function === "<anonymous>" || frame.function === "?";
  const where = anonymous ? `${frame.function}:${frame.line}` : frame.function;
  return ["suspect", alert.service, alert.release, normalizeFramePath(frame.file), where].join("|");
}
