import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compactScreen, decodeEntities, findElements, formatElement, parseBounds, parseUiXml, shortId } from "../src/uitree.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/** A node, with the attributes uiautomator always writes. */
function node(attrs: Record<string, string>, children = "") {
  const all: Record<string, string> = {
    index: "0",
    text: "",
    "resource-id": "",
    class: "android.view.View",
    package: "com.example",
    "content-desc": "",
    checkable: "false",
    checked: "false",
    clickable: "false",
    enabled: "true",
    focusable: "false",
    focused: "false",
    scrollable: "false",
    "long-clickable": "false",
    password: "false",
    selected: "false",
    bounds: "[0,0][1080,2400]",
    ...attrs,
  };
  // Escaped as uiautomator does: a value with a double quote is single-quoted, and its ' becomes &apos;.
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const a = Object.entries(all)
    .map(([k, v]) => (v.includes('"') ? `${k}='${esc(v).replace(/'/g, "&apos;")}'` : `${k}="${esc(v)}"`))
    .join(" ");
  return children ? `<node ${a}>${children}</node>` : `<node ${a} />`;
}
const dump = (body: string) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${node({}, body)}</hierarchy>UI hierchary dumped to: /dev/tty\n`;

describe("parsing", () => {
  it("decodes XML entities, including numeric ones for emoji", () => {
    expect(decodeEntities("Tips &amp; Support &lt;3 &quot;hi&quot; &apos;x&apos; &#128512; &#x1F600; &#10;")).toBe(
      "Tips & Support <3 \"hi\" 'x' 😀 😀 \n",
    );
    expect(decodeEntities("no entities")).toBe("no entities");
    expect(decodeEntities("&bogus; &#xZZ;")).toBe("&bogus; &#xZZ;");
  });

  it("parses bounds, and rejects malformed ones", () => {
    expect(parseBounds("[0,84][1440,336]")).toEqual({ left: 0, top: 84, right: 1440, bottom: 336 });
    expect(parseBounds("[294,3041][810,3036]")).toEqual({ left: 294, top: 3041, right: 810, bottom: 3036 });
    expect(parseBounds("0,0,1,1")).toBeNull();
    expect(parseBounds(undefined)).toBeNull();
  });

  it("reads single-quoted values (uiautomator uses them when the text has a double quote)", () => {
    const { root } = parseUiXml(dump(node({ text: `say "hi" it's`, bounds: "[0,0][100,100]" })));
    expect(root.children[0].children[0].attrs.text).toBe(`say "hi" it's`);
  });

  it("ignores the XML declaration and the trailing 'dumped to' line", () => {
    const { root, rotation } = parseUiXml(dump(node({ text: "A", bounds: "[0,0][10,10]" })));
    expect(rotation).toBe(0);
    expect(root.children).toHaveLength(1);
  });

  it("refuses something that isn't a dump", () => {
    expect(() => parseUiXml("ERROR: could not get idle state.")).toThrow(/not a uiautomator dump/);
  });

  it("shortens resource ids", () => {
    expect(shortId("com.android.settings:id/search_bar")).toBe("search_bar");
    expect(shortId("android:id/title")).toBe("android:title");
    expect(shortId("")).toBeUndefined();
    expect(shortId("weird")).toBe("weird");
  });
});

describe("compacting real screens (API 37 emulator)", () => {
  it("Settings: each row is one element, with its summary, in reading order", () => {
    const s = compactScreen(fixture("settings.xml"));
    expect(s.width).toBe(1440);
    expect(s.height).toBe(3120);
    expect(s.packages[0]).toBe("com.android.settings");
    const labels = s.elements.map((e) => e.label);
    expect(labels).toContain("Network & internet");
    const network = s.elements.find((e) => e.label === "Network & internet")!;
    expect(network.detail).toBe("Mobile, Wi‑Fi, hotspot");
    expect(network.clickable).toBe(true);
    // The row's texts are folded into it, not listed again.
    expect(labels.filter((l) => l === "Network & internet")).toHaveLength(1);
    expect(labels).not.toContain("Mobile, Wi‑Fi, hotspot");
    // Reading order: top to bottom.
    const ys = s.elements.filter((e) => e.kind === "button").map((e) => e.bounds.top);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    // A view scrolled out of sight (inverted bounds) is skipped.
    expect(s.elements.every((e) => e.bounds.bottom > e.bounds.top)).toBe(true);
    expect(s.elements.length).toBeLessThan(20);
  });

  it("Wi-Fi: a switch inside a row says which row it belongs to, and its state", () => {
    const s = compactScreen(fixture("wifi.xml"));
    const sw = s.elements.find((e) => e.kind === "switch")!;
    expect(sw.label).toBe("");
    expect(sw.context).toBe("Use Wi‑Fi");
    expect(sw.checked).toBe(true);
    expect(formatElement(sw, 1)).toMatch(/^\[\d+\] switch for "Use Wi‑Fi" id=switchWidget @\d+,\d+ \(on\)$/);
    // "AndroidWifi" is already in the network row's description, so it isn't repeated.
    const labels = s.elements.map((e) => e.label);
    expect(labels.some((l) => l.startsWith("AndroidWifi,Connected"))).toBe(true);
    expect(labels).not.toContain("AndroidWifi");
  });

  it("Launcher: icons are buttons; unlabelled layers under labelled ones are dropped", () => {
    const s = compactScreen(fixture("launcher.xml"));
    const labels = s.elements.map((e) => e.label);
    for (const app of ["Gmail", "Photos", "YouTube", "Chrome", "Phone", "Messages"]) expect(labels).toContain(app);
    expect(s.elements.find((e) => e.id === "googleapp_search_widget_ghost_voice_search")).toBeUndefined();
    expect(s.elements.find((e) => e.label === "Voice search")).toBeDefined();
  });

  it("Search: decodes Unicode and emoji, and marks the focused field", () => {
    const s = compactScreen(fixture("search.xml"));
    const field = s.elements.find((e) => e.kind === "field")!;
    expect(field.label).toBe("héllo इंडिया 😀");
    expect(field.focused).toBe(true);
    expect(formatElement(field, 1)).toContain("(focused)");
  });
});

describe("compacting edge cases", () => {
  it("never shows a password field's text", () => {
    const s = compactScreen(
      dump(node({ class: "android.widget.EditText", text: "hunter2", password: "true", clickable: "true", bounds: "[0,0][500,100]" })),
    );
    expect(s.elements).toHaveLength(1);
    expect(s.elements[0].label).toBe("password field");
    expect(JSON.stringify(s)).not.toContain("hunter2");
  });

  it("shows an empty field's hint, not the hint as its text", () => {
    const s = compactScreen(
      dump(node({ class: "android.widget.EditText", text: "Message", hint: "Message", clickable: "true", bounds: "[0,0][500,100]" })),
    );
    const f = s.elements[0];
    expect(f.label).toBe("");
    expect(f.hint).toBe("Message");
    expect(formatElement(f, 1)).toBe('[1] field hint "Message" @250,50');
  });

  it("skips zero-size, off-screen and invisible nodes, and layout with nothing to say", () => {
    const s = compactScreen(
      dump(
        node({ bounds: "[0,0][1080,2400]", class: "android.widget.FrameLayout" }, [
          node({ text: "Zero", bounds: "[10,10][10,50]" }),
          node({ text: "Off screen", bounds: "[2000,10][2100,50]" }),
          node({ text: "Hidden", "visible-to-user": "false", bounds: "[10,10][100,50]" }),
          node({ text: "", bounds: "[10,60][100,90]" }),
          node({ clickable: "true", bounds: "[0,0][1080,2400]" }),
          node({ text: "Shown", bounds: "[10,100][100,150]" }),
        ].join("")),
      ),
    );
    expect(s.elements.map((e) => e.label)).toEqual(["Shown"]);
  });

  it("doesn't fold texts into a row that is most of the screen", () => {
    const texts = ["One", "Two"].map((t, i) => node({ text: t, bounds: `[0,${i * 100}][1080,${i * 100 + 80}]` })).join("");
    const s = compactScreen(dump(node({ clickable: "true", "resource-id": "com.example:id/page", bounds: "[0,0][1080,2400]" }, texts)));
    expect(s.elements.map((e) => e.label)).toEqual(["", "One", "Two"]);
  });

  it("keeps the actionable one of two boxes with the same text in the same place", () => {
    const s = compactScreen(
      dump(
        node(
          { clickable: "true", "content-desc": "OK", class: "android.widget.FrameLayout", bounds: "[100,100][300,200]" },
          node({ text: "OK", class: "android.widget.TextView", bounds: "[102,102][298,198]" }),
        ),
      ),
    );
    expect(s.elements).toHaveLength(1);
    expect(s.elements[0].clickable).toBe(true);
  });

  it("caps the list and says how many were left out", () => {
    const many = Array.from({ length: 30 }, (_, i) => node({ text: `Item ${i}`, bounds: `[0,${i * 50}][500,${i * 50 + 40}]` })).join("");
    const s = compactScreen(dump(many), { max: 10 });
    expect(s.elements).toHaveLength(10);
    expect(s.omitted).toBe(20);
    expect(s.elements[9].n).toBe(10);
  });

  it("formats points in screenshot pixels and shows state flags", () => {
    const s = compactScreen(
      dump(
        node({
          class: "android.widget.CheckBox",
          text: "Remember me",
          checkable: "true",
          checked: "false",
          clickable: "true",
          enabled: "false",
          bounds: "[100,200][300,400]",
        }),
      ),
    );
    expect(formatElement(s.elements[0], 0.5)).toBe('[1] checkbox "Remember me" @100,150 (off, disabled)');
  });
});

describe("finding elements by text", () => {
  const s = compactScreen(fixture("settings.xml"));

  it("prefers an exact label, ignoring case", () => {
    expect(findElements(s.elements, "apps")[0].label).toBe("Apps");
  });

  it("matches part of a label or a summary", () => {
    expect(findElements(s.elements, "network")[0].label).toBe("Network & internet");
    expect(findElements(s.elements, "bluetooth")[0].label).toBe("Connected devices");
  });

  it("matches ids, and nothing for text that isn't there", () => {
    expect(findElements(s.elements, "search_action_bar")[0].label).toBe("Search Settings");
    expect(findElements(s.elements, "Airplane mode")).toEqual([]);
    expect(findElements(s.elements, "  ")).toEqual([]);
  });
});
