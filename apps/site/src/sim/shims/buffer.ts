// The incident service decodes a voice tweak's audio with the global `Buffer.from(base64,
// "base64")`. Browsers have no Buffer, so before the first voice tweak the simulation installs one
// that does only that, and only where no Buffer exists (never in Node).

interface BufferShim {
  from(value: string, encoding: "base64"): Uint8Array;
}

const shim: BufferShim = {
  from(value, encoding) {
    if (encoding !== "base64") throw new Error("The Buffer shim only decodes base64");
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  },
};

export function ensureBuffer(): void {
  const scope = globalThis as { Buffer?: unknown };
  if (scope.Buffer === undefined) scope.Buffer = shim;
}
