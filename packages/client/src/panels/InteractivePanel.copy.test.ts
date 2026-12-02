// @vitest-environment happy-dom
// DOM tests of the Copy identifier control in a selected Component's details on the panel in
// Interactive_Mode (hall-polish tasks.md, task 22.6; Req 19.1, 19.2): the control takes its place
// in the panel's tab order, reports focus like the panel's other controls, copies the shown
// identifier, and announces and shows the statement for 2 seconds.
import { signal } from "@preact/signals";
import type { LinkKey } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  operationsHallResponse,
  operationsListResponse,
  VIF,
  VM_RUN,
} from "../../test/support/operations-hall.js";
import {
  cleanUpOverlays,
  LAB_HALL,
  mount,
  query,
  storeHarness,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import type { InteractivePanel as FocusPanel, PanelEntryFocus } from "../a11y/focus-order.js";
import {
  COPY_IDENTIFIER_TEXTS,
  COPY_STATEMENT_MS,
  type CopyIdentifierContext,
} from "../overlays/EntityDetailsPanel.js";
import { InteractivePanel } from "./InteractivePanel.js";
import { focusEntryId, PANEL_CONTROLS } from "./panel-model.js";

afterEach(cleanUpOverlays);

describe("Copy identifier in a Component's details (Req 19.1, 19.2)", () => {
  it("is a panel control in the tab order that copies and announces the identifier", async () => {
    const { store } = storeHarness();
    receiveList(store, operationsListResponse());
    store.openDataHall(LAB_HALL);
    receiveHall(store, operationsHallResponse());
    store.enterInteractive(VM_RUN, "front");

    const written: string[] = [];
    const announced: string[] = [];
    const pending: { callback: () => void; ms: number }[] = [];
    const copy: CopyIdentifierContext = {
      clipboard: {
        writeText: async (text) => {
          written.push(text);
        },
      },
      announce: (text) => announced.push(text),
      timers: {
        setTimeout: (callback, ms) => pending.push({ callback, ms }),
        clearTimeout: () => {},
      },
    };
    const focused: PanelEntryFocus[] = [];
    const orders: (FocusPanel | null)[] = [];
    const root = mount(
      h(InteractivePanel, {
        store,
        anchor: signal(null),
        viewport: signal({ width: 1280, height: 720 }),
        drawnLinks: signal<ReadonlySet<LinkKey>>(new Set()),
        onGoToRearPanel: () => {},
        onFocusTarget: (target) => focused.push(target),
        onTabOrder: (panel) => orders.push(panel),
        copy,
      }),
    );
    update(() => store.selectItem(VIF));

    const details = query(root, 'section[aria-label="Details of eth0"]');
    const button = query<HTMLButtonElement>(details, 'button[data-control="copy-identifier"]');
    const target: PanelEntryFocus = {
      entityKey: VM_RUN,
      face: "front",
      kind: "control",
      id: PANEL_CONTROLS.copyIdentifier,
    };
    // Its place in the panel's tab order: in the Component's details, before the close control.
    const ids = (orders.at(-1)?.order ?? []).map(focusEntryId);
    expect(ids.slice(-2)).toEqual([
      focusEntryId(target),
      focusEntryId({ ...target, id: PANEL_CONTROLS.close }),
    ]);
    expect(button.getAttribute("data-focus-id")).toBe(focusEntryId(target));
    expect(button.tabIndex).toBe(0);
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(focused.at(-1)).toEqual(target);

    await updateAsync(async () => {
      button.click();
      await Promise.resolve();
    });
    const identifier = store.displayed.value?.components.get(VIF)?.providerId;
    expect(written).toEqual([identifier]);
    expect(announced).toEqual([COPY_IDENTIFIER_TEXTS.copied]);
    expect(query(details, '[data-copy-identifier="statement"]').textContent).toContain(
      COPY_IDENTIFIER_TEXTS.copied,
    );
    expect(pending.map((p) => p.ms)).toEqual([COPY_STATEMENT_MS]);
    update(() => pending[0]?.callback());
    expect(details.querySelector('[data-copy-identifier="statement"]')).toBeNull();
  });
});

// hall-polish task 22.10 (Req 19.3): a refused clipboard selects the identifier in the panel.
describe("Copy identifier on a refused clipboard (Req 19.3)", () => {
  afterEach(() => document.getSelection()?.removeAllRanges());

  it("selects the Component's identifier and states that it is selected", async () => {
    const { store } = storeHarness();
    receiveList(store, operationsListResponse());
    store.openDataHall(LAB_HALL);
    receiveHall(store, operationsHallResponse());
    store.enterInteractive(VM_RUN, "front");

    const announced: string[] = [];
    const copy: CopyIdentifierContext = {
      clipboard: { writeText: () => Promise.reject(new Error("NotAllowedError")) },
      announce: (text) => announced.push(text),
      timers: { setTimeout: () => 0, clearTimeout: () => {} },
    };
    const root = mount(
      h(InteractivePanel, {
        store,
        anchor: signal(null),
        viewport: signal({ width: 1280, height: 720 }),
        drawnLinks: signal<ReadonlySet<LinkKey>>(new Set()),
        onGoToRearPanel: () => {},
        copy,
      }),
    );
    update(() => store.selectItem(VIF));
    const details = query(root, 'section[aria-label="Details of eth0"]');
    const button = query<HTMLButtonElement>(details, 'button[data-control="copy-identifier"]');
    await updateAsync(async () => {
      button.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const identifier = store.displayed.value?.components.get(VIF)?.providerId;
    expect(identifier).toBeDefined();
    expect(document.getSelection()?.toString()).toBe(identifier);
    expect(query(details, '[data-copy-identifier="text"]').textContent).toBe(identifier);
    expect(announced).toEqual([COPY_IDENTIFIER_TEXTS.selected]);
    expect(query(details, '[data-copy-identifier="statement"]').textContent).toContain(
      COPY_IDENTIFIER_TEXTS.selected,
    );
  });
});
