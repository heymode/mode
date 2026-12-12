import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADB_MISSING, adbCandidates } from "../src/adb.js";
import { createServer } from "../src/server.js";

describe("the MCP server", () => {
  const client = new Client({ name: "test", version: "0" });

  beforeAll(async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createServer().connect(a), client.connect(b)]);
  });
  afterAll(() => client.close());

  it("offers the thirteen tools, each described for a model", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["current_app", "devices", "list_apps", "long_press", "open_app", "press", "screen", "screenshot", "scroll", "swipe", "tap", "type", "wait_for"].sort(),
    );
    for (const t of tools) {
      expect(t.description!.length, t.name).toBeGreaterThan(60);
      if (t.name !== "devices") expect(Object.keys(t.inputSchema.properties ?? {}), t.name).toContain("device");
    }
  });

  it("marks the tools that only look as read-only", async () => {
    const { tools } = await client.listTools();
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort();
    expect(readOnly).toEqual(["current_app", "devices", "list_apps", "screen", "screenshot", "wait_for"]);
  });

  it("gives instructions for the loop and for safety", () => {
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toMatch(/screen/);
    expect(instructions).toMatch(/Never type passwords, PINs or card numbers/);
  });

  it("checks arguments before touching a device", async () => {
    const r = await client.callTool({ name: "press", arguments: { key: "volume_up" } });
    expect(r.isError).toBe(true);
  });
});

describe("finding adb", () => {
  it("looks at ADB_PATH first, then PATH, then the SDK", () => {
    const list = adbCandidates({ ADB_PATH: "/x/adb", PATH: "/bin", ANDROID_HOME: "/sdk" });
    expect(list[0]).toBe("/x/adb");
    expect(list.indexOf("/sdk/platform-tools/adb")).toBeGreaterThan(list.findIndex((p) => p.startsWith("/bin")));
  });

  it("says how to install adb when it's missing", () => {
    expect(ADB_MISSING).toMatch(/brew install --cask android-platform-tools/);
    expect(ADB_MISSING).toMatch(/winget install Google.PlatformTools/);
    expect(ADB_MISSING).toMatch(/ADB_PATH/);
  });
});
