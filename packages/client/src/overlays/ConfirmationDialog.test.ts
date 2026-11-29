// @vitest-environment happy-dom
// DOM tests of the Confirmation_Dialog (vm-operations tasks.md, task 9.13; Req 4.1 to 4.5, 4.7,
// 4.9, 8.1): the content for a VM, a Host, and an Extension Operation on a Component, the typed-name
// gate, the confirm and cancel controls, the control that acknowledges a changed state, the focus
// trap, Escape, and focus returning to the control that opened the dialog. The dialog renders the
// state of the real `confirmation-model.ts`; the gating rules themselves are tested there.
import { signal } from "@preact/signals";
import type { ComponentKey, EntityKey, OperationPublic, PowerState } from "@rackwalk/contract";
import { COMPUTE_KINDS } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  DISCONNECT,
  ENTER_MAINTENANCE,
  POWER_OFF,
  VIF_KIND,
} from "../../test/support/operations-hall.js";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  mount,
  query,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import {
  acknowledgeStateChange,
  type ConfirmationOutcome,
  type ConfirmationTarget,
  confirmOperation,
  onStateChange,
  requestOperation,
  typeTargetName,
} from "../operations/confirmation-model.js";
import type { OpenDialog } from "../operations/operations-controller.js";
import { CONFIRMATION_TEXTS, ConfirmationDialog } from "./ConfirmationDialog.js";

afterEach(cleanUpOverlays);

const LOCATION = { dataHall: "region-1 (Lab)", row: "Row 2", rack: "Rack 7", rackSlots: [12] };

const vm: ConfirmationTarget = {
  key: "c1:vm-run" as EntityKey,
  kind: COMPUTE_KINDS.vm,
  name: "web-01",
  identifier: "i-1",
  fields: { powerState: "Running" },
  groupEntities: [],
  location: LOCATION,
};

const host: ConfirmationTarget = {
  key: "c1:host-1" as EntityKey,
  kind: COMPUTE_KINDS.host,
  name: "esx-01",
  identifier: "h-1",
  fields: { maintenanceMode: false },
  groupEntities: [],
  location: { ...LOCATION, rack: "Rack 8", rackSlots: [3, 4] },
};

const vif: ConfirmationTarget = {
  key: "c1:vif-1" as ComponentKey,
  kind: VIF_KIND,
  name: "eth0",
  identifier: "eni-1",
  fields: { connectionState: "Connected", mac: "02:00:00:00:00:01" },
  entity: { name: "web-01", fields: { powerState: "Running" } },
  groupEntities: [],
  location: LOCATION,
};

/**
 * Mounts the dialog for `decl` on `target` with an invoker button before it, wired to the model as
 * the operations controller wires it. Closing the dialog unmounts it.
 */
function setup(decl: OperationPublic, target: ConfirmationTarget, vms: readonly PowerState[] = []) {
  const route = requestOperation(decl, target, vms);
  if (route.action !== "confirm") throw new Error("expected a dialog");
  const invoker = document.createElement("button");
  invoker.textContent = "Open";
  document.body.append(invoker);
  invoker.focus();
  const dialog = signal<OpenDialog | null>({ state: route.dialog, decl, invoker });
  const outcomes: (ConfirmationOutcome | "cancelled")[] = [];
  const set = (change: (open: OpenDialog) => OpenDialog["state"]) => {
    const open = dialog.peek();
    if (open !== null) dialog.value = { ...open, state: change(open) };
  };
  const root = mount(
    h(() => {
      const open = dialog.value;
      if (open === null) return null;
      return h(ConfirmationDialog, {
        dialog: open,
        onTypeName: (text) => set((o) => typeTargetName(o.state, text)),
        onAcknowledge: () => set((o) => acknowledgeStateChange(o.state)),
        onConfirm: () => {
          const outcome = confirmOperation(dialog.peek()?.state ?? route.dialog);
          if (outcome === undefined) return;
          outcomes.push(outcome);
          dialog.value = null;
        },
        onCancel: () => {
          outcomes.push("cancelled");
          dialog.value = null;
        },
      });
    }, null),
  );
  return { root, dialog, invoker, outcomes, set };
}

/** The `dt` and `dd` texts of the dialog, as label-value pairs. */
function rows(root: HTMLElement): [string, string][] {
  const dl = query(root, "dl");
  return [...dl.querySelectorAll("dt")].map((dt) => [
    textOf(dt),
    textOf(dt.nextElementSibling ?? dt),
  ]);
}

function key(target: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  update(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const confirmButton = (root: HTMLElement) => buttonByText(root, CONFIRMATION_TEXTS.confirm);
const cancelButton = (root: HTMLElement) => buttonByText(root, CONFIRMATION_TEXTS.cancel);

describe("Confirmation_Dialog content (Req 4.1, 4.2, 4.9)", () => {
  it("names the VM, its identifier, location, state, and impact, focusing the first control", async () => {
    const { root } = setup(POWER_OFF, vm);
    const dialog = query(root, '[role="dialog"]');
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(textOf(query(dialog, "h2"))).toBe("Confirm Power Off");
    expect(rows(root)).toEqual([
      ["Target", "VM web-01"],
      ["Identifier", "i-1"],
      ["Location", "region-1 (Lab), Row 2, Rack 7, Rack_Slot 12"],
      ["Current state", "Running"],
    ]);
    expect(textOf(dialog)).toContain(POWER_OFF.impactStatement ?? "");
    expect(root.querySelector("input")).toBeNull();
    expect(confirmButton(root).disabled).toBe(false);
    expect(document.activeElement).toBe(cancelButton(root));
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("shows the Host's VM counts and gates Confirm on the typed name", () => {
    const { root, outcomes, invoker } = setup(ENTER_MAINTENANCE, host, [
      "Running",
      "Running",
      "Stopped",
    ]);
    expect(rows(root)).toEqual([
      ["Target", "Host esx-01"],
      ["Identifier", "h-1"],
      ["Location", "region-1 (Lab), Row 2, Rack 8, Rack_Slots 3 to 4"],
      ["Current state", "No"],
    ]);
    expect(textOf(root)).toContain("The Host runs 3 VMs, 2 of them Running.");
    const input = query<HTMLInputElement>(root, "input");
    expect(textOf(query(root, `label[for="${input.id}"]`))).toBe("Type esx-01 to confirm");
    expect(document.activeElement).toBe(input);
    expect(confirmButton(root).disabled).toBe(true);

    const type = (text: string) =>
      update(() => {
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    type("esx-0");
    expect(confirmButton(root).disabled).toBe(true);
    update(() => confirmButton(root).click());
    expect(outcomes).toEqual([]);
    type("esx-01");
    expect(confirmButton(root).disabled).toBe(false);
    update(() => confirmButton(root).click());
    expect(outcomes).toEqual([
      {
        action: "send",
        request: { operation: ENTER_MAINTENANCE.name, target: host.key, confirmed: true },
      },
    ]);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(invoker);
  });

  it("names the Component, its entity, and the filled impact for an Extension Operation", () => {
    const { root } = setup(DISCONNECT, vif);
    expect(textOf(query(root, "h2"))).toBe("Confirm Disconnect Interface");
    expect(rows(root)).toEqual([
      ["Target", "Virtual Interface eth0"],
      ["Entity", "web-01"],
      ["Location", "region-1 (Lab), Row 2, Rack 7, Rack_Slot 12"],
      ["Current state", "Connected"],
    ]);
    expect(textOf(root)).toContain("02:00:00:00:00:01 passes no new traffic.");
  });
});

describe("Confirmation_Dialog actions and keyboard (Req 4.3, 4.4, 4.7, 8.1)", () => {
  it("cancels with the Cancel control and returns focus to the invoker", () => {
    const { root, outcomes, invoker } = setup(POWER_OFF, vm);
    update(() => cancelButton(root).click());
    expect(outcomes).toEqual(["cancelled"]);
    expect(document.activeElement).toBe(invoker);
  });

  it("cancels on Escape, keeping the keys inside the dialog", () => {
    const { root, outcomes, invoker } = setup(POWER_OFF, vm);
    const reached: string[] = [];
    const listener = (event: KeyboardEvent) => reached.push(event.key);
    document.addEventListener("keydown", listener);
    try {
      key(cancelButton(root), { key: "w" });
      expect(outcomes).toEqual([]);
      const escapeKey = key(cancelButton(root), { key: "Escape" });
      expect(escapeKey.defaultPrevented).toBe(true);
      expect(reached).toEqual([]);
    } finally {
      document.removeEventListener("keydown", listener);
    }
    expect(outcomes).toEqual(["cancelled"]);
    expect(document.activeElement).toBe(invoker);
  });

  it("keeps Tab and Shift+Tab within the dialog's controls", () => {
    const { root } = setup(POWER_OFF, vm);
    const first = cancelButton(root);
    const last = confirmButton(root);
    last.focus();
    const forward = key(last, { key: "Tab" });
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    const back = key(first, { key: "Tab", shiftKey: true });
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
    // Between the ends, the browser moves focus.
    first.focus();
    expect(key(first, { key: "Tab" }).defaultPrevented).toBe(false);
  });

  it("asks the User to review a changed state before Confirm is enabled again", () => {
    const { root, set, outcomes } = setup(POWER_OFF, vm);
    update(() =>
      set((open) =>
        onStateChange(open.state, open.decl, { ...vm, fields: { powerState: "Suspended" } }),
      ),
    );
    const alert = query(root, '[role="alert"]');
    expect(textOf(alert)).toContain(
      "The state of the target changed to Suspended. Review it and confirm again.",
    );
    expect(rows(root).at(-1)).toEqual(["Current state", "Suspended"]);
    expect(confirmButton(root).disabled).toBe(true);
    const acknowledge = buttonByText(root, CONFIRMATION_TEXTS.acknowledge);
    acknowledge.focus();
    update(() => acknowledge.click());
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(cancelButton(root));
    expect(confirmButton(root).disabled).toBe(false);
    update(() => confirmButton(root).click());
    expect(outcomes).toEqual([
      { action: "send", request: { operation: POWER_OFF.name, target: vm.key, confirmed: true } },
    ]);
  });
});
