// Unit tests of the address forms of the readers and the generator (network-topology Req 10.11;
// design choice 3): provider MAC and IP addresses become the text forms that `matchesTextForm`
// checks, and text that is no such address gives `undefined`.
import { matchesTextForm } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { canonicalIp, canonicalMac } from "./addresses.js";

describe("canonicalMac", () => {
  it.each([
    ["0a:1b:2c:3d:4e:5f", "0a:1b:2c:3d:4e:5f"],
    ["0A:1B:2C:3D:4E:5F", "0a:1b:2c:3d:4e:5f"],
    ["0A-1B-2C-3D-4E-5F", "0a:1b:2c:3d:4e:5f"],
    ["0a-1B-2c-3D-4e-5F", "0a:1b:2c:3d:4e:5f"],
    ["  02:00:5e:10:00:01\n", "02:00:5e:10:00:01"],
  ])("writes %j as %j", (text, expected) => {
    const mac = canonicalMac(text);
    expect(mac).toBe(expected);
    expect(matchesTextForm("mac-address", mac ?? "")).toBe(true);
  });

  it.each([
    "",
    "0a:1b:2c:3d:4e",
    "0a:1b:2c:3d:4e:5f:60",
    "0a:1b-2c:3d:4e:5f",
    "0a1b.2c3d.4e5f",
    "0a1b2c3d4e5f",
    "0g:1b:2c:3d:4e:5f",
    "a:1b:2c:3d:4e:5f",
    "0a:1b:2c:3d:4e:5f:",
  ])("gives undefined for %j", (text) => {
    expect(canonicalMac(text)).toBeUndefined();
  });
});

describe("canonicalIp", () => {
  it.each([
    ["10.0.0.1", "10.0.0.1"],
    ["0.0.0.0", "0.0.0.0"],
    ["255.255.255.255", "255.255.255.255"],
    [" 192.168.1.20 ", "192.168.1.20"],
  ])("keeps the IPv4 address %j as %j", (text, expected) => {
    const ip = canonicalIp(text);
    expect(ip).toBe(expected);
    expect(matchesTextForm("ip-address", ip ?? "")).toBe(true);
  });

  it.each([
    ["2001:0DB8:0000:0000:0000:0000:0000:0001", "2001:db8::1"],
    ["2001:db8::0:1", "2001:db8::1"],
    ["FE80::ABCD", "fe80::abcd"],
    ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"],
    ["1:0:0:2:0:0:0:3", "1:0:0:2::3"],
    ["2001:db8:0:1:1:1:1:1", "2001:db8:0:1:1:1:1:1"],
    ["0:0:0:0:0:0:0:0", "::"],
    ["::", "::"],
    ["::1", "::1"],
    ["1::", "1::"],
    ["::ffff:192.0.2.1", "::ffff:192.0.2.1"],
    ["0:0:0:0:0:FFFF:C000:0201", "::ffff:192.0.2.1"],
    ["::c000:201", "::192.0.2.1"],
    ["::0.0.0.2", "::2"],
    ["64:ff9b::192.0.2.33", "64:ff9b::c000:221"],
  ])("writes the IPv6 address %j as %j", (text, expected) => {
    const ip = canonicalIp(text);
    expect(ip).toBe(expected);
    expect(matchesTextForm("ip-address", ip ?? "")).toBe(true);
  });

  it.each([
    "",
    "010.0.0.1",
    "10.0.0.01",
    "256.1.1.1",
    "10.0.0",
    "10.0.0.1.5",
    "10.0.0.1/24",
    "10.0.0.-1",
    "1.2.3.a",
    "2001:db8::/32",
    "fe80::1%eth0",
    "[::1]",
    "1::2::3",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3:4:5:6:7",
    "1:2:3:4:5:6:7::8",
    "12345::1",
    "2001:db8::g",
    "::ffff:1.2.3.04",
    "::ffff:1.2.3",
    ":1:2:3:4:5:6:7",
  ])("gives undefined for %j", (text) => {
    expect(canonicalIp(text)).toBeUndefined();
  });
});
