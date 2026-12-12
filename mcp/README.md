# Mode MCP

### Let your coding agent use your Android phone.

Claude Code, Codex, Cursor or any MCP client can see your phone's screen, tap, type, scroll and
open apps. It works on a real Android phone or an emulator, over a USB cable or Wi-Fi.
Free and open source, from the makers of [Mode](https://github.com/heymode/mode).

```sh
claude mcp add mode -- npx -y @heymode/mcp
```

## Quick start

1. **Turn on USB debugging.** On the phone, open Settings › About phone and tap **Build number**
   seven times. Then turn on Settings › System › Developer options › **USB debugging**.
   (Using an emulator? Skip this.)
2. **Plug it in** and tap **Allow** when the phone asks to allow USB debugging.
3. **Add Mode MCP** to your agent (below), then ask: *“Take a screenshot of my phone.”*

You need [Node.js](https://nodejs.org) 20 or later and adb. No adb yet?
`brew install --cask android-platform-tools` on a Mac, `winget install Google.PlatformTools` on
Windows, `sudo apt install adb` on Linux. Mode MCP finds adb on your PATH or in the Android SDK.
The Mode app doesn't need to be on the phone.

Check your setup any time:

```sh
npx -y @heymode/mcp doctor
```

## Add it to your agent

**Claude Code**

```sh
claude mcp add mode -- npx -y @heymode/mcp
```

**Codex CLI**

```sh
codex mcp add mode -- npx -y @heymode/mcp
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.mode]
command = "npx"
args = ["-y", "@heymode/mcp"]
```

**Cursor:** in `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "mode": { "command": "npx", "args": ["-y", "@heymode/mcp"] }
  }
}
```

**Claude Desktop:** Settings › Developer › Edit Config, then add the same `mcpServers` entry to
`claude_desktop_config.json` and restart Claude. Claude Desktop doesn't load your shell's PATH,
so if it can't find adb, add `"env": { "ADB_PATH": "/full/path/to/adb" }` to the entry.

**Any other MCP client:** run `npx -y @heymode/mcp` as a stdio server.

### More than one device

With a phone and an emulator connected, the agent picks one by passing its serial (the
`devices` tool lists them), and keeps using it. To fix one up front, set `ANDROID_SERIAL` or
add `--device <serial>` after `@heymode/mcp`.

## Tools

| Tool | What it does |
|---|---|
| `devices` | Lists phones and emulators, and whether each is ready |
| `screenshot` | A PNG of the screen, shrunk to 1024 pixels tall so it's cheap |
| `screen` | The screen as a numbered list: text, description, id, kind, state and a point to tap |
| `tap` | Taps an element number, some visible text, or x and y |
| `long_press` | Touches and holds, for menus and selecting |
| `swipe` | Moves a finger in a direction, or from one point to another |
| `scroll` | Scrolls a list or the page: up, down, left or right |
| `type` | Types into the focused field, in any language; can clear first and press Enter after |
| `press` | Back, Home, Enter, Recents, Delete, Tab, Escape, Wake, Notifications, Quick settings |
| `open_app` | Opens an app by its name or package name |
| `list_apps` | Lists the apps on the phone, by name |
| `current_app` | Says which app is in front, and if the phone is locked |
| `wait_for` | Waits until some text appears (or goes away) |

What `screen` gives the agent on the Internet page of Settings (some lines left out):

```
App: Settings (com.android.settings) · screen 473×1024 (screenshot pixels) · 18 elements
[3] button "Navigate up" @51,60
[6] button "T-Mobile" · "5G" @236,198
[9] button "Use Wi‑Fi" @236,344
[10] switch for "Use Wi‑Fi" id=switchWidget @406,344 (on)
[15] button "Add network" @236,660
[17] button "Saved networks" · "1 network" @236,847
```

Every tool uses the screenshot's pixels for points, so the agent can read a point off the image
and tap it.

## Things to ask

> *“Build the app, install it on the emulator, and sign up with a test account. Tell me if any
> screen looks broken.”*<br>
> *“Open our app in Hindi and check that nothing on the checkout screen is cut off.”*<br>
> *“Open Settings and turn on dark theme, then screenshot our home screen in dark mode.”*<br>
> *“What Android version is this phone on?”*<br>
> *“Open YouTube, search for Kurzgesagt and play the newest video.”*<br>
> *“Go through the onboarding three times and tell me where it's slow.”*

## Safety

- **The agent can tap anything you can.** It can send messages, buy things, delete things and
  change settings. It does what it's asked, and sometimes what it guesses you meant.
- **Don't leave it alone in banking, payment, email or chat apps.** Watch it, or use an
  emulator or a spare phone.
- **It never needs your PIN or passwords.** The tools tell the agent to hand those steps to you.
  Unlock the phone yourself.
- **Screenshots go to your AI provider,** like anything else your agent reads. Mode MCP itself
  has no server, no account and no analytics. It talks only to adb on your computer.
- Typing text with accents or emoji uses the phone's clipboard, so it replaces whatever you had
  copied.

## Limits

- **Android only for now. iPhone support is coming next.**
- `screen` takes about half a second, `screenshot` under a second, a tap or key under 100 ms (on the
  emulator; a phone over USB is a little slower).
- Apps that draw their own screen (games, maps, camera, video, some web views) give `screen`
  little to read. The agent uses `screenshot` there. On a screen that never stops moving (a
  video, a clock), `screen` reads it as it is and says it was still changing.
- Apps that block screenshots (banking, password managers) come back black.
- Text that isn't plain ASCII is pasted, not typed. A field that refuses paste won't take it.
  Typing needs a focused field: tap it first, or pass its element number.
- The first `list_apps` on a phone reads each app's name from its APK, so it can take a few
  seconds. Names are cached after that. A few big system apps are named from a built-in list
  or their package.
- Some launchers ignore swipes from adb for their app drawer (the Pixel launcher on Android 17
  does). Use `open_app` instead.
- **Xiaomi, Redmi and POCO:** also turn on Developer options › **USB debugging (Security
  settings)**, or taps and typing are refused. **Samsung:** turn off **Auto Blocker**, which
  blocks commands over USB.
- So far it's been tested on the Android 17 (API 37) emulator. Older Androids should work: if
  yours doesn't, please [open an issue](https://github.com/heymode/mode/issues) with the model and
  what `npx -y @heymode/mcp doctor` says.

## How it works

Only adb. Nothing is installed on the phone: no app, no permissions to grant.

- **Seeing:** `screencap` for screenshots. For the layout, a 6 KB helper (`android/Dump.java`)
  runs the phone's own `uiautomator` classes as the shell user with `app_process`. It writes the
  same XML as `uiautomator dump` but waits 300 ms for the screen to settle instead of a full
  second, and still reads a screen that never settles. If it can't run, `uiautomator dump` does
  the job (set `MODE_MCP_DUMP=uiautomator` to always use it).
- **Hands:** `input` for taps, swipes, keys and ASCII text. For other text, the same helper
  (`android/Clip.java`) puts the text on the clipboard, the way
  [scrcpy](https://github.com/Genymobile/scrcpy) does, and the server presses Paste.
- **Apps:** `cmd package` lists the launcher's apps; their names come from each APK's
  `resources.arsc`, read with `unzip` on the phone.
- The helper is copied to `/data/local/tmp` while the server runs. The ideas follow Mode's own
  Android engine (`engine/phone-android`): visible things only, text else description,
  passwords never, reading order.

## Developing

```sh
cd mcp
npm install
npm test                 # unit tests, offline, under a second
npm run build            # into dist/
node dist/index.js doctor
claude mcp add mode-dev -- node "$PWD/dist/index.js"   # try your build in Claude Code
ANDROID_SERIAL=emulator-5554 node scripts/smoke.mjs     # every tool, end to end, on an emulator
```

`android/build-helper.sh` rebuilds the helper (it needs a JDK and the Android SDK). The built
`assets/mode-mcp-helper.dex` is committed, so building the server doesn't.

Apache License 2.0, like the rest of Mode.
