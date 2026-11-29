import type { ConnectionId, EntityKey, OperationName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { SessionKey } from "../auth/session-store.js";
import { PERMISSION_CACHE_EXPIRY_MS, PermissionCache } from "./permission-cache.js";

const s1 = "s1" as SessionKey;
const s2 = "s2" as SessionKey;
const c1 = "c1" as ConnectionId;
const c2 = "c2" as ConnectionId;
const vm = "c1:vm-1" as EntityKey;
const powerOn = "Power_On" as OperationName;
const reboot = "Reboot" as OperationName;

function setup() {
  const clock = { time: 1_000_000, now: () => clock.time };
  return { clock, cache: new PermissionCache(clock) };
}

describe("PermissionCache", () => {
  it("returns undefined for a pair never determined", () => {
    const { cache } = setup();
    expect(cache.get(s1, c1, vm, powerOn)).toBeUndefined();
  });

  it("returns a determined Operation_Permission for less than 5 minutes", () => {
    const { clock, cache } = setup();
    cache.set(s1, c1, vm, powerOn, "Permitted");
    clock.time += PERMISSION_CACHE_EXPIRY_MS - 1;
    expect(cache.get(s1, c1, vm, powerOn)).toBe("Permitted");
    clock.time += 1;
    expect(cache.get(s1, c1, vm, powerOn)).toBeUndefined();
  });

  it("restarts the expiry when the Operation_Permission is determined again, as by Req 7.6", () => {
    const { clock, cache } = setup();
    cache.set(s1, c1, vm, powerOn, "Permitted");
    clock.time += 4 * 60 * 1000;
    cache.set(s1, c1, vm, powerOn, "Refused");
    clock.time += 4 * 60 * 1000;
    expect(cache.get(s1, c1, vm, powerOn)).toBe("Refused");
  });

  it("keeps Sessions, Cloud_Connections, and Operations apart", () => {
    const { cache } = setup();
    cache.set(s1, c1, vm, powerOn, "Permitted");
    expect(cache.get(s2, c1, vm, powerOn)).toBeUndefined();
    expect(cache.get(s1, c2, vm, powerOn)).toBeUndefined();
    expect(cache.get(s1, c1, vm, reboot)).toBeUndefined();
  });

  it("drops only the pair's entries on `connected`", () => {
    const { cache } = setup();
    cache.set(s1, c1, vm, powerOn, "Permitted");
    cache.set(s1, c2, vm, powerOn, "Refused");
    cache.set(s2, c1, vm, powerOn, "Unknown");
    cache.connected(s1, c1);
    expect(cache.get(s1, c1, vm, powerOn)).toBeUndefined();
    expect(cache.get(s1, c2, vm, powerOn)).toBe("Refused");
    expect(cache.get(s2, c1, vm, powerOn)).toBe("Unknown");
  });

  it("drops every entry of a Session when it ends", () => {
    const { cache } = setup();
    cache.set(s1, c1, vm, powerOn, "Permitted");
    cache.set(s1, c2, vm, reboot, "Permitted");
    cache.set(s2, c1, vm, powerOn, "Permitted");
    cache.endSession(s1);
    expect(cache.get(s1, c1, vm, powerOn)).toBeUndefined();
    expect(cache.get(s1, c2, vm, reboot)).toBeUndefined();
    expect(cache.get(s2, c1, vm, powerOn)).toBe("Permitted");
  });
});
