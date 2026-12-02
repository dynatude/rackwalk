// @vitest-environment happy-dom
// DOM tests of the Copy identifier control in the entity details (hall-polish tasks.md, task
// 22.10; Req 19.2, 19.3): a copy announces the statement and shows it beside the control for
// 2 seconds; where the browser refuses the clipboard, or has none, the identifier's text is
// selected and the selected statement is announced and shown. `copyIdentifier` itself is covered
// by `EntityDetailsPanel.test.ts`.
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanUpOverlays,
  HOST_A,
  LAB_HALL,
  mount,
  overlayStore,
  query,
  update,
  updateAsync,
} from "../../test/support/overlay-dom.js";
import type { ClipboardLike } from "../app/bootstrap.js";
import {
  COPY_IDENTIFIER_TEXTS,
  COPY_STATEMENT_MS,
  type CopyIdentifierContext,
  EntityDetailsPanel,
} from "./EntityDetailsPanel.js";

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  cleanUpOverlays();
});

/** The details of `HOST_A` with a Copy identifier control on the given clipboard. */
function details(clipboard: ClipboardLike | undefined) {
  const { store } = overlayStore();
  const announced: string[] = [];
  const pending: { callback: () => void; ms: number }[] = [];
  const copy: CopyIdentifierContext = {
    ...(clipboard === undefined ? {} : { clipboard }),
    announce: (text) => announced.push(text),
    timers: {
      setTimeout: (callback, ms) => pending.push({ callback, ms }),
      clearTimeout: () => {},
    },
  };
  const root = mount(
    h(EntityDetailsPanel, { store, entity: HOST_A, dataHall: LAB_HALL, onClose: () => {}, copy }),
  );
  const identifier = store.displayed.value?.entities.get(HOST_A)?.providerId;
  if (identifier === undefined) throw new Error("HOST_A is not in the displayed state.");
  const button = query<HTMLButtonElement>(root, 'button[data-control="copy-identifier"]');
  const click = () =>
    updateAsync(async () => {
      button.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  return { root, identifier, announced, pending, click };
}

describe("Copy identifier in the entity details (Req 19.2, 19.3)", () => {
  it("copies the identifier, announces it, and shows the statement for 2 seconds", async () => {
    const written: string[] = [];
    const d = details({
      writeText: async (text) => {
        written.push(text);
      },
    });
    await d.click();
    expect(written).toEqual([d.identifier]);
    expect(d.announced).toEqual([COPY_IDENTIFIER_TEXTS.copied]);
    expect(query(d.root, '[data-copy-identifier="statement"]').textContent?.trim()).toBe(
      COPY_IDENTIFIER_TEXTS.copied,
    );
    expect(d.pending.map((p) => p.ms)).toEqual([COPY_STATEMENT_MS]);
    expect(document.getSelection()?.toString() ?? "").toBe("");
    update(() => d.pending[0]?.callback());
    expect(d.root.querySelector('[data-copy-identifier="statement"]')).toBeNull();
  });

  it("selects the identifier's text and says so where the browser refuses the clipboard", async () => {
    for (const clipboard of [
      { writeText: () => Promise.reject(new Error("NotAllowedError")) },
      undefined,
    ]) {
      const d = details(clipboard);
      await d.click();
      const text = query(d.root, '[data-copy-identifier="text"]');
      expect(text.textContent).toBe(d.identifier);
      expect(document.getSelection()?.toString()).toBe(d.identifier);
      expect(d.announced).toEqual([COPY_IDENTIFIER_TEXTS.selected]);
      expect(query(d.root, '[data-copy-identifier="statement"]').textContent?.trim()).toBe(
        COPY_IDENTIFIER_TEXTS.selected,
      );
      expect(d.pending.map((p) => p.ms)).toEqual([COPY_STATEMENT_MS]);
      document.getSelection()?.removeAllRanges();
      cleanUpOverlays();
    }
  });
});
