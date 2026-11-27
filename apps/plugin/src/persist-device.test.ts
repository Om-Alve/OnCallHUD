import { describe, expect, it } from "vitest";
import {
  DEVICE_KEY,
  decodeDevice,
  encodeDevice,
  forgetDevice,
  forgetServer,
  readDevice,
  readServer,
  SERVER_KEY,
  SNAPSHOT_KEY,
  type StorageBridge,
  type StoredDevice,
  writeDevice,
  writeServer,
} from "./persist";

const SERVER = "https://hud.example.com";
const STORED: StoredDevice = {
  server: SERVER,
  token: "0123456789abcdef0123456789abcdef",
  device: { deviceId: "dev_0a1b2c3d4e5f", name: "Rahul's G2" },
};

function stores() {
  const bridged = new Map<string, string>();
  const web = new Map<string, string>();
  const bridge: StorageBridge = {
    getLocalStorage: async (key) => bridged.get(key) ?? "",
    setLocalStorage: async (key, value) => {
      bridged.set(key, value);
      return true;
    },
  };
  const webStorage = {
    getItem: (key: string) => web.get(key) ?? null,
    setItem: (key: string, value: string) => web.set(key, value) && undefined,
  };
  return { bridge, bridged, web, webStorage };
}

describe("the stored device token", () => {
  it("is not offered to another server", () => {
    expect(decodeDevice(encodeDevice(STORED), "http://127.0.0.1:8795")).toBeNull();
  });

  it("ignores a value that is not a token", () => {
    expect(decodeDevice(encodeDevice({ ...STORED, token: "short" }), SERVER)).toBeNull();
    expect(decodeDevice("{", SERVER)).toBeNull();
    expect(decodeDevice("", SERVER)).toBeNull();
  });

  it("is forgotten with the board it was allowed to see", async () => {
    const { bridge, bridged, web, webStorage } = stores();
    writeDevice(bridge, webStorage, STORED);
    web.set(SNAPSHOT_KEY, "a board");
    bridged.set(SNAPSHOT_KEY, "a board");
    forgetDevice(bridge, webStorage);
    await Promise.resolve();
    expect([web.get(DEVICE_KEY), web.get(SNAPSHOT_KEY)]).toEqual(["", ""]);
    expect([bridged.get(DEVICE_KEY), bridged.get(SNAPSHOT_KEY)]).toEqual(["", ""]);
    expect(await readDevice(bridge, webStorage, SERVER, 50)).toBeNull();
  });
});

describe("the server entered on the phone", () => {
  it("is read back in a later launch", async () => {
    const { bridge, webStorage } = stores();
    writeServer(bridge, webStorage, SERVER);
    expect(await readServer(bridge, webStorage, 50)).toBe(SERVER);
  });

  it("ignores a value that is not an origin", async () => {
    const { bridge, web, webStorage } = stores();
    web.set(SERVER_KEY, JSON.stringify({ v: 1, server: "https://hud.example.com/owner" }));
    expect(await readServer(bridge, webStorage, 50)).toBeNull();
    web.set(SERVER_KEY, "{");
    expect(await readServer(bridge, webStorage, 50)).toBeNull();
  });

  it("is forgotten with the token it issued", async () => {
    const { bridge, webStorage } = stores();
    writeServer(bridge, webStorage, SERVER);
    writeDevice(bridge, webStorage, STORED);
    forgetServer(bridge, webStorage);
    await Promise.resolve();
    expect(await readServer(bridge, webStorage, 50)).toBeNull();
    expect(await readDevice(bridge, webStorage, SERVER, 50)).toBeNull();
  });
});
