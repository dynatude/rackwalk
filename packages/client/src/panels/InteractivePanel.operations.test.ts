// @vitest-environment happy-dom
// DOM tests of the Operation entries of the panel in Interactive_Mode (vm-operations tasks.md, task
// 9.13; Req 2.1, 2.2, 2.4 to 2.8, 5.2, 8.1, 8.3): the offered and not-permitted entries of a
// Front_Panel, a Rear_Panel, and the details of a selected Component, the Cloud_Identity name, the
// Cloud_Sign_In control, the active Operations, and keyboard-only use of the controls. The model's
// offering rules are tested in `panel-model.test.ts`; these tests check what the panel renders.
import { signal } from "@preact/signals";
import type {
  ConnectionId,
  EntityKey,
  LinkKey,
  OperationId,
  OperationPermission,
  PanelFace,
} from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  DISCONNECT,
  HOST,
  labIdentity,
  operationsHallResponse,
  operationsListResponse,
  POWER_OFF,
  REBOOT,
  SIGN_IN,
  VIF,
  VM_RUN,
} from "../../test/support/operations-hall.js";
import {
  buttonByText,
  cleanUpOverlays,
  LAB,
  LAB_HALL,
  mount,
  query,
  storeHarness,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import { connectLabel } from "../overlays/account-panel-model.js";
import type { OperationTargetKey } from "../state/displayed-state.js";
import { InteractivePanel } from "./InteractivePanel.js";
import type { OperationPick } from "./OperationControls.js";
import {
  OPERATION_TEXTS,
  type OperationContext,
  PANEL_CONTROLS,
  runsAsText,
} from "./panel-model.js";

afterEach(cleanUpOverlays);

function context(
  state: "connected" | "none",
  permissions: Record<string, OperationPermission> = {},
): OperationContext {
  return {
    identities: [labIdentity(state)],
    permission: (target, operation) => permissions[`${target}/${operation}`] ?? "Permitted",
    authenticationFailed: new Set<ConnectionId>(),
  };
}

function setup(
  ctx: OperationContext,
  face: PanelFace,
  options: {
    now?: () => number;
    hall?: ReturnType<typeof operationsHallResponse>;
    onPowerButton?: (key: EntityKey) => void;
  } = {},
) {
  const { store } = storeHarness();
  receiveList(store, operationsListResponse());
  store.openDataHall(LAB_HALL);
  receiveHall(store, options.hall ?? operationsHallResponse());
  store.enterInteractive(VM_RUN, face);
  const picks: OperationPick[] = [];
  const signIns: ConnectionId[] = [];
  const targets: (readonly OperationTargetKey[])[] = [];
  const root = mount(
    h(InteractivePanel, {
      store,
      anchor: signal(null),
      viewport: signal({ width: 1280, height: 720 }),
      drawnLinks: signal<ReadonlySet<LinkKey>>(new Set()),
      onGoToRearPanel: () => {},
      operations: signal(ctx),
      onOperation: (pick) => picks.push(pick),
      onCloudSignIn: (id) => signIns.push(id),
      onOperationTargets: (list) => {
        targets.push(list);
        return undefined;
      },
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.onPowerButton === undefined ? {} : { onPowerButton: options.onPowerButton }),
    }),
  );
  return { store, root, picks, signIns, targets };
}

function operationButtons(root: ParentNode): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>("button.rw-operation")];
}

/** A control that a keyboard reaches with Tab and activates with Enter or Space. */
function expectKeyboardControl(button: HTMLElement): void {
  expect(button.tagName).toBe("BUTTON");
  expect(button.tabIndex).toBe(0);
  button.focus();
  expect(document.activeElement).toBe(button);
}

describe("the Power_Button control of the Front_Panel (hall-polish Req 36.10, 36.16)", () => {
  it("comes first among the Operation controls of a VM_Server, and Enter presses it", () => {
    const pressed: EntityKey[] = [];
    const { store, root } = setup(context("connected"), "front", {
      onPowerButton: (key) => pressed.push(key),
    });
    const section = query(root, `section[aria-label="${OPERATION_TEXTS.heading}"]`);
    const buttons = [...section.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons[0]?.getAttribute("data-focus-id")).toContain(PANEL_CONTROLS.powerButton);
    expect(textOf(buttons[0] as HTMLButtonElement)).toBe("Power_Button (Running)");
    expect(buttons[1]?.classList.contains("rw-operation")).toBe(true);
    const button = buttons[0] as HTMLButtonElement;
    expectKeyboardControl(button);
    update(() => button.click());
    expect(pressed).toEqual([VM_RUN]);

    // No Power_Button on a Host_Server's Front_Panel.
    update(() => store.enterInteractive(HOST, "front"));
    expect(
      [...root.querySelectorAll("button")].some((b) =>
        (b.getAttribute("data-focus-id") ?? "").includes(PANEL_CONTROLS.powerButton),
      ),
    ).toBe(false);
  });
});

describe("Operation entries on the Front_Panel (Req 2.1, 2.2, 2.8, 2.9)", () => {
  it("lists the offered and not-permitted Operations with the Cloud_Identity name", () => {
    const { root, picks, targets } = setup(
      context("connected", { [`${VM_RUN}/${REBOOT.name}`]: "Refused" }),
      "front",
    );
    const section = query(root, `section[aria-label="${OPERATION_TEXTS.heading}"]`);
    expect(textOf(section)).toContain(runsAsText("alice@lab"));
    expect(operationButtons(section).map(textOf)).toEqual([
      "Power Off",
      `Reboot: ${OPERATION_TEXTS.notPermitted}`,
    ]);
    expect(targets).toEqual([[VM_RUN]]);

    const powerOff = buttonByText(section, "Power Off");
    expectKeyboardControl(powerOff);
    update(() => powerOff.click());
    expect(picks).toEqual([{ target: VM_RUN, operation: POWER_OFF.name, invoker: powerOff }]);

    // The not-permitted entry stays in the tab order and does nothing.
    const reboot = buttonByText(section, `Reboot: ${OPERATION_TEXTS.notPermitted}`);
    expect(reboot.getAttribute("aria-disabled")).toBe("true");
    expectKeyboardControl(reboot);
    update(() => reboot.click());
    expect(picks).toHaveLength(1);
  });
});

describe("Operation entries on the Rear_Panel and the Component details (Req 2.4, 2.5, 2.6)", () => {
  it("lists a Component's Operations after the Component on the Rear_Panel", () => {
    const { root, picks, targets } = setup(context("connected"), "rear");
    const components = query(root, 'section[aria-label="Components on the Rear_Panel"]');
    const buttons = [...components.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map(textOf)).toEqual([
      "eth0 · Unknown · Connection state: Connected",
      "Disconnect Interface",
    ]);
    // No entity Operations on a Rear_Panel; the Cloud_Identity name still shows.
    const section = query(root, `section[aria-label="${OPERATION_TEXTS.heading}"]`);
    expect(operationButtons(section)).toEqual([]);
    expect(textOf(section)).toContain(runsAsText("alice@lab"));
    expect(targets).toEqual([[VIF]]);

    const disconnect = buttons[1];
    if (disconnect === undefined) throw new Error("no Disconnect_Interface control");
    expectKeyboardControl(disconnect);
    update(() => disconnect.click());
    expect(picks).toEqual([{ target: VIF, operation: DISCONNECT.name, invoker: disconnect }]);
  });

  it("lists the selected Component's Operations in its details on the Front_Panel", () => {
    const { root, store, picks, targets } = setup(context("connected"), "front");
    update(() => store.selectItem(VIF));
    const details = query(root, 'section[aria-label="Details of eth0"]');
    const disconnect = buttonByText(details, "Disconnect Interface");
    expect(targets.at(-1)).toEqual([VM_RUN, VIF]);
    expectKeyboardControl(disconnect);
    update(() => disconnect.click());
    expect(picks).toEqual([{ target: VIF, operation: DISCONNECT.name, invoker: disconnect }]);
  });
});

describe("Cloud_Sign_In control (Req 2.7, 8.3)", () => {
  it("offers the Cloud_Sign_In of the Cloud_Connection where no Cloud_Identity is held", () => {
    const { root, signIns } = setup(context("none"), "front");
    const section = query(root, `section[aria-label="${OPERATION_TEXTS.heading}"]`);
    expect(operationButtons(section)).toEqual([]);
    expect(textOf(section)).not.toContain("Operations run as");
    const control = buttonByText(section, connectLabel(SIGN_IN.displayName));
    expectKeyboardControl(control);
    update(() => control.click());
    expect(signIns).toEqual([LAB]);
  });
});

describe("Active Operations (Req 5.2)", () => {
  it("shows the name and elapsed time of an active Operation in the details", () => {
    const hall = operationsHallResponse();
    hall.operations = [
      {
        id: "11111111-1111-4111-8111-111111111111" as OperationId,
        operation: POWER_OFF.name,
        target: VM_RUN as EntityKey,
        submittedBy: "Bob",
        startedAt: 10_000,
      },
    ];
    const { root } = setup(context("connected"), "front", { now: () => 15_000, hall });
    update(() => buttonByText(root, "View details").click());
    const details = query(root, 'section[aria-label="Details"]');
    expect(textOf(query(details, ".rw-active-operation"))).toBe("Power Off in progress · 5 s");
  });
});
