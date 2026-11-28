// The comment-tolerant JSON reader that the Backend_Configuration loader and the contract parsers
// of Layout_Definition and Topology_Definition files share (administration task 1.5; Req 3.2, 5.3).
// Pure text functions, no I/O.
//
// Comments are removed by `stripJsonComments` rather than by a dependency such as `jsonc-parser`:
// the files need `//` and `/* */` comments only, and a scanner that tracks string literals and
// escapes covers that in a few dozen lines with no new package to install and audit. It replaces
// each comment character by a space and keeps line breaks, so the positions in the text that
// `JSON.parse` reads are the positions in the file. Trailing commas stay an error.
//
// `JSON.parse` messages quote the text around the error, which can be a credential written in the
// file, and often give no position, so a caller names the place that `jsonErrorOffset` and
// `lineAndColumn` find instead of the parser's message.

/**
 * The text with every `//` line comment and `/* *\/` block comment replaced by spaces, line breaks
 * kept, and a leading byte order mark removed (as a space). Comment markers inside string literals
 * are text. A block comment that does not end is a fault at its start, given as an offset.
 */
export function stripJsonComments(
  text: string,
): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly offset: number } {
  const out: string[] = [];
  const blank = (char: string) => (char === "\n" || char === "\r" ? char : " ");
  let index = 0;
  if (text.charCodeAt(0) === 0xfeff) {
    out.push(" ");
    index = 1;
  }
  let inString = false;
  while (index < text.length) {
    const char = text[index] as string;
    if (inString) {
      out.push(char);
      if (char === "\\" && index + 1 < text.length) {
        out.push(text[index + 1] as string);
        index += 2;
        continue;
      }
      if (char === '"') {
        inString = false;
      }
      index += 1;
      continue;
    }
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n" && text[index] !== "\r") {
        out.push(" ");
        index += 1;
      }
      continue;
    }
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) {
        return { ok: false, offset: index };
      }
      for (let at = index; at < end + 2; at += 1) {
        out.push(blank(text[at] as string));
      }
      index = end + 2;
      continue;
    }
    if (char === '"') {
      inString = true;
    }
    out.push(char);
    index += 1;
  }
  return { ok: true, text: out.join("") };
}

/**
 * The line and column, both from 1, of an offset in the text. `\n`, `\r\n`, and a lone `\r` each
 * end a line.
 */
export function lineAndColumn(
  text: string,
  offset: number,
): { readonly line: number; readonly column: number } {
  let line = 1;
  let lineStart = 0;
  for (let at = 0; at < offset && at < text.length; at += 1) {
    const char = text[at];
    if (char === "\n" || (char === "\r" && text[at + 1] !== "\n")) {
      line += 1;
      lineStart = at + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

/** Thrown inside `jsonErrorOffset` to stop at the first error. */
class JsonSyntaxError {
  readonly offset: number;
  constructor(offset: number) {
    this.offset = offset;
  }
}

const JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const JSON_ESCAPES = '"\\/bfnrt';
const HEX4 = /^[0-9A-Fa-f]{4}$/;

/**
 * The offset of the first JSON syntax error in the text, by the grammar of RFC 8259, or the length
 * of the text where the text ends before the value does. Called only for text that `JSON.parse`
 * rejects, so it gives the place that a message names without quoting the text.
 */
export function jsonErrorOffset(text: string): number {
  let at = 0;
  const fail = (): never => {
    throw new JsonSyntaxError(at);
  };
  const space = () => {
    // `charAt` past the end gives "", which `includes` would match.
    while (at < text.length && " \t\n\r".includes(text.charAt(at))) {
      at += 1;
    }
  };
  const expect = (char: string) => {
    if (text.charAt(at) !== char) {
      fail();
    }
    at += 1;
  };
  const string = () => {
    expect('"');
    for (;;) {
      if (at >= text.length) {
        fail();
      }
      const char = text.charAt(at);
      if (char === '"') {
        at += 1;
        return;
      }
      if (char.charCodeAt(0) < 0x20) {
        fail();
      }
      if (char === "\\") {
        at += 1;
        const escaped = text.charAt(at);
        if (escaped === "u") {
          if (!HEX4.test(text.slice(at + 1, at + 5))) {
            fail();
          }
          at += 5;
          continue;
        }
        if (escaped === "" || !JSON_ESCAPES.includes(escaped)) {
          fail();
        }
      }
      at += 1;
    }
  };
  const value = (): void => {
    space();
    const char = text.charAt(at);
    if (char === "{") {
      at += 1;
      space();
      if (text.charAt(at) === "}") {
        at += 1;
        return;
      }
      for (;;) {
        space();
        string();
        space();
        expect(":");
        value();
        space();
        if (text.charAt(at) === ",") {
          at += 1;
          continue;
        }
        expect("}");
        return;
      }
    }
    if (char === "[") {
      at += 1;
      space();
      if (text.charAt(at) === "]") {
        at += 1;
        return;
      }
      for (;;) {
        value();
        space();
        if (text.charAt(at) === ",") {
          at += 1;
          continue;
        }
        expect("]");
        return;
      }
    }
    if (char === '"') {
      string();
      return;
    }
    JSON_NUMBER.lastIndex = at;
    if (JSON_NUMBER.test(text)) {
      at = JSON_NUMBER.lastIndex;
      return;
    }
    for (const literal of ["true", "false", "null"]) {
      if (text.startsWith(literal, at)) {
        at += literal.length;
        return;
      }
    }
    fail();
  };
  try {
    value();
    space();
    if (at < text.length) {
      fail();
    }
  } catch (error) {
    if (error instanceof JsonSyntaxError) {
      return Math.min(error.offset, text.length);
    }
    throw error;
  }
  // The grammar accepts the text; JSON.parse does not reject such text.
  return text.length;
}
