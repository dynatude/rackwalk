// Feature: hall-polish, Property 38: The plain reason and the notification body.
// For all per-item Critical notifications and public declarations, the plain reason is the summary
// of the notification's Health_Rule where the declarations give one, and otherwise each input
// Health_Signal value of the recorded reason written as "<signal> is <value>"; the notification
// body carries the Health_State badge, the kind and name of the entity, the Short_Row_Name, the
// Short_Rack_Name, the Rack_Slot, the plain reason, and the time since arrival; and the details
// carry the Health_Rule identifier and the input values.
//
// **Validates: Requirements 11.8, 11.9, 11.10**
//
// The oracles are written here from the criteria and the glossary, not from the module: the
// summary comes from the ground truth that `arbNotification` records, the name cut from a linear
// scan over the code points (the module searches by halves), and the short names, the Rack_Slot
// text, the Data_Hall label, and the time since arrival from their definitions.
import type { FieldValue, HealthRuleId, ItemKey } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbNotification, type NotificationCase } from "../../test/support/arb/notifications.js";
import { NO_SIGNAL_VALUES_REASON, plainReason } from "../health/reasons.js";
import {
  detailsInputText,
  detailsRuleText,
  ELLIPSIS,
  NAME_LINE_BUDGET,
  type NotificationTextInput,
  notificationBody,
  notificationDetails,
  notificationText,
} from "./overlay-text.js";

const NUM_RUNS = 300;

// ---- Oracles ------------------------------------------------------------------------------------

const width = (text: string): number => Array.from(text).length;

/** A value as the plain reason writes it: a scalar as itself, a list in brackets. */
function valueText(value: FieldValue): string {
  if (!Array.isArray(value)) return String(value);
  return `[${value.map((item) => String(item)).join(", ")}]`;
}

/** The Health_Rule that the notification's reason is read under. */
function effectiveRule(c: NotificationCase): HealthRuleId | undefined {
  return c.rule ?? c.notification.reason.rule;
}

/** Req 11.10: the declared summary, or each input as "<signal> is <value>". */
function expectedPlainReason(c: NotificationCase): string {
  const ruleId = effectiveRule(c);
  const summary = ruleId === undefined ? undefined : c.summaries.get(ruleId);
  if (summary !== undefined) return summary;
  const inputs = c.notification.reason.inputs;
  if (inputs.length === 0) return NO_SIGNAL_VALUES_REASON;
  return inputs.map((input) => `${input.signal} is ${valueText(input.value)}`).join(", ");
}

/** A kind name as shown: underscores as spaces. */
const expectedKind = (kind: string): string => kind.split("_").join(" ");

/**
 * Req 11.8: the whole name where "<kind> <name>" fits the line, and otherwise the longest
 * code-point prefix, trailing white space dropped, that fits with the ellipsis; found by a scan
 * from the longest prefix down.
 */
function expectedName(name: string, kind: string, budget: number): string {
  const room = budget - width(`${kind} `);
  if (width(name) <= room) return name;
  const points = Array.from(name);
  for (let n = points.length - 1; n >= 0; n -= 1) {
    const candidate = `${points.slice(0, n).join("").trimEnd()}${ELLIPSIS}`;
    if (width(candidate) <= room) return candidate;
  }
  return ELLIPSIS;
}

/** Short_Row_Name / Short_Rack_Name: the part after "<Data_Hall id>/", where there is one. */
function expectedShort(id: string, hall: string): string {
  const prefix = `${hall}/`;
  return id.length > prefix.length && id.slice(0, prefix.length) === prefix
    ? id.slice(prefix.length)
    : id;
}

function expectedSlot(firstSlot: number, slotSpan: number): string {
  return slotSpan === 1 ? `slot ${firstSlot}` : `slots ${firstSlot}–${firstSlot + slotSpan - 1}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function expectedAge(elapsed: number): string {
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

// ---- The inputs of the module -------------------------------------------------------------------

function textInput(c: NotificationCase): NotificationTextInput {
  return {
    declarations: c.declarations,
    arrivedAt: c.arrivedAt,
    now: c.now,
    ...(c.rule === undefined ? {} : { rule: c.rule }),
    ...(c.location === undefined ? {} : { location: c.location }),
    ...(c.names.size === 0 ? {} : { nameOf: (key: ItemKey) => c.names.get(key) ?? key }),
    ...(c.nameBudget === undefined ? {} : { nameBudget: c.nameBudget }),
  };
}

// ---- The property -------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 38: The plain reason and the notification body", () => {
  it("writes the plain reason, the body, and the details from the notification and its declarations", () => {
    let withSummary = 0;
    let withoutSummary = 0;
    fc.assert(
      fc.property(arbNotification(), (c) => {
        const n = c.notification;
        const ruleId = effectiveRule(c);
        if (ruleId !== undefined && c.summaries.has(ruleId)) withSummary += 1;
        else withoutSummary += 1;

        // Req 11.10: the plain reason.
        const reason = expectedPlainReason(c);
        expect(plainReason(n.reason, c.declarations, c.rule ?? n.reason.rule)).toBe(reason);

        // Req 11.8: the body.
        const input = textInput(c);
        const body = notificationBody(n, input);
        const hall = n.dataHall.id;
        const kind = expectedKind(n.equipmentKind);
        const budget = c.nameBudget ?? NAME_LINE_BUDGET;
        expect(body.badge).toBe("Critical");
        expect(body.kind).toBe(kind);
        expect(body.fullName).toBe(n.entityName);
        expect(body.name).toBe(expectedName(n.entityName, kind, budget));
        if (width(`${kind} ${ELLIPSIS}`) <= budget) {
          // The kind and the shown name take one line.
          expect(width(`${body.kind} ${body.name}`)).toBeLessThanOrEqual(budget);
        }
        if (body.name !== n.entityName) {
          expect(body.name.endsWith(ELLIPSIS)).toBe(true);
          expect(n.entityName.startsWith(body.name.slice(0, -ELLIPSIS.length))).toBe(true);
        }
        expect(body.dataHall).toBe(
          n.dataHall.listed
            ? `${n.dataHall.regionName} (${n.dataHall.connectionName})`
            : n.dataHall.id,
        );
        const location = c.location;
        expect(body.rack).toBe(expectedShort(location?.rack ?? n.rack, hall));
        expect(body.row).toBe(
          location === undefined ? undefined : expectedShort(location.row, hall),
        );
        expect(body.slot).toBe(
          location === undefined ? undefined : expectedSlot(location.firstSlot, location.slotSpan),
        );
        expect(body.reason).toBe(reason);
        expect(body.age).toBe(expectedAge(c.now - c.arrivedAt));

        // The one-line text of the notification carries every part of the body.
        const text = notificationText(n, input);
        expect(text.startsWith("Critical")).toBe(true);
        expect(text).toContain(`${kind} ${n.entityName}`);
        if (body.row !== undefined) expect(text).toContain(`Row ${body.row}`);
        expect(text).toContain(`Rack ${body.rack}`);
        if (body.slot !== undefined) expect(text).toContain(body.slot);
        expect(text).toContain(reason);
        expect(text).toContain(body.age);

        // Req 11.9: the details.
        const details = notificationDetails(n, input);
        expect(details.rule).toBe(ruleId);
        expect(detailsRuleText(details)).toContain(ruleId ?? "not recorded");
        expect(details.inputs).toEqual(
          n.reason.inputs.map((signal) => ({
            itemKey: signal.itemKey,
            itemName: c.names.get(signal.itemKey) ?? signal.itemKey,
            signal: signal.signal,
            value: signal.value,
          })),
        );
        for (const shown of details.inputs) {
          const line = detailsInputText(shown);
          expect(line).toContain(shown.signal);
          const values = Array.isArray(shown.value) ? shown.value : [shown.value];
          for (const value of values) expect(line).toContain(String(value));
        }
      }),
      { numRuns: NUM_RUNS },
    );
    // Both sides of Req 11.10 were exercised.
    expect(withSummary).toBeGreaterThan(0);
    expect(withoutSummary).toBeGreaterThan(0);
  });
});
