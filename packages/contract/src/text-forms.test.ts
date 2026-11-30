import { describe, expect, it } from "vitest";
import {
  matchesTextForm,
  TEXT_FORM_DESCRIPTIONS,
  TEXT_FORM_PATTERNS,
  TEXT_FORMS,
} from "./text-forms.js";

const mac = (value: string) => matchesTextForm("mac-address", value);
const ip = (value: string) => matchesTextForm("ip-address", value);

describe("TEXT_FORMS", () => {
  it("lists both forms, each with a description and an anchored pattern", () => {
    expect(TEXT_FORMS).toEqual(["mac-address", "ip-address"]);
    for (const form of TEXT_FORMS) {
      expect(TEXT_FORM_DESCRIPTIONS[form]).not.toBe("");
      expect(TEXT_FORM_PATTERNS[form].source.startsWith("^")).toBe(true);
      expect(TEXT_FORM_PATTERNS[form].source.endsWith("$")).toBe(true);
    }
  });
});

describe("mac-address (network-topology Req 10.11)", () => {
  it("accepts six two-digit lowercase hexadecimal numbers separated by colons", () => {
    expect(mac("0a:1b:2c:3d:4e:5f")).toBe(true);
    expect(mac("00:00:00:00:00:00")).toBe(true);
    expect(mac("ff:ff:ff:ff:ff:ff")).toBe(true);
  });

  it.each([
    ["uppercase digits", "0A:1B:2C:3D:4E:5F"],
    ["one uppercase digit", "0a:1b:2c:3d:4e:5F"],
    ["dashes", "0a-1b-2c-3d-4e-5f"],
    ["dots in Cisco groups", "0a1b.2c3d.4e5f"],
    ["no separators", "0a1b2c3d4e5f"],
    ["five octets", "0a:1b:2c:3d:4e"],
    ["seven octets", "0a:1b:2c:3d:4e:5f:60"],
    ["a one-digit octet", "a:1b:2c:3d:4e:5f"],
    ["a non-hexadecimal digit", "0g:1b:2c:3d:4e:5f"],
    ["a trailing colon", "0a:1b:2c:3d:4e:5f:"],
    ["surrounding white space", " 0a:1b:2c:3d:4e:5f"],
    ["the empty string", ""],
  ])("rejects %s", (_, value) => {
    expect(mac(value)).toBe(false);
  });
});

describe("ip-address: IPv4 (network-topology Req 10.11)", () => {
  it("accepts dotted-decimal notation without leading zeros", () => {
    expect(ip("192.0.2.1")).toBe(true);
    expect(ip("0.0.0.0")).toBe(true);
    expect(ip("10.0.0.10")).toBe(true);
    expect(ip("255.255.255.255")).toBe(true);
  });

  it.each([
    ["a leading zero", "192.0.2.01"],
    ["a zero-padded octet", "010.0.0.1"],
    ["a doubled zero", "192.00.2.1"],
    ["an octet above 255", "192.0.2.256"],
    ["three octets", "192.0.2"],
    ["five octets", "192.0.2.1.5"],
    ["a trailing dot", "192.0.2.1."],
    ["a prefix length", "192.0.2.0/24"],
  ])("rejects %s", (_, value) => {
    expect(ip(value)).toBe(false);
  });
});

describe("ip-address: IPv6 in the text form of RFC 5952 (network-topology Req 10.11)", () => {
  it.each([
    ["a shortened run in the middle", "2001:db8::1"],
    ["eight groups without a zero run", "2001:db8:1:2:3:4:5:6"],
    ["a single zero group kept as 0", "2001:db8:0:1:1:1:1:1"],
    ["the unspecified address", "::"],
    ["the loopback address", "::1"],
    ["a run at the end", "fe80::"],
    ["a link-local address", "fe80::1:2"],
    ["the longest of two runs", "2001:0:0:1::1"],
    ["the first of two equal runs", "2001:db8::1:0:0:1"],
    ["a seventh group of ffff alone", "::ffff"],
    ["groups of one to four digits", "1:22:333:4444::"],
  ])("accepts %s", (_, value) => {
    expect(ip(value)).toBe(true);
  });

  it.each([
    ["uppercase digits", "2001:DB8::1"],
    ["a leading zero in a group", "2001:0db8::1"],
    ["a zero group written 00", "2001:db8:00:1:1:1:1:1"],
    ["an unshortened run of two zero groups", "2001:db8:0:0:1:1:1:1"],
    ["the unspecified address unshortened", "0:0:0:0:0:0:0:0"],
    ["a :: for a single zero group", "2001:db8::1:1:1:1:1"],
    ["a :: that is not the longest run", "2001::1:0:0:0:1"],
    ["a :: on the second of two equal runs", "2001:db8:0:0:1::1"],
    ["a zero group beside ::", "2001:db8:0::1"],
    ["two ::", "2001::1::1"],
    ["nine groups", "1:2:3:4:5:6:7:8:9"],
    ["seven groups without ::", "1:2:3:4:5:6:7"],
    ["a group of five digits", "2001:db8::12345"],
    ["a zone index", "fe80::1%eth0"],
    ["a prefix length", "2001:db8::/32"],
  ])("rejects %s", (_, value) => {
    expect(ip(value)).toBe(false);
  });
});

describe("ip-address: dotted IPv4 inside IPv6", () => {
  it("accepts the dotted form in the IPv4-mapped and IPv4-compatible addresses", () => {
    expect(ip("::ffff:192.0.2.1")).toBe(true);
    expect(ip("::ffff:0.0.0.0")).toBe(true);
    expect(ip("::192.0.2.1")).toBe(true);
    // The seventh group is 0x0001, so the address is compatible, not ::1-like.
    expect(ip("::0.1.0.0")).toBe(true);
  });

  it("requires the dotted form for the IPv4-mapped and IPv4-compatible addresses", () => {
    expect(ip("::ffff:c000:201")).toBe(false);
    expect(ip("::c000:201")).toBe(false);
    expect(ip("::ffff:1")).toBe(false);
  });

  it("keeps hexadecimal where the seventh group is zero", () => {
    expect(ip("::1")).toBe(true);
    expect(ip("::0.0.0.1")).toBe(false);
    expect(ip("::0.0.255.255")).toBe(false);
  });

  it("rejects the dotted form in every other address", () => {
    expect(ip("2001:db8::192.0.2.1")).toBe(false);
    expect(ip("::1:192.0.2.1")).toBe(false);
    expect(ip("64:ff9b::192.0.2.1")).toBe(false);
    expect(ip("::FFFF:192.0.2.1")).toBe(false);
    expect(ip("::ffff:192.0.2.01")).toBe(false);
  });
});
