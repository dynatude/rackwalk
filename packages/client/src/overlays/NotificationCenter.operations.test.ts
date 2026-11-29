// @vitest-environment happy-dom
// DOM tests of the Operation parts of the Notification_Center (vm-operations tasks.md, task 9.13;
// Req 5.5, 5.11, 6.8): the list of the Session's Operations with the provider's request identifier,
// the terminal notification with the request identifier, and the notice of a request that the
// Rackwalk_Backend did not accept. The rows' texts are tested in `notification-center-model.test.ts`.
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  acceptedOperation,
  controllerHarness,
  disposeControllers,
  POWER_OFF,
  POWER_ON,
  REBOOT,
  VM_RUN,
  VM_STOP,
} from "../../test/support/operations-hall.js";
import {
  cleanUpOverlays,
  mount,
  query,
  textOf,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import { OPERATION_LIST_HEADING } from "../operations/notification-center-model.js";
import { NotificationCenter } from "./NotificationCenter.js";

afterEach(() => {
  disposeControllers();
  cleanUpOverlays();
});

async function settle(): Promise<void> {
  await updateAsync(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

function listSection(root: HTMLElement): HTMLElement {
  const heading = [...root.querySelectorAll("h3")].find(
    (h3) => textOf(h3) === OPERATION_LIST_HEADING,
  );
  const section = heading?.closest("section");
  if (section == null) throw new Error("no Operation list");
  return section;
}

describe("Operation list with request identifiers (Req 5.11, 6.8)", () => {
  it("lists the Session's Operations newest first, each with its request identifier", async () => {
    const older = acceptedOperation(
      { operation: POWER_ON.name, target: VM_STOP },
      { status: "Succeeded", completedAt: 1_700_000_060_000, requestId: "req-aaa" },
    );
    const newer = acceptedOperation({ operation: POWER_OFF.name, target: VM_RUN, confirmed: true });
    const { controller, store } = controllerHarness({ sessionOperations: [older, newer] });
    const root = mount(h(NotificationCenter, { store, operations: controller }));
    expect(textOf(listSection(root))).toContain("No Operations submitted in this Session.");

    controller.connectionChanged(true);
    await settle();
    const rows = [...listSection(root).querySelectorAll("li.rw-operation-entry")].map(textOf);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^Power Off on .*web-01: Submitted/);
    expect(rows[0]).toContain("Completed Not completed");
    expect(rows[0]).not.toContain("Request ID");
    expect(rows[1]).toMatch(/^Power On on .*web-02: Succeeded/);
    expect(rows[1]).toContain("Request ID req-aaa");
  });

  it("shows a terminal notification with the request identifier in the log", async () => {
    const { controller, store, pushUpdate } = controllerHarness();
    const root = mount(h(NotificationCenter, { store, operations: controller }));
    const submitted = acceptedOperation({
      operation: REBOOT.name,
      target: VM_RUN,
      confirmed: true,
    });
    update(() => pushUpdate(submitted));
    update(() =>
      pushUpdate({
        ...submitted,
        status: "Failed",
        completedAt: 1_700_000_030_000,
        errorCategory: "Provider_Error",
        message: "The instance is busy.",
        requestId: "req-bbb",
      }),
    );
    const log = query(root, '[role="log"]');
    expect(log.getAttribute("aria-live")).toBe("polite");
    const entry = textOf(query(log, "li"));
    expect(entry).toMatch(/^Failed/);
    expect(entry).toContain("Request ID req-bbb");
    expect(textOf(listSection(root))).toContain("Request ID req-bbb");
  });

  it("shows why a request that was not accepted did not start", async () => {
    const { controller, store } = controllerHarness({
      answer: async () => ({
        status: 409,
        json: {
          failures: [{ check: "invalid-state", currentState: "Stopped" }],
          message: "The VM is Stopped.",
        },
      }),
    });
    const root = mount(h(NotificationCenter, { store, operations: controller }));
    controller.pick({ target: VM_STOP, operation: POWER_ON.name, invoker: null });
    await settle();
    const entry = textOf(query(query(root, '[role="log"]'), "li"));
    expect(entry).toContain("Not started");
    expect(entry).toContain("Power On on web-02 was not started: The VM is Stopped.");
  });
});
