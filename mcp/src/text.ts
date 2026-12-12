/**
 * Typing text over adb, planned as steps the device can take.
 *
 * `input text` only types characters the virtual keyboard has (printable ASCII), turns
 * "%s" into a space, and runs inside the device's shell, which splits and expands what
 * adb sends it. So:
 *   - every argument is single-quoted for the device shell (nothing expands: $, `, ;, &, |, quotes);
 *   - spaces are sent as "%s", the only space `input text` accepts reliably;
 *   - a literal "%s" in the text is split across two commands, so it is never read as a space;
 *   - newlines and tabs become ENTER and TAB key presses;
 *   - anything else (accents, other scripts, emoji) goes through the clipboard and PASTE.
 */

/** One thing to send to the device. */
export type TypeStep =
  | { kind: "text"; arg: string } // the argument for `input text`, already quoted for the device shell
  | { kind: "key"; key: "ENTER" | "TAB" }
  | { kind: "paste"; text: string };

/** `input text` gets slow and some apps drop keys on very long strings; send it in pieces. */
export const CHUNK = 120;

/** Quotes one argument for the device's shell (`sh -c`), so it arrives as a single word, unchanged. */
export function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** True when `input text` can type every character (printable ASCII, plus newline and tab as keys). */
export function isPlainAscii(text: string): boolean {
  return /^[\x20-\x7e\n\t]*$/.test(text);
}

/**
 * The argument for `input text` for a piece of text with no newline or tab: spaces as %s,
 * quoted for the device shell. The caller must not pass a piece containing a literal "%s".
 */
export function inputTextArg(piece: string): string {
  return shellQuote(piece.replace(/ /g, "%s"));
}

/** Splits a line so that no piece contains a literal "%s" (it would become a space), then into chunks. */
export function splitForInputText(line: string, chunk = CHUNK): string[] {
  const pieces: string[] = [];
  // "a%sb" -> "a%", "sb": the % and the s go in separate commands.
  for (const part of line.split(/(?<=%)(?=s)/)) {
    for (let i = 0; i < part.length; i += chunk) pieces.push(part.slice(i, i + chunk));
  }
  return pieces.filter((p) => p.length > 0);
}

/** How to type [text]: key-by-key for plain ASCII, the clipboard for anything else. */
export function planTyping(text: string): TypeStep[] {
  if (text.length === 0) return [];
  if (!isPlainAscii(text)) return [{ kind: "paste", text }];
  const steps: TypeStep[] = [];
  // Keep the separators: "a\nb\tc" -> ["a", "\n", "b", "\t", "c"].
  for (const token of text.split(/([\n\t])/)) {
    if (token === "\n") steps.push({ kind: "key", key: "ENTER" });
    else if (token === "\t") steps.push({ kind: "key", key: "TAB" });
    else for (const piece of splitForInputText(token)) steps.push({ kind: "text", arg: inputTextArg(piece) });
  }
  return steps;
}

/** What a step types, for tests and logs: the inverse of the encoding above. */
export function describeSteps(steps: TypeStep[]): string {
  return steps
    .map((s) => {
      if (s.kind === "key") return s.key === "ENTER" ? "\n" : "\t";
      if (s.kind === "paste") return s.text;
      // Undo the shell quoting, then what `input text` does with %s.
      const unquoted = s.arg.slice(1, -1).replace(/'\\''/g, "'");
      return unquoted.replace(/%s/g, " ");
    })
    .join("");
}
