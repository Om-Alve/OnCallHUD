import { describe, expect, it } from "vitest";
import { phonePage } from "./phone";

/** The parts of an element the page touches, with its listeners callable from the test. */
function fakeElement() {
  const listeners = new Map<string, (event: { preventDefault(): void }) => void>();
  return {
    hidden: true,
    value: "",
    textContent: "",
    children: [] as { textContent: string }[],
    addEventListener(type: string, listener: (event: { preventDefault(): void }) => void) {
      listeners.set(type, listener);
    },
    replaceChildren(...children: { textContent: string }[]) {
      this.children = children;
    },
    fire(type: string) {
      listeners.get(type)?.({ preventDefault() {} });
    },
  };
}

function page() {
  const elements = {
    status: fakeElement(),
    "server-form": fakeElement(),
    server: fakeElement(),
    "server-error": fakeElement(),
    "change-server": fakeElement(),
    pairing: fakeElement(),
    "pairing-code": fakeElement(),
    "copy-code": fakeElement(),
  };
  const copied: string[] = [];
  const doc = {
    getElementById: (id: string) => elements[id as keyof typeof elements] ?? null,
    createElement: () => ({ textContent: "" }),
  };
  const copy = async (text: string) => {
    if (text === "") throw new Error("nothing to copy");
    copied.push(text);
  };
  return { phone: phonePage(doc as unknown as Document, copy), elements, copied };
}

describe("the phone page", () => {
  it("shows the form with its error and resolves with what is submitted, once", async () => {
    const { phone, elements } = page();
    const asked = phone.askServer("That is not a valid address.");
    expect(elements["server-form"].hidden).toBe(false);
    expect(elements["change-server"].hidden).toBe(true);
    expect(elements["server-error"].textContent).toBe("That is not a valid address.");
    elements.server.value = "my-mac.tail1234.ts.net";
    elements["server-form"].fire("submit");
    elements.server.value = "a second submit";
    elements["server-form"].fire("submit");
    expect(await asked).toBe("my-mac.tail1234.ts.net");
  });

  it("replaces the form with the status and offers to change the server", () => {
    const { phone, elements } = page();
    void phone.askServer(null);
    let changes = 0;
    phone.showServer(["Paired with https://my-mac.tail1234.ts.net as Rahul's G2."], () => {
      changes += 1;
    });
    expect(elements["server-form"].hidden).toBe(true);
    expect(elements.status.children.map((p) => p.textContent)).toEqual([
      "Paired with https://my-mac.tail1234.ts.net as Rahul's G2.",
    ]);
    expect(elements["change-server"].hidden).toBe(false);
    elements["change-server"].fire("click");
    expect(changes).toBe(1);
  });

  it("shows the pairing code the lens shows and copies it", async () => {
    const { phone, elements, copied } = page();
    phone.showServer(["Pairing with https://my-mac.tail1234.ts.net."], null, "GZJG-YYQN");
    expect(elements.pairing.hidden).toBe(false);
    expect(elements["pairing-code"].textContent).toBe("GZJG-YYQN");
    elements["copy-code"].fire("click");
    await Promise.resolve();
    await Promise.resolve();
    expect(copied).toEqual(["GZJG-YYQN"]);
    expect(elements["copy-code"].textContent).toBe("Copied");

    phone.showServer(["Paired with https://my-mac.tail1234.ts.net as Om's G2."], null);
    expect(elements.pairing.hidden).toBe(true);
    expect(elements["pairing-code"].textContent).toBe("");
  });

  it("offers no change for a build packed for one server", () => {
    const { phone, elements } = page();
    phone.showServer(["Paired with http://localhost:8787 as Sim G2."], null);
    expect(elements["change-server"].hidden).toBe(true);
    elements["change-server"].fire("click");
  });
});
