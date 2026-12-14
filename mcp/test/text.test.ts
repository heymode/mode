import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CHUNK, describeSteps, inputTextArg, isPlainAscii, planTyping, shellQuote, splitForInputText } from "../src/text.js";

/** What a POSIX shell makes of a quoted argument: the device's shell does the same. */
function throughShell(quoted: string): string {
  return execFileSync("sh", ["-c", `printf '%s' ${quoted}`], { encoding: "utf8" });
}

/** What `input text` types for an argument after the shell: it turns %s into spaces. */
function typedBy(arg: string): string {
  return throughShell(arg).replace(/%s/g, " ");
}

const nasty = [
  "hello world",
  "it's",
  'say "hi"',
  "$HOME `whoami` $(id)",
  "a;b&c|d>e<f",
  "back\\slash",
  "100% sure",
  "literal %s here",
  "%s",
  "%%s",
  "ends with %",
  "  two leading spaces",
  "trailing space ",
  "*?[glob]~{a,b}!#",
  "'''",
];

describe("shell quoting", () => {
  it.each(nasty)("passes %j through the shell unchanged", (s) => {
    expect(throughShell(shellQuote(s))).toBe(s);
  });

  it("quotes the empty string as an empty argument", () => {
    expect(shellQuote("")).toBe("''");
    expect(throughShell(shellQuote(""))).toBe("");
  });
});

describe("input text arguments", () => {
  it("sends spaces as %s", () => {
    expect(inputTextArg("a b")).toBe("'a%sb'");
  });

  it("splits a literal %s so it is never read as a space", () => {
    expect(splitForInputText("literal %s here")).toEqual(["literal %", "s here"]);
    expect(splitForInputText("%s%s")).toEqual(["%", "s%", "s"]);
    expect(splitForInputText("50% sure")).toEqual(["50% sure"]);
  });

  it("chunks long text", () => {
    const long = "x".repeat(CHUNK * 2 + 5);
    expect(splitForInputText(long).map((p) => p.length)).toEqual([CHUNK, CHUNK, 5]);
  });

  it.each(nasty)("types %j exactly, through the shell and input text", (s) => {
    const typed = planTyping(s)
      .map((step) => {
        if (step.kind !== "text") throw new Error(`unexpected ${step.kind}`);
        return typedBy(step.arg);
      })
      .join("");
    expect(typed).toBe(s);
  });
});

describe("planning", () => {
  it("knows what input text can type", () => {
    expect(isPlainAscii("Hello, world! ~`")).toBe(true);
    expect(isPlainAscii("line\nnext\ttab")).toBe(true);
    expect(isPlainAscii("café")).toBe(false);
    expect(isPlainAscii("नमस्ते")).toBe(false);
    expect(isPlainAscii("ok 👍")).toBe(false);
  });

  it("presses Enter and Tab for newlines and tabs", () => {
    const steps = planTyping("Hi Sam\nSee you\tsoon");
    expect(steps.map((s) => s.kind)).toEqual(["text", "key", "text", "key", "text"]);
    expect(steps[1]).toEqual({ kind: "key", key: "ENTER" });
    expect(steps[3]).toEqual({ kind: "key", key: "TAB" });
    expect(describeSteps(steps)).toBe("Hi Sam\nSee you\tsoon");
  });

  it("pastes anything that isn't plain ASCII, whole", () => {
    expect(planTyping("Café at 5? 👍")).toEqual([{ kind: "paste", text: "Café at 5? 👍" }]);
    expect(planTyping("इंडिया गेट")).toEqual([{ kind: "paste", text: "इंडिया गेट" }]);
  });

  it("does nothing for empty text", () => {
    expect(planTyping("")).toEqual([]);
  });

  it("round-trips random printable ASCII", () => {
    let seed = 42;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let n = 0; n < 200; n++) {
      const s = Array.from({ length: 1 + Math.floor(rand() * 40) }, () => String.fromCharCode(32 + Math.floor(rand() * 95))).join("");
      expect(describeSteps(planTyping(s))).toBe(s);
    }
  });
});
