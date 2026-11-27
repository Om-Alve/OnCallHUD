import { describe, expect, it } from "vitest";
import {
  DEVICE_KEY,
  decodeDevice,
  encodeDevice,
  forgetDevice,
  readDevice,
  SNAPSHOT_KEY,
  type StorageBridge,
  type StoredDevice,
  writeDevice,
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
  it("reads back what was written, from either store", async () => {
    const { bridge, bridged, web, webStorage } = stores();
    writeDevice(bridge, webStorage, STORED);
    await Promise.resolve();
    expect(await readDevice(bridge, webStorage, SERVER, 50)).toEqual(STORED);
    web.clear();
    expect(await readDevice(bridge, webStorage, SERVER, 50)).toEqual(STORED);
    bridged.clear();
    expect(await readDevice(bridge, webStorage, SERVER, 50)).toBeNull();
  });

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
