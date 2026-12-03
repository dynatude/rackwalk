// Unit tests of the client permission requests (vm-operations tasks.md, task 9.5; Requirement 6,
// criterion 5): asked when a view opens, again every 5 minutes while it stays open, and never
// after it closes.
import type {
  EntityKey,
  OperationName,
  OperationPermission,
  PermissionsRequestBody,
  PermissionsResponse,
} from "@rackwalk/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPermissionsStore,
  MAX_PERMISSION_TARGETS,
  PERMISSION_REFRESH_MS,
  type PermissionTarget,
} from "./permissions.js";

const vm1 = "conn/vm/1" as EntityKey;
const vm2 = "conn/vm/2" as EntityKey;
const powerOff = "Power_Off" as OperationName;
const reboot = "Reboot" as OperationName;

interface Call {
  body: PermissionsRequestBody;
  resolve(response: PermissionsResponse): void;
  reject(error: unknown): void;
}

function fakeFetch() {
  const calls: Call[] = [];
  const fetchPermissions = (body: PermissionsRequestBody): Promise<PermissionsResponse> =>
    new Promise((resolve, reject) => {
      calls.push({ body, resolve, reject });
    });
  return { calls, fetchPermissions };
}

function answer(
  ...entries: [PermissionTarget, OperationName, OperationPermission][]
): PermissionsResponse {
  return {
    permissions: entries.map(([target, operation, permission]) => ({
      target,
      operation,
      permission,
    })),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createPermissionsStore", () => {
  it("asks when a view opens and every 5 minutes until it closes", async () => {
    const fetch = fakeFetch();
    const store = createPermissionsStore({ fetchPermissions: fetch.fetchPermissions });
    const view = store.open([vm1, vm2]);
    expect(fetch.calls.map((c) => c.body)).toEqual([{ targets: [vm1, vm2] }]);

    await vi.advanceTimersByTimeAsync(PERMISSION_REFRESH_MS - 1);
    expect(fetch.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(PERMISSION_REFRESH_MS);
    expect(fetch.calls).toHaveLength(3);

    view.close();
    view.refresh();
    await vi.advanceTimersByTimeAsync(3 * PERMISSION_REFRESH_MS);
    expect(fetch.calls).toHaveLength(3);
  });

  it("stores the answered permissions and notifies listeners", async () => {
    const fetch = fakeFetch();
    const store = createPermissionsStore({ fetchPermissions: fetch.fetchPermissions });
    const listener = vi.fn();
    store.subscribe(listener);
    store.open([vm1]);
    expect(store.permission(vm1, powerOff)).toBeUndefined();

    fetch.calls[0]?.resolve(answer([vm1, powerOff, "Refused"], [vm1, reboot, "Permitted"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.permission(vm1, powerOff)).toBe("Refused");
    expect(store.permission(vm1, reboot)).toBe("Permitted");
    expect(listener).toHaveBeenCalledTimes(1);

    // The same answer again changes nothing; a new answer replaces the old one per target.
    await vi.advanceTimersByTimeAsync(PERMISSION_REFRESH_MS);
    fetch.calls[1]?.resolve(answer([vm1, powerOff, "Refused"], [vm1, reboot, "Permitted"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(PERMISSION_REFRESH_MS);
    fetch.calls[2]?.resolve(answer([vm1, powerOff, "Unknown"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.permission(vm1, powerOff)).toBe("Unknown");
    expect(store.permission(vm1, reboot)).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("records when each known permission was determined (hall-polish Req 36.3)", async () => {
    const fetch = fakeFetch();
    let clock = 1_000;
    const store = createPermissionsStore({
      fetchPermissions: fetch.fetchPermissions,
      now: () => clock,
    });
    store.open([vm1]);
    expect(store.determinedAt(vm1, powerOff)).toBeUndefined();
    clock = 2_000;
    fetch.calls[0]?.resolve(answer([vm1, powerOff, "Permitted"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.determinedAt(vm1, powerOff)).toBe(2_000);
    expect(store.determinedAt(vm1, reboot)).toBeUndefined();

    // A later answer, even an unchanged one, renews the time.
    await vi.advanceTimersByTimeAsync(PERMISSION_REFRESH_MS);
    clock = 9_000;
    fetch.calls[1]?.resolve(answer([vm1, powerOff, "Permitted"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.determinedAt(vm1, powerOff)).toBe(9_000);
  });

  it("leaves out targets without a Cloud_Identity and asks nothing when none is left", () => {
    const fetch = fakeFetch();
    const store = createPermissionsStore({
      fetchPermissions: fetch.fetchPermissions,
      hasCloudIdentity: (target) => target === vm2,
    });
    store.open([vm1]);
    expect(fetch.calls).toHaveLength(0);
    store.open([vm1, vm2]);
    expect(fetch.calls.map((c) => c.body)).toEqual([{ targets: [vm2] }]);
  });

  it("splits more than 200 targets over several requests", () => {
    const fetch = fakeFetch();
    const store = createPermissionsStore({ fetchPermissions: fetch.fetchPermissions });
    const targets = Array.from(
      { length: MAX_PERMISSION_TARGETS + 1 },
      (_, i) => `c/vm/${i}` as EntityKey,
    );
    store.open(targets);
    expect(fetch.calls.map((c) => c.body.targets.length)).toEqual([MAX_PERMISSION_TARGETS, 1]);
  });

  it("ignores an older answer that arrives after a newer request, and keeps values on failure", async () => {
    const fetch = fakeFetch();
    const onError = vi.fn();
    const store = createPermissionsStore({ fetchPermissions: fetch.fetchPermissions, onError });
    const view = store.open([vm1]);
    view.refresh();
    fetch.calls[1]?.resolve(answer([vm1, powerOff, "Permitted"]));
    fetch.calls[0]?.resolve(answer([vm1, powerOff, "Refused"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.permission(vm1, powerOff)).toBe("Permitted");

    view.refresh();
    fetch.calls[2]?.reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.permission(vm1, powerOff)).toBe("Permitted");
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("dispose stops every view and forgets the permissions", async () => {
    const fetch = fakeFetch();
    const store = createPermissionsStore({ fetchPermissions: fetch.fetchPermissions });
    store.open([vm1]);
    fetch.calls[0]?.resolve(answer([vm1, powerOff, "Permitted"]));
    await vi.advanceTimersByTimeAsync(0);
    store.dispose();
    expect(store.permission(vm1, powerOff)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(PERMISSION_REFRESH_MS);
    expect(fetch.calls).toHaveLength(1);
  });
});
