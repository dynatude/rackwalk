// @vitest-environment happy-dom
// `copyIdentifier` of the Copy identifier control (hall-polish task 22.6; Req 19.1, 19.3). The
// control's announcement, 2-second statement, and selection are DOM tests of task 22.10.
//
// The details of a Storage_Resource show its provider type and tags as those of a
// Generic_Resource (generic-resources tasks.md, task 15.6; Requirement 12, criterion 7).

import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanUpOverlays,
  LAB_HALL,
  mount,
  overlayListResponse,
  storeHarness,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import {
  GENERIC_PUBLIC_DECLARATION,
  SNAPSHOT,
  storageHallResponse,
  VOLUME,
} from "../../test/support/storage-hall.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import { copyIdentifier, EntityDetailsPanel } from "./EntityDetailsPanel.js";

afterEach(cleanUpOverlays);

describe("copyIdentifier", () => {
  it("writes the shown identifier and reports it copied", async () => {
    const written: string[] = [];
    const result = await copyIdentifier("i-0abc", {
      writeText: async (text) => {
        written.push(text);
      },
    });
    expect(result).toBe("copied");
    expect(written).toEqual(["i-0abc"]);
  });

  it("reports a refusal where the clipboard rejects, throws, or is absent", async () => {
    const rejects = { writeText: () => Promise.reject(new Error("NotAllowedError")) };
    const throws = {
      writeText: (): Promise<void> => {
        throw new Error("NotAllowedError");
      },
    };
    expect(await copyIdentifier("i-0abc", rejects)).toBe("refused");
    expect(await copyIdentifier("i-0abc", throws)).toBe("refused");
    expect(await copyIdentifier("i-0abc", undefined)).toBe("refused");
  });
});

describe("EntityDetailsPanel of a Storage_Resource (generic-resources Req 12.7)", () => {
  /** The term and value pairs of the details' field list. */
  function detailsOf(entity: typeof VOLUME): [string, string][] {
    const { store } = storeHarness();
    receiveList(store, { ...overlayListResponse(), extensions: [GENERIC_PUBLIC_DECLARATION] });
    update(() => {
      store.openDataHall(LAB_HALL);
      receiveHall(store, storageHallResponse());
    });
    const root = mount(
      h(EntityDetailsPanel, { store, entity, dataHall: LAB_HALL, onClose: () => {} }),
    );
    return [...root.querySelectorAll("dt")].map((dt) => [
      textOf(dt),
      dt.nextElementSibling === null ? "" : textOf(dt.nextElementSibling),
    ]);
  }

  it("shows the provider type and the tags, as for a Generic_Resource", () => {
    const storage = detailsOf(VOLUME);
    expect(storage).toContainEqual(["Kind", "Storage_Resource"]);
    expect(storage).toContainEqual(["Provider type", "ec2:volume"]);
    expect(storage).toContainEqual(["Tags", "prod, db"]);
    const generic = detailsOf(SNAPSHOT);
    expect(generic).toContainEqual(["Provider type", "ec2:snapshot"]);
    expect(generic).toContainEqual(["Tags", "backup"]);
    const labels = (pairs: [string, string][]) => pairs.map(([label]) => label);
    expect(labels(storage)).toEqual(labels(generic));
  });
});
