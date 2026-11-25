import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** oncall-hud/.env, the file every package script loads. */
export const ENV_FILE = fileURLToPath(new URL("../../../.env", import.meta.url));

/** Sets or replaces each KEY=value line, leaving every other line of the file as it was. */
export function writeEnvValues(file: string, values: Record<string, string>): void {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  if (lines.at(-1) === "") lines.pop();
  for (const [key, value] of Object.entries(values)) {
    const index = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (index >= 0) lines[index] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
}

export function readEnvValue(file: string, key: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((entry) => entry.startsWith(`${key}=`));
  return line?.slice(key.length + 1).trim() || undefined;
}
