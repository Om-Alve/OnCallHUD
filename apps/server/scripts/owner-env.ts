import { ENV_FILE, readEnvValue } from "./env-file";

/**
 * The owner secret and the server to reach, for the owner's scripts. Only OWNER_SECRET and PORT
 * are read from oncall-hud/.env (the environment wins), so no other credential enters the process.
 */
export function ownerTarget(server: string | undefined): { server: string; ownerSecret: string } {
  const ownerSecret = process.env.OWNER_SECRET || readEnvValue(ENV_FILE, "OWNER_SECRET");
  if (!ownerSecret) {
    console.error("OWNER_SECRET is not set, in the environment or in oncall-hud/.env.");
    process.exit(1);
  }
  const port = process.env.PORT || readEnvValue(ENV_FILE, "PORT") || "8787";
  return { server: server ?? `http://localhost:${port}`, ownerSecret };
}
