// node:fs in the browser bundle. The only file the simulation reads is the recorded Sentry alert,
// which `loadFixtureAlert` in apps/server/src/sentry.ts reads by its URL; it is bundled as text.
// Nothing writes: the state store is in memory and the fake repository has no file.
import fixture from "../../../../server/fixtures/sentry-event-alert.json?raw";

const FIXTURE_NAME = "sentry-event-alert";

export function readFileSync(path: string | URL): string {
  if (String(path).includes(FIXTURE_NAME)) return fixture;
  throw Object.assign(new Error(`ENOENT: no file system in the browser, open '${String(path)}'`), {
    code: "ENOENT",
  });
}

function noWrites(name: string): never {
  throw new Error(`${name} is not available in the browser`);
}

export function writeFileSync(): never {
  return noWrites("writeFileSync");
}

export function mkdirSync(): never {
  return noWrites("mkdirSync");
}

export function renameSync(): never {
  return noWrites("renameSync");
}
