// Glob patterns for workspace-relative paths ("src/**/*.ts", "public/{audio,models}/*"). Pure: no Node or DOM.
//
// - `**` matches any number of folders (including none) when it is a whole segment;
// - `*` matches within one segment, `?` one character;
// - `{a,b}` matches either alternative (not nested);
// - everything else is literal. A pattern without a slash matches the name in any folder ("*.glb").

const escape = (text: string) => text.replace(/[.+^$()|[\]\\]/g, "\\$&");

function segment(part: string): string {
  let out = "";
  for (let index = 0; index < part.length; index++) {
    const char = part[index]!;
    if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else if (char === "{") {
      const end = part.indexOf("}", index);
      if (end < 0) { out += "\\{"; continue; }
      out += `(?:${part.slice(index + 1, end).split(",").map((alternative) => segment(alternative)).join("|")})`;
      index = end;
    } else out += escape(char);
  }
  return out;
}

/** A RegExp matching whole paths for the pattern. */
export function globToRegExp(pattern: string): RegExp {
  const trimmed = pattern.replace(/^\.\//, "").replace(/\/+$/, "");
  const anywhere = !trimmed.includes("/");
  const parts = trimmed.split("/");
  let source = "";
  parts.forEach((part, index) => {
    const last = index === parts.length - 1;
    if (part === "**") source += last ? ".*" : "(?:[^/]+/)*";
    else source += segment(part) + (last ? "" : "/");
  });
  return new RegExp(`^${anywhere ? "(?:[^/]+/)*" : ""}${source}$`);
}

/** A test for paths matching any of the patterns. No patterns: everything matches. */
export function globMatcher(patterns: string | string[] | undefined): (path: string) => boolean {
  const list = (Array.isArray(patterns) ? patterns : patterns ? [patterns] : []).map(globToRegExp);
  return list.length ? (path) => list.some((expression) => expression.test(path)) : () => true;
}
