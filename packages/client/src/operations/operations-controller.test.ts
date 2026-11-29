// @vitest-environment happy-dom
// Tests of the Operation flow of the operations controller (vm-operations tasks.md, task 9.13;
// Req 4.3, 4.4, 4.6, 5.1, 8.1): a pick of a non-disruptive Operation is sent at once, a
// Disruptive_Operation opens the Confirmation_Dialog, confirm submits and cancel discards, and an
// accepted request shows the Pending state on the panel within 500 ms of the 202. The DOM tests
// run the real panel and dialog on the controller, by keyboard focus and activation only.
import { signal } from "@preact/signals";
import type { LinkKey, OperationRequestBody } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptedOperation,
  controllerHarness,
  DISCONNECT,
  disposeControllers,
  POWER_OFF,
  POWER_ON,
  type ScriptedAnswer,
  VIF,
  VM_RUN,
  VM_STOP,
} from "../../test/support/operations-hall.js";
import {
  buttonByText,
  cleanUpOverlays,
  mount,
  query,
  textOf,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import type { AppStore } from "../app/store.js";
import { CONFIRMATION_TEXTS, ConfirmationDialog } from "../overlays/ConfirmationDialog.js";
import { InteractivePanel } from "../panels/InteractivePanel.js";
import type { OperationsController } from "./operations-controller.js";

afterEach(() => {
  disposeControllers();
  cleanUpOverlays();
});

/** Lets the fake `fetch` chain settle and flushes the renders. */
async function settle(): Promise<void> {
  await updateAsync(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

describe("pick, confirm, and cancel (Req 4.3, 4.4, 4.6)", () => {
  it("sends a non-disruptive Operation at once, without a dialog", async () => {
    const { controller, operationRequests, announcements } = controllerHarness();
    controller.pick({ target: VM_STOP, operation: POWER_ON.name, invoker: null });
    expect(controller.dialog.value).toBeNull();
    await settle();
    expect(operationRequests()).toEqual([{ operation: POWER_ON.name, target: VM_STOP }]);
    expect(announcements).toContain("Power On on web-02 submitted.");
  });

  it("opens the dialog for a Disruptive_Operation; cancel discards and confirm submits", async () => {
    const { controller, operationRequests } = controllerHarness();
    controller.pick({ target: VM_RUN, operation: POWER_OFF.name, invoker: null });
    expect(controller.dialog.value?.state.targetName).toBe("web-01");
    controller.cancel();
    await settle();
    expect(controller.dialog.value).toBeNull();
    expect(operationRequests()).toEqual([]);

    controller.pick({ target: VM_RUN, operation: POWER_OFF.name, invoker: null });
    controller.confirm();
    await settle();
    expect(controller.dialog.value).toBeNull();
    expect(operationRequests()).toEqual([
      { operation: POWER_OFF.name, target: VM_RUN, confirmed: true },
    ]);
  });
});

/** The panel of `VM_RUN` and the dialog on the controller, as the shell renders them. */
function mountFlow(controller: OperationsController, store: AppStore) {
  return mount(
    h("div", null, [
      h(InteractivePanel, {
        store,
        anchor: signal(null),
        viewport: signal({ width: 1280, height: 720 }),
        drawnLinks: signal<ReadonlySet<LinkKey>>(new Set()),
        onGoToRearPanel: () => {},
        operations: controller.context,
        onOperation: controller.pick,
        onOperationTargets: controller.openTargets,
      }),
      h(() => {
        const open = controller.dialog.value;
        return open === null
          ? null
          : h(ConfirmationDialog, {
              dialog: open,
              onTypeName: controller.typeName,
              onAcknowledge: controller.acknowledge,
              onConfirm: controller.confirm,
              onCancel: controller.cancel,
            });
      }, null),
    ]),
  );
}

/** Focuses a control and activates it, as Enter or Space does on a focused button. */
function activate(button: HTMLElement): void {
  expect(button.tagName).toBe("BUTTON");
  button.focus();
  expect(document.activeElement).toBe(button);
  update(() => button.click());
}

function pressEscape(target: Element): void {
  update(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

describe("keyboard-only Operation flow and the optimistic Pending (Req 5.1, 8.1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("confirms Power_Off by keyboard and shows Pending within 500 ms of the 202", async () => {
    let answer: ((value: ScriptedAnswer) => void) | undefined;
    const harness = controllerHarness({
      answer: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const { controller, store, operationRequests } = harness;
    store.enterInteractive(VM_RUN, "front");
    const root = mountFlow(controller, store);
    await settle(); // the permission answer
    expect(textOf(root)).toContain("Running");

    // Escape cancels and returns focus to the control.
    const powerOff = buttonByText(root, "Power Off");
    activate(powerOff);
    const dialog = query(root, '[role="dialog"]');
    expect(document.activeElement).toBe(buttonByText(dialog, CONFIRMATION_TEXTS.cancel));
    pressEscape(document.activeElement ?? dialog);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(powerOff);
    expect(operationRequests()).toEqual([]);

    // Confirm submits.
    activate(powerOff);
    activate(buttonByText(root, CONFIRMATION_TEXTS.confirm));
    await settle();
    expect(operationRequests()).toEqual([
      { operation: POWER_OFF.name, target: VM_RUN, confirmed: true },
    ]);
    expect(document.activeElement).toBe(powerOff);

    // The 202 arrives; the Power_Indicator shows Pending before 500 ms have passed.
    const acceptedAt = Date.now();
    answer?.({
      status: 202,
      json: acceptedOperation({ operation: POWER_OFF.name, target: VM_RUN, confirmed: true }),
    });
    await settle();
    expect(Date.now() - acceptedAt).toBeLessThan(500);
    const summary = textOf(root);
    expect(summary).toContain("Pending");
    expect(summary).not.toContain("Running");
  });

  it("shows the declared pending value of an Extension Operation on its Component", async () => {
    const harness = controllerHarness();
    const { controller, store, operationRequests } = harness;
    store.enterInteractive(VM_RUN, "rear");
    const root = mountFlow(controller, store);
    await settle();
    expect(textOf(root)).toContain("Connection state: Connected");

    activate(buttonByText(root, "Disconnect Interface"));
    activate(buttonByText(root, CONFIRMATION_TEXTS.confirm));
    const acceptedAt = Date.now();
    await settle();
    expect(operationRequests()).toEqual([
      { operation: DISCONNECT.name, target: VIF, confirmed: true } satisfies OperationRequestBody,
    ]);
    expect(Date.now() - acceptedAt).toBeLessThan(500);
    expect(textOf(root)).toContain("Connection state: Pending");
  });
});
