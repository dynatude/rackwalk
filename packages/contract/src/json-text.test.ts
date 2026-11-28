import { describe, expect, it } from "vitest";
import { lineAndColumn, stripJsonComments } from "./json-text.js";

/** The stripped text, failing the test where stripping fails. */
function stripped(text: string): string {
  const result = stripJsonComments(text);
  if (!result.ok) {
    throw new Error(`stripping failed at offset ${result.offset}`);
  }
  return result.text;
}

describe("stripJsonComments", () => {
  it("removes line and block comments and keeps positions and line breaks", () => {
    const text = '{\n  // a comment\n  "a": 1, /* block\n  comment */ "b": 2\n}';
    const result = stripped(text);
    expect(result).toHaveLength(text.length);
    expect(result.split("\n")).toHaveLength(text.split("\n").length);
    expect(JSON.parse(result)).toEqual({ a: 1, b: 2 });
  });

  it("keeps comment markers inside strings, including after an escaped quote", () => {
    const text = '{ "url": "https://example.com", "x": "a\\"//b", "y": "/* not */" }';
    expect(JSON.parse(stripped(text))).toEqual({
      url: "https://example.com",
      x: 'a"//b',
      y: "/* not */",
    });
  });

  it("reports an unterminated block comment at its line and column", () => {
    const text = '{\n  "a": 1,\n    /* never closed\n}';
    const result = stripJsonComments(text);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(lineAndColumn(text, result.offset)).toEqual({ line: 3, column: 5 });
  });
});

describe("lineAndColumn", () => {
  it("counts \\n, \\r\\n, and a lone \\r as line ends", () => {
    const text = "a\nb\r\nc\rd";
    expect(lineAndColumn(text, 0)).toEqual({ line: 1, column: 1 });
    expect(lineAndColumn(text, text.indexOf("b"))).toEqual({ line: 2, column: 1 });
    expect(lineAndColumn(text, text.indexOf("c"))).toEqual({ line: 3, column: 1 });
    expect(lineAndColumn(text, text.indexOf("d"))).toEqual({ line: 4, column: 1 });
  });
});
