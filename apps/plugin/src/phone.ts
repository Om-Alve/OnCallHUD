/**
 * The plugin's page in the Even app on the phone. The lens has no keyboard, so the server's
 * address is typed here; afterwards the page says where the glasses are connected.
 */
export interface PhonePage {
  /** Shows the address form with `error` under it, and resolves with what the wearer submits. */
  askServer(error: string | null): Promise<string>;
  /** Shows `lines` in place of the form. `change`, when given, is what the "Change server" button
   * does. */
  showServer(lines: string[], change: (() => void) | null): void;
}

function element<T extends HTMLElement>(doc: Document, id: string): T {
  const found = doc.getElementById(id);
  if (found === null) throw new Error(`index.html has no #${id}`);
  return found as T;
}

export function phonePage(doc: Document): PhonePage {
  const status = element<HTMLDivElement>(doc, "status");
  const form = element<HTMLFormElement>(doc, "server-form");
  const input = element<HTMLInputElement>(doc, "server");
  const error = element<HTMLParagraphElement>(doc, "server-error");
  const changeButton = element<HTMLButtonElement>(doc, "change-server");
  let submit: ((typed: string) => void) | null = null;
  let change: (() => void) | null = null;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit?.(input.value);
  });
  changeButton.addEventListener("click", () => change?.());

  return {
    askServer(message) {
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
    showServer(lines, onChange) {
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
