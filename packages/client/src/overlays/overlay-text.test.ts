// Unit tests of the notification body (hall-polish tasks.md, task 32.4; Req 11.8 to 11.10): the
// one-line cut of the entity name, the time since arrival, the body's parts with and without a
// Health_Rule summary and a location, and the details.
import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthRuleId,
  KindName,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { CriticalEquipmentNotification } from "../health/notifications.js";
import {
  CHARACTER_MEASURE,
  cutToOneLine,
  detailsInputText,
  detailsRuleText,
  ELLIPSIS,
  NAME_LINE_BUDGET,
  notificationBody,
  notificationDetails,
  notificationPlaceText,
  notificationText,
  timeSinceText,
} from "./overlay-text.js";

const HALL = "c1:us-east-1" as DataHallId;
const VM = "c1:vm-1" as EntityKey;
const MIN = 60_000;

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  {
    name: "Compute",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
    healthRuleSummaries: { "vm-status-fault": "Status check reports a fault" },
  },
];

function notification(
  overrides: Partial<CriticalEquipmentNotification> = {},
): CriticalEquipmentNotification {
  return {
    kind: "critical-equipment",
    id: "n1",
    connectionId: "c1" as ConnectionId,
    equipmentKind: "VM_Server" as KindName,
    entityName: "web-01",
    dataHall: { id: HALL, listed: true, regionName: "us-east-1", connectionName: "Lab" },
    rack: `${HALL}/row-2/rack-12` as RackId,
    reason: {
      rule: "vm-status-fault" as HealthRuleId,
      inputs: [{ itemKey: VM, signal: "status", value: "fault" }],
    },
    ...overrides,
  };
}

describe("cutToOneLine", () => {
  it("keeps a text that fits and cuts a longer one to a prefix ending in an ellipsis", () => {
    expect(cutToOneLine("web-01", 6)).toBe("web-01");
    expect(cutToOneLine("web-server-0001", 8)).toBe(`web-ser${ELLIPSIS}`);
    expect(cutToOneLine("web server 0001", 5)).toBe(`web${ELLIPSIS}`);
    expect(cutToOneLine("web", 0)).toBe(ELLIPSIS);
  });

  it("measures with the given measure, by code points", () => {
    const wide = (text: string) => [...text].reduce((w, c) => w + (c === "W" ? 2 : 1), 0);
    expect(cutToOneLine("WWWWab", 5, wide)).toBe(`WW${ELLIPSIS}`);
    expect(cutToOneLine("😀😀😀😀", 3)).toBe(`😀😀${ELLIPSIS}`);
  });
});

describe("timeSinceText", () => {
  it("writes the time since arrival in minutes, hours, and days", () => {
    expect(timeSinceText(0)).toBe("just now");
    expect(timeSinceText(MIN - 1)).toBe("just now");
    expect(timeSinceText(5 * MIN)).toBe("5 min ago");
    expect(timeSinceText(125 * MIN)).toBe("2 h ago");
    expect(timeSinceText(24 * 60 * MIN)).toBe("1 day ago");
    expect(timeSinceText(3 * 24 * 60 * MIN)).toBe("3 days ago");
  });
});

describe("notificationBody (Req 11.8, 11.10)", () => {
  const location = {
    row: `${HALL}/row-2` as RowId,
    rowPosition: 2,
    rack: `${HALL}/row-2/rack-12` as RackId,
    rackPosition: 12,
    firstSlot: 4,
    slotSpan: 1,
  };

  it("holds the badge, kind, name, short names, slot, summary, and time since arrival", () => {
    const body = notificationBody(notification(), {
      declarations: DECLARATIONS,
      location,
      zoneLabel: "westeurope zone 2",
      arrivedAt: 0,
      now: 3 * MIN,
    });
    expect(body).toEqual({
      badge: "Critical",
      kind: "VM Server",
      name: "web-01",
      fullName: "web-01",
      dataHall: "us-east-1 (Lab)",
      row: "row-2",
      zone: "westeurope zone 2",
      rack: "row-2/rack-12",
      slot: "slot 4",
      reason: "Status check reports a fault",
      age: "3 min ago",
    });
    // The Zone_Label beside the Short_Row_Name (hall-polish Requirement 41, criterion 6).
    expect(notificationPlaceText(body)).toBe(
      "Row row-2 (westeurope zone 2), Rack row-2/rack-12, slot 4, us-east-1 (Lab)",
    );
  });

  it("writes the input values without a summary, and the Rack only without a location", () => {
    const body = notificationBody(
      notification({ reason: { inputs: [{ itemKey: VM, signal: "status", value: "fault" }] } }),
      { declarations: DECLARATIONS, arrivedAt: 0, now: 0 },
    );
    expect(body.reason).toBe("status is fault");
    expect(body.row).toBeUndefined();
    expect(body.slot).toBeUndefined();
    expect(notificationPlaceText(body)).toBe("Rack row-2/rack-12, us-east-1 (Lab)");
    // A resolved rule of the determining item gives its summary.
    const resolved = notificationBody(notification({ reason: { inputs: [], determinedBy: VM } }), {
      declarations: DECLARATIONS,
      rule: "vm-status-fault" as HealthRuleId,
      arrivedAt: 0,
      now: 0,
    });
    expect(resolved.reason).toBe("Status check reports a fault");
  });

  it("cuts the name so that the kind and the name fit one line", () => {
    const long = "a-very-long-virtual-machine-name-that-wraps";
    const body = notificationBody(notification({ entityName: long }), {
      declarations: [],
      arrivedAt: 0,
      now: 0,
    });
    expect(body.fullName).toBe(long);
    expect(body.name.endsWith(ELLIPSIS)).toBe(true);
    expect(long.startsWith(body.name.slice(0, -1))).toBe(true);
    expect(CHARACTER_MEASURE(`${body.kind} ${body.name}`)).toBeLessThanOrEqual(NAME_LINE_BUDGET);
    // The one-line text keeps the whole name.
    expect(
      notificationText(notification({ entityName: long }), {
        declarations: [],
        arrivedAt: 0,
        now: 0,
      }),
    ).toContain(long);
  });
});

describe("notificationDetails (Req 11.9)", () => {
  it("holds the Health_Rule identifier and the input values with their items", () => {
    const details = notificationDetails(notification(), { nameOf: () => "web-01" });
    expect(details).toEqual({
      rule: "vm-status-fault",
      inputs: [{ itemKey: VM, itemName: "web-01", signal: "status", value: "fault" }],
    });
    expect(detailsRuleText(details)).toBe("Health_Rule: vm-status-fault");
    expect(detailsInputText(details.inputs[0] ?? (undefined as never))).toBe(
      "status = fault (web-01)",
    );
    const none = notificationDetails(notification({ reason: { inputs: [] } }), {});
    expect(detailsRuleText(none)).toBe("Health_Rule: not recorded");
  });
});
