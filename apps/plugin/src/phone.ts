/**
 * The plugin's page in the Even app on the phone. The lens has no keyboard, so the server's
 * address is typed here; afterwards the page says where the glasses are connected.
 */
export interface PhonePage {
  /** Shows the address form with `error` under it, and resolves with what the wearer submits. */
  askServer(error: string | null): Promise<string>;
  /**
   * Shows `lines` in place of the form. `change`, when given, is what the "Change server" button
   * does. `code` is the pairing code the lens shows, here too so that it can be copied.
   */
  showServer(lines: string[], change: (() => void) | null, code?: string | null): void;
}

function element<T extends HTMLElement>(doc: Document, id: string): T {
  const found = doc.getElementById(id);
  if (found === null) throw new Error(`index.html has no #${id}`);
  return found as T;
}

/** Puts `text` on the clipboard, or rejects where the WebView does not allow it. */
async function toClipboard(text: string): Promise<void> {
  if (navigator.clipboard === undefined) throw new Error("no clipboard");
  await navigator.clipboard.writeText(text);
}

export function phonePage(
  doc: Document,
  copy: (text: string) => Promise<void> = toClipboard,
): PhonePage {
  const status = element<HTMLDivElement>(doc, "status");
  const form = element<HTMLFormElement>(doc, "server-form");
  const input = element<HTMLInputElement>(doc, "server");
  const error = element<HTMLParagraphElement>(doc, "server-error");
  const changeButton = element<HTMLButtonElement>(doc, "change-server");
  const pairing = element<HTMLDivElement>(doc, "pairing");
  const pairingCode = element<HTMLOutputElement>(doc, "pairing-code");
  const copyButton = element<HTMLButtonElement>(doc, "copy-code");
  let submit: ((typed: string) => void) | null = null;
  let change: (() => void) | null = null;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit?.(input.value);
  });
  changeButton.addEventListener("click", () => change?.());
  copyButton.addEventListener("click", () => {
    const code = pairingCode.textContent ?? "";
    copy(code).then(
      () => {
        copyButton.textContent = "Copied";
      },
      () => {
        // The code is on the page to select by hand.
        copyButton.textContent = "Select the code to copy it";
      },
    );
  });

  return {
    askServer(message) {
      pairing.hidden = true;
      status.replaceChildren();
      changeButton.hidden = true;
      change = null;
      error.textContent = message ?? "";
      form.hidden = false;
      return new Promise((resolve) => {
        submit = (typed) => {
          submit = null;
          resolve(typed);
        };
      });
    },
    showServer(lines, onChange, code = null) {
      pairing.hidden = code === null;
      if (code !== pairingCode.textContent) copyButton.textContent = "Copy code";
      pairingCode.textContent = code ?? "";
      form.hidden = true;
      submit = null;
      status.replaceChildren(
        ...lines.map((line) => {
          const p = doc.createElement("p");
          p.textContent = line;
          return p;
        }),
      );
      change = onChange;
      changeButton.hidden = onChange === null;
    },
  };
}
