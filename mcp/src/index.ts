#!/usr/bin/env node
/**
 * mode-mcp: the Mode MCP server on stdio, or `mode-mcp doctor` to check this computer and phone.
 * stdout belongs to the MCP protocol, so anything for people goes to stderr (except doctor's report).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { UserError, chooseDevice, describeDevice, findAdb, listDevices, runAdb } from "./adb.js";
import { Device } from "./device.js";
import { VERSION, createServer } from "./server.js";

const HELP = `Mode MCP ${VERSION}: let your coding agent use your Android phone.

Usage:
  mode-mcp                    run the MCP server on stdio (your MCP client starts this)
  mode-mcp doctor             check adb and the connected phone, then exit
  mode-mcp --device <serial>  use this device when several are connected (or set ANDROID_SERIAL)
  mode-mcp --version | --help

Add it to Claude Code:
  claude mcp add mode -- npx -y @heymode/mcp

Environment:
  ADB_PATH             full path to adb, if it isn't on PATH or in the Android SDK
  ANDROID_SERIAL       the device to use
  MODE_MCP_MAX_SIDE    screenshot size: its long side in pixels (default 1024)
  MODE_MCP_DUMP        set to "uiautomator" to read the screen with the stock uiautomator dump (slower)
`;

async function doctor(): Promise<number> {
  const say = (s: string) => process.stdout.write(s + "\n");
  try {
    const adb = findAdb();
    const v = await runAdb(["version"], 10_000);
    say(`adb: ${adb} (${v.stdout.toString().split("\n")[0].trim()})`);
    const devices = await listDevices();
    if (devices.length === 0) say("devices: none");
    for (const d of devices) say(`device: ${describeDevice(d)}: ${d.state === "device" ? "ready" : d.state}`);
    const info = chooseDevice(devices);
    const device = new Device(info.serial);
    const release = (await device.run("getprop ro.build.version.release", "read the Android version")).trim();
    const sdk = (await device.run("getprop ro.build.version.sdk", "read the Android version")).trim();
    const size = await device.screenSize();
    say(`using: ${describeDevice(info)}, Android ${release} (API ${sdk}), screen ${size.width}×${size.height}`);
    const power = await device.power();
    say(`screen: ${power.asleep ? "off" : "on"}${power.locked ? ", locked" : ""}`);
    let t = Date.now();
    const { screen } = await device.screen();
    say(`screen tool: ${screen.elements.length} elements in ${Date.now() - t} ms`);
    t = Date.now();
    const shot = await device.screenshot();
    say(`screenshot tool: ${shot.width}×${shot.height}, ${Math.round(shot.png.length / 1024)} KB in ${Date.now() - t} ms`);
    say("\nAll good. Add Mode MCP to your agent: claude mcp add mode -- npx -y @heymode/mcp");
    return 0;
  } catch (e) {
    say(`\n${e instanceof UserError ? e.message : `Unexpected error: ${e instanceof Error ? e.stack : String(e)}`}`);
    return 1;
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  const d = args.indexOf("--device");
  if (d >= 0) {
    const serial = args[d + 1];
    if (!serial) {
      process.stderr.write("--device needs a serial (see `adb devices`).\n");
      process.exit(2);
    }
    process.env.ANDROID_SERIAL = serial;
  }
  if (args[0] === "doctor") {
    process.exit(await doctor());
  }
  const server = createServer();
  await server.connect(new StdioServerTransport());
  process.stderr.write(`Mode MCP ${VERSION} is running on stdio. Your MCP client talks to it; there's nothing to type here.\n`);
}

main().catch((e) => {
  process.stderr.write(`Mode MCP failed to start: ${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(1);
});
