// Unit tests of the Cloud_Identity credentials wrapper (access-and-audit tasks.md, task 5.9;
// Req 3.4). A CloudCredentials prints as `[redacted]` everywhere and gives its value only through
// `reveal()`.
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { CloudCredentials } from "./credentials.js";

const SECRET = "AKIA-cloud-identity-secret-value";

describe("CloudCredentials", () => {
  const credentials = new CloudCredentials({ accessKey: SECRET });

  it("prints as [redacted] through String and template literals", () => {
    expect(String(credentials)).toBe("[redacted]");
    expect(`${credentials}`).toBe("[redacted]");
    expect(`credentials: ${credentials}`).not.toContain(SECRET);
  });

  it("prints as [redacted] through JSON.stringify, alone and inside other values", () => {
    expect(JSON.stringify(credentials)).toBe('"[redacted]"');
    const nested = JSON.stringify({ response: { credentials }, list: [credentials] });
    expect(nested).toBe('{"response":{"credentials":"[redacted]"},"list":["[redacted]"]}');
  });

  it("prints as [redacted] through util.inspect, alone and inside other values", () => {
    expect(inspect(credentials)).toBe("[redacted]");
    const nested = inspect({ credentials }, { depth: 10, showHidden: true });
    expect(nested).toContain("[redacted]");
    expect(nested).not.toContain(SECRET);
  });

  it("holds the value in no enumerable property and gives it only through reveal()", () => {
    expect(Object.keys(credentials)).toEqual([]);
    expect(JSON.stringify({ ...credentials })).toBe("{}");
    expect(credentials.reveal()).toEqual({ accessKey: SECRET });
  });
});
