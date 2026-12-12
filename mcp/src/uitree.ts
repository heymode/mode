/**
 * The screen as a short, numbered list, from `uiautomator dump`.
 *
 * The dump is the accessibility tree as XML: every view with its text, content-desc,
 * resource-id, class, state and bounds. Most of it is layout noise. We keep what an agent
 * can read or act on, give each a number to tap by, and fold the texts inside a tappable
 * row into that row (a Settings row is one element, "Network & internet · Mobile, Wi-Fi").
 * Like Mode's own reader on the phone (engine/phone-android TreeText): visible nodes only,
 * text else description else hint, passwords never, reading order, one box per place.
 */

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface UiNode {
  attrs: Record<string, string>;
  bounds: Rect | null;
  children: UiNode[];
}

export interface UiElement {
  /** 1-based, as shown to the agent. */
  n: number;
  kind: string;
  /** What the element says: its own text or description, else the texts it holds. */
  label: string;
  /** A second line: the description when the element also has text, or the held texts. */
  detail?: string;
  hint?: string;
  /** For an element with no label: the label of the row it sits in. */
  context?: string;
  /** The view's class, without its package ("Switch", "ImageButton"). */
  cls?: string;
  id?: string;
  pkg?: string;
  bounds: Rect;
  /** Centre, in device pixels. */
  x: number;
  y: number;
  clickable: boolean;
  longClickable: boolean;
  scrollable: boolean;
  editable: boolean;
  checkable: boolean;
  checked: boolean;
  enabled: boolean;
  focused: boolean;
  selected: boolean;
  password: boolean;
}

export interface CompactScreen {
  /** The screen in device pixels, in its current orientation. */
  width: number;
  height: number;
  rotation: number;
  elements: UiElement[];
  /** Elements left out because of [CompactOptions.max]. */
  omitted: number;
  /** Packages seen, most nodes first: usually the app in front, then the system UI. */
  packages: string[];
}

export interface CompactOptions {
  max?: number;
  maxLabel?: number;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith("#x")) return safeCodePoint(parseInt(ref.slice(2), 16), whole);
    if (ref.startsWith("#")) return safeCodePoint(parseInt(ref.slice(1), 10), whole);
    return ENTITIES[ref] ?? whole;
  });
}

function safeCodePoint(cp: number, fallback: string): string {
  try {
    return String.fromCodePoint(cp);
  } catch {
    return fallback;
  }
}

/** "[0,0][1080,2400]" -> a rect; null when missing or malformed. */
export function parseBounds(s: string | undefined): Rect | null {
  if (!s) return null;
  const m = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(s.trim());
  if (!m) return null;
  return { left: +m[1], top: +m[2], right: +m[3], bottom: +m[4] };
}

/**
 * Parses a uiautomator dump. Tolerant: it skips the XML declaration and the
 * "UI hierchary dumped to: ..." line uiautomator prints after the XML, and accepts
 * both quote styles (uiautomator single-quotes a value that holds a double quote).
 * Returns the <hierarchy> as a node whose children are the windows' roots.
 */
export function parseUiXml(xml: string): { root: UiNode; rotation: number } {
  const start = xml.indexOf("<hierarchy");
  if (start < 0) throw new Error("not a uiautomator dump (no <hierarchy>)");
  const tag = /<(\/?)([a-zA-Z_][\w.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const attr = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  tag.lastIndex = start;
  const stack: UiNode[] = [];
  let root: UiNode | null = null;
  let rotation = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(xml))) {
    const [, closing, name, rawAttrs, selfClosing] = m;
    if (closing) {
      stack.pop();
      if (name === "hierarchy") break;
      continue;
    }
    const attrs: Record<string, string> = {};
    let a: RegExpExecArray | null;
    attr.lastIndex = 0;
    while ((a = attr.exec(rawAttrs))) attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? "");
    const node: UiNode = { attrs, bounds: parseBounds(attrs.bounds), children: [] };
    if (name === "hierarchy") {
      rotation = Number(attrs.rotation ?? 0) || 0;
      root = node;
    } else if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else {
      continue; // a stray tag outside <hierarchy>
    }
    if (!selfClosing) stack.push(node);
  }
  if (!root) throw new Error("not a uiautomator dump (no <hierarchy>)");
  return { root, rotation };
}

const yes = (v: string | undefined) => v === "true";

function area(r: Rect): number {
  return Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
}

function shortClass(cls: string | undefined): string {
  if (!cls) return "";
  return cls.slice(cls.lastIndexOf(".") + 1);
}

/** "com.android.settings:id/search_bar" -> "search_bar"; "android:id/title" -> "android:title". */
export function shortId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const i = id.indexOf(":id/");
  if (i < 0) return id;
  const pkg = id.slice(0, i);
  const name = id.slice(i + 4);
  return pkg === "android" ? `android:${name}` : name;
}

function kindOf(cls: string, n: { editable: boolean; checkable: boolean; scrollable: boolean; clickable: boolean }): string {
  const c = cls.toLowerCase();
  if (n.editable) return "field";
  if (c.includes("switch") || c.includes("toggle")) return "switch";
  if (c.includes("checkbox") || c.includes("checkedtextview")) return "checkbox";
  if (c.includes("radiobutton")) return "radio";
  if (c.includes("seekbar") || c.includes("slider")) return "slider";
  if (c.includes("tab") && n.clickable) return "tab";
  if (c.includes("button")) return "button";
  if (n.checkable) return "checkbox";
  if (n.scrollable && !n.clickable) return "list";
  if (c.includes("image") && !n.clickable) return "image";
  if (n.clickable) return "button";
  return "text";
}

interface Flat {
  node: UiNode;
  bounds: Rect;
  text: string;
  desc: string;
  hint: string;
  editable: boolean;
  actionable: boolean;
}

/**
 * The elements worth showing, numbered in reading order.
 *
 * - Visible only: bounds with area, on screen (uiautomator clips bounds to what's visible, so a view
 *   scrolled away has an empty or inverted rect).
 * - An element is anything with text or a description, and anything you can act on: clickable,
 *   long-clickable, checkable, scrollable, or a text field.
 * - A tappable row with no text of its own takes the texts inside it (up to 4, if it isn't most of
 *   the screen); those texts aren't listed again. Tappable things inside it (a switch) still are.
 * - Passwords show as "password field", never their text.
 */
export function compactTree(root: UiNode, options: CompactOptions = {}): Omit<CompactScreen, "rotation"> {
  const max = options.max ?? 200;
  const maxLabel = options.maxLabel ?? 100;

  let width = 0;
  let height = 0;
  const visit = (n: UiNode) => {
    if (n.bounds) {
      width = Math.max(width, n.bounds.right);
      height = Math.max(height, n.bounds.bottom);
    }
  };
  root.children.forEach(visit);
  if (width === 0 || height === 0) walkAll(root, visit);
  const screenArea = Math.max(1, width * height);

  const pkgCount = new Map<string, number>();
  const out: Omit<UiElement, "n">[] = [];
  const absorbed = new Set<UiNode>();

  const flat = (node: UiNode): Flat | null => {
    const b = node.bounds;
    if (!b || b.right <= b.left || b.bottom <= b.top) return null;
    if (b.right <= 0 || b.bottom <= 0 || b.left >= width || b.top >= height) return null;
    const a = node.attrs;
    if (a["visible-to-user"] === "false") return null;
    const cls = a.class ?? "";
    const editable = /EditText|AutoCompleteTextView/.test(cls) || yes(a.editable);
    const actionable = yes(a.clickable) || yes(a["long-clickable"]) || yes(a.checkable) || yes(a.scrollable) || editable;
    const hint = (a.hint ?? "").trim();
    let text = (a.text ?? "").trim();
    // An empty field reports its hint as its text on some Androids.
    if (editable && hint && text === hint) text = "";
    return { node, bounds: b, text, desc: (a["content-desc"] ?? "").trim(), hint, editable, actionable };
  };

  /** Texts of the non-actionable nodes under [node], for a row that has none of its own. */
  const heldTexts = (node: UiNode, acc: { texts: string[]; nodes: UiNode[] }) => {
    for (const child of node.children) {
      const f = flat(child);
      if (f && f.actionable) continue; // listed on its own
      if (f && !yes(child.attrs.password)) {
        const t = f.text || f.desc;
        if (t) {
          acc.texts.push(t);
          acc.nodes.push(child);
        }
      }
      heldTexts(child, acc);
    }
  };

  const walk = (node: UiNode, context: string | undefined) => {
    const f = flat(node);
    let inner = context;
    if (f && !absorbed.has(node)) {
      const a = node.attrs;
      if (a.package) pkgCount.set(a.package, (pkgCount.get(a.package) ?? 0) + 1);
      const password = yes(a.password);
      let label = password ? "" : f.text || f.desc;
      let detail = !password && f.text && f.desc && fold(f.desc) !== fold(f.text) ? f.desc : undefined;
      const clickable = yes(a.clickable) || yes(a["long-clickable"]);
      if (clickable && !f.editable) {
        const held = { texts: [] as string[], nodes: [] as UiNode[] };
        heldTexts(node, held);
        if (!label) {
          // A row with no text of its own speaks with the texts inside it.
          const unique = [...new Set(held.texts)];
          if (unique.length > 0 && unique.length <= 4 && area(f.bounds) < screenArea * 0.4) {
            label = unique[0];
            if (unique.length > 1) detail = unique.slice(1).join(" · ");
            held.nodes.forEach((n) => absorbed.add(n));
          }
        } else {
          // Texts inside a row that its label already says ("AndroidWifi" in "AndroidWifi,Connected,...") aren't repeated.
          const says = fold(`${label} ${detail ?? ""}`);
          held.nodes.forEach((n, i) => {
            if (says.includes(fold(held.texts[i]))) absorbed.add(n);
          });
        }
      }
      if (password && f.editable) label = "password field";
      const keep = f.actionable || label !== "";
      // A big tappable or scrollable container with nothing to say and no id is layout, not a target.
      const anonymousContainer = !label && !a["resource-id"] && area(f.bounds) >= screenArea * 0.4;
      if (keep && !anonymousContainer) {
        const cls = a.class ?? "";
        const kind = kindOf(cls, {
          editable: f.editable,
          checkable: yes(a.checkable),
          scrollable: yes(a.scrollable),
          clickable,
        });
        out.push({
          kind,
          label: truncate(label, maxLabel),
          detail: detail ? truncate(detail, maxLabel) : undefined,
          hint: f.editable && f.hint ? truncate(f.hint, maxLabel) : undefined,
          context: !label && context ? truncate(context, maxLabel) : undefined,
          cls: shortClass(cls) || undefined,
          id: shortId(a["resource-id"]),
          pkg: a.package,
          bounds: f.bounds,
          x: Math.round((f.bounds.left + f.bounds.right) / 2),
          y: Math.round((f.bounds.top + f.bounds.bottom) / 2),
          clickable,
          longClickable: yes(a["long-clickable"]),
          scrollable: yes(a.scrollable),
          editable: f.editable,
          checkable: yes(a.checkable),
          checked: yes(a.checked),
          enabled: a.enabled !== "false",
          focused: yes(a.focused),
          selected: yes(a.selected),
          password,
        });
        // What's inside a labelled row belongs to it: an unlabelled switch there is that row's switch.
        if (label && clickable) inner = label;
      }
    }
    node.children.forEach((c) => walk(c, inner));
  };
  root.children.forEach((c) => walk(c, undefined));

  const deduped = dedupe(out);
  // Reading order: rows top to bottom (a row is ~1% of the screen's height), then left to right.
  const row = Math.max(8, Math.round(height / 100));
  deduped.sort((p, q) => Math.round(p.bounds.top / row) - Math.round(q.bounds.top / row) || p.bounds.left - q.bounds.left);
  const shown = deduped.slice(0, max).map((e, i) => ({ ...e, n: i + 1 }));
  const packages = [...pkgCount.entries()].sort((p, q) => q[1] - p[1]).map(([p]) => p);
  return { width, height, elements: shown, omitted: deduped.length - shown.length, packages };
}

function walkAll(node: UiNode, fn: (n: UiNode) => void) {
  fn(node);
  node.children.forEach((c) => walkAll(c, fn));
}

function truncate(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}

/**
 * One element per place: a container that repeats its child's text at the same spot keeps the
 * actionable one, and an unlabelled view stacked on a labelled one (a launcher widget's ghost
 * layers) gives way to it.
 */
function dedupe<T extends Omit<UiElement, "n">>(elements: T[]): T[] {
  const near = (p: T, q: T) => Math.abs(p.x - q.x) <= 8 && Math.abs(p.y - q.y) <= 8;
  const kept: T[] = [];
  for (const e of elements) {
    const twin = kept.findIndex((k) => near(k, e) && (k.label === e.label || !k.label || !e.label));
    if (twin < 0 || (!e.label && !kept[twin].label)) {
      kept.push(e);
      continue;
    }
    const k = kept[twin];
    const score = (x: T) => (x.label ? 4 : 0) + (x.clickable || x.editable || x.checkable ? 2 : 0) + (x.id ? 1 : 0);
    if (score(e) > score(k)) kept[twin] = e;
  }
  return kept;
}

/** Parses and compacts in one go. */
export function compactScreen(xml: string, options: CompactOptions = {}): CompactScreen {
  const { root, rotation } = parseUiXml(xml);
  return { ...compactTree(root, options), rotation };
}

/** Finds elements whose text, description, hint or id contains [query] (case and accents ignored). */
export function findElements(elements: UiElement[], query: string): UiElement[] {
  const q = fold(query);
  if (!q) return [];
  const scored = elements
    .map((e) => {
      const label = fold(e.label);
      const fields = [label, fold(e.detail ?? ""), fold(e.hint ?? ""), fold(e.id ?? "")];
      let score = 0;
      if (label === q) score = 4;
      else if (fields.some((f) => f === q)) score = 3;
      else if (label.includes(q)) score = 2;
      else if (fields.some((f) => f.includes(q))) score = 1;
      if (score && (e.clickable || e.editable || e.checkable)) score += 0.5;
      return { e, score };
    })
    .filter((s) => s.score > 0)
    .sort((p, q2) => q2.score - p.score || p.e.n - q2.e.n);
  return scored.map((s) => s.e);
}

export function fold(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[‐-―]/g, "-")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * One line per element, short enough to keep the context small. The point is in the
 * agent's coordinates: device pixels times [scale], the same as the screenshot's pixels.
 */
export function formatElement(e: UiElement, scale: number): string {
  const parts: string[] = [`[${e.n}]`];
  if (e.kind !== "text" || !e.label) parts.push(e.kind);
  if (e.label) parts.push(JSON.stringify(e.label));
  else if (e.context) parts.push(`for ${JSON.stringify(e.context)}`);
  else if (!e.id && !e.editable) parts.push(`(no label${e.cls ? `, ${e.cls}` : ""})`);
  if (e.detail) parts.push(`· ${JSON.stringify(e.detail)}`);
  if (e.editable) {
    if (!e.label && e.hint) parts.push(`hint ${JSON.stringify(e.hint)}`);
    else if (!e.label) parts.push("(empty)");
  }
  if (e.id) parts.push(`id=${e.id}`);
  parts.push(`@${Math.round(e.x * scale)},${Math.round(e.y * scale)}`);
  const flags: string[] = [];
  if (e.checkable) flags.push(e.checked ? "on" : "off");
  else if (e.checked) flags.push("checked");
  if (e.selected) flags.push("selected");
  if (e.focused && e.editable) flags.push("focused");
  if (e.scrollable) flags.push("scrollable");
  if (e.longClickable && !e.clickable) flags.push("long-press");
  if (!e.enabled) flags.push("disabled");
  if (flags.length) parts.push(`(${flags.join(", ")})`);
  return parts.join(" ");
}
