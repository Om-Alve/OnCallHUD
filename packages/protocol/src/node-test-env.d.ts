// The protocol package runs in a WebView and has no @types/node; tests only need these builtins.
declare module "node:zlib" {
  export function inflateSync(data: Uint8Array): Uint8Array;
}

declare module "node:fs" {
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function writeFileSync(path: string, data: Uint8Array | string): void;
}

interface ImportMeta {
  readonly dirname: string;
}

declare const process: { env: Record<string, string | undefined> };
