// @vitest-environment happy-dom
// DOM tests of the open-at-the-provider control (hall-polish tasks.md, task 32.7; Req 19.4,
// 19.11): opening the details of an entity, and selecting a Component on the panel in
// Interactive_Mode, requests the item's Console_Link; a returned address shows the control with
// its provider's label, which checks the address again and opens it with `noopener,noreferrer`; a
// failed request, no Console_Link, and an address outside the rules show nothing.
import { signal } from "@preact/signals";
import type { ComponentKey, ConsoleLinkResponse, EntityKey, LinkKey } from "@rackwalk/contract";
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
  HOST_A,
  LAB_HALL,
  mount,
  overlayStore,
  query,
  storeHarness,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import type { InteractivePanel as FocusPanel } from "../a11y/focus-order.js";
import { InteractivePanel } from "../panels/InteractivePanel.js";
import { focusEntryId, PANEL_CONTROLS } from "../panels/panel-model.js";
import {
  CONSOLE_LINK_TEXTS,
  CONSOLE_LINK_WINDOW_FEATURES,
  type ConsoleLink,
  type ConsoleLinkContext,
  EntityDetailsPanel,
  openConsoleLink,
} from "./EntityDetailsPanel.js";

afterEach(cleanUpOverlays);

const AWS_LINK: ConsoleLink = {
  address: "https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#Instances:",
  adapterType: "aws",
  region: "eu-west-1",
};
const AZURE_LINK: ConsoleLink = {
  address: "https://portal.azure.com/#@/resource/subscriptions/s/overview",
  adapterType: "azure",
  region: "westeurope",
};

/** A context whose request answers with `answer` and that records requests and opens. */
function context(answer: (key: string) => Promise<ConsoleLinkResponse>) {
  const requested: string[] = [];
  const opened: [string, string, string][] = [];
  const ctx: ConsoleLinkContext = {
    request: (key: EntityKey | ComponentKey) => {
      requested.push(key);
      return answer(key);
    },
    opener: { open: (url, target, features) => opened.push([url, target, features]) },
  };
  return { ctx, requested, opened };
}

/** Lets the request settle and the panel re-render. */
const settle = () =>
  updateAsync(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });

function entityDetails(ctx: ConsoleLinkContext) {
  const { store } = overlayStore();
  return mount(
    h(EntityDetailsPanel, {
      store,
      entity: HOST_A,
      dataHall: LAB_HALL,
      onClose: () => {},
      consoleLink: ctx,
    }),
  );
}

describe("Open at the provider in the entity details (Req 19.4, 19.11)", () => {
  it("requests the Console_Link and opens it without opener or referrer", async () => {
    const c = context(async () => ({ consoleLink: AWS_LINK }));
    const root = entityDetails(c.ctx);
    await settle();
    expect(c.requested).toEqual([HOST_A]);

    const button = query<HTMLButtonElement>(root, 'button[data-control="console-link"]');
    expect(button.textContent).toBe(CONSOLE_LINK_TEXTS.aws);
    expect(CONSOLE_LINK_TEXTS.azure).toBe("Open in the Azure portal");
    button.click();
    expect(c.opened).toEqual([[AWS_LINK.address, "_blank", CONSOLE_LINK_WINDOW_FEATURES]]);
    expect(CONSOLE_LINK_WINDOW_FEATURES).toBe("noopener,noreferrer");
  });

  it("shows nothing for a failed request, no Console_Link, or an address outside the rules", async () => {
    const answers: (() => Promise<ConsoleLinkResponse>)[] = [
      () => Promise.reject(new Error("HTTP 500")),
      () => {
        throw new Error("thrown at once");
      },
      async () => ({ consoleLink: null }),
      async () => ({ consoleLink: { ...AWS_LINK, address: "https://evil.example/" } }),
    ];
    for (const answer of answers) {
      const c = context(answer);
      const root = entityDetails(c.ctx);
      await settle();
      expect(c.requested).toEqual([HOST_A]);
      expect(root.querySelector('[data-control="console-link"]')).toBeNull();
      expect(root.textContent).not.toMatch(/console|portal|error|failed/i);
      cleanUpOverlays();
    }
  });
});

describe("Open at the provider in a Component's details (Req 19.4, 19.11)", () => {
  it("is a panel control in the tab order that opens the Component's Console_Link", async () => {
    const { store } = storeHarness();
    receiveList(store, operationsListResponse());
    store.openDataHall(LAB_HALL);
    receiveHall(store, operationsHallResponse());
    store.enterInteractive(VM_RUN, "front");

    const c = context(async () => ({ consoleLink: AZURE_LINK }));
    const orders: (FocusPanel | null)[] = [];
    const root = mount(
      h(InteractivePanel, {
        store,
        anchor: signal(null),
        viewport: signal({ width: 1280, height: 720 }),
        drawnLinks: signal<ReadonlySet<LinkKey>>(new Set()),
        onGoToRearPanel: () => {},
        onTabOrder: (panel) => orders.push(panel),
        consoleLink: c.ctx,
      }),
    );
    expect(c.requested).toEqual([]);
    update(() => store.selectItem(VIF));
    await settle();
    expect(c.requested).toEqual([VIF]);

    const details = query(root, 'section[aria-label="Details of eth0"]');
    const button = query<HTMLButtonElement>(details, 'button[data-control="console-link"]');
    expect(button.textContent).toBe(CONSOLE_LINK_TEXTS.azure);
    const id = focusEntryId({
      entityKey: VM_RUN,
      face: "front",
      kind: "control",
      id: PANEL_CONTROLS.componentConsoleLink,
    });
    expect(button.getAttribute("data-focus-id")).toBe(id);
    expect((orders.at(-1)?.order ?? []).map(focusEntryId)).toContain(id);

    button.click();
    expect(c.opened).toEqual([[AZURE_LINK.address, "_blank", CONSOLE_LINK_WINDOW_FEATURES]]);
  });

  it("opens no address outside the rules on activation", () => {
    const opened: string[] = [];
    const opener = { open: (url: string) => opened.push(url) };
    expect(
      openConsoleLink({ ...AZURE_LINK, address: "https://portal.azure.com:443/" }, opener),
    ).toBe(false);
    expect(openConsoleLink({ ...AWS_LINK, adapterType: "azure" }, opener)).toBe(false);
    expect(opened).toEqual([]);
    expect(openConsoleLink(AWS_LINK, opener)).toBe(true);
    expect(opened).toEqual([AWS_LINK.address]);
  });
});
