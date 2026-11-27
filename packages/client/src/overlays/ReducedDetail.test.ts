// @vitest-environment happy-dom
// DOM tests of the Reduced_Detail_Mode offer and its indicator (hall-view tasks.md, task 14.8;
// Requirement 8, criteria 4 and 7): the offer appears once the store records it, only the User's
// acceptance turns the mode on, an answered offer stays away for the store's Session, and the
// indicator states that the mode is active; with an axe check of each.
import { h } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  mount,
  overlayStore,
  query,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { ReducedDetailIndicator, ReducedDetailOfferPanel } from "./ReducedDetail.js";

afterEach(cleanUpOverlays);

const OFFER_HEADING = "The hall view is running slowly";

describe("ReducedDetailOfferPanel (Req 8.4)", () => {
  it("shows the offer once recorded and turns the mode on only when the User accepts", async () => {
    const { store } = overlayStore();
    const onAccept = vi.fn();
    const root = mount(h(ReducedDetailOfferPanel, { store, active: false, onAccept }));
    expect(root.childElementCount).toBe(0);

    update(() => store.markReducedDetailOffered());
    expect(textOf(query(root, "section h2"))).toBe(OFFER_HEADING);
    expect(onAccept).not.toHaveBeenCalled();
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => buttonByText(root, "Turn on reduced detail").click());
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(root.childElementCount).toBe(0);

    // A remount in the same Session does not offer again.
    const again = mount(h(ReducedDetailOfferPanel, { store, active: false, onAccept }));
    expect(again.childElementCount).toBe(0);
  });

  it("goes without turning the mode on when the User declines", () => {
    const { store } = overlayStore();
    const onAccept = vi.fn();
    update(() => store.markReducedDetailOffered());
    const root = mount(h(ReducedDetailOfferPanel, { store, active: false, onAccept }));
    update(() => buttonByText(root, "Not now").click());
    expect(root.childElementCount).toBe(0);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it("is not shown while the mode is already on", () => {
    const { store } = overlayStore();
    update(() => store.markReducedDetailOffered());
    const root = mount(h(ReducedDetailOfferPanel, { store, active: true, onAccept: vi.fn() }));
    expect(root.childElementCount).toBe(0);
  });
});

describe("ReducedDetailIndicator (Req 8.7)", () => {
  it("states that the mode is active while it is", async () => {
    const off = mount(h(ReducedDetailIndicator, { active: false }));
    expect(off.childElementCount).toBe(0);

    const on = mount(h(ReducedDetailIndicator, { active: true }));
    expect(textOf(query(on, '[role="status"]'))).toBe("Reduced detail is on.");
    expect(describeViolations(await axeViolations(on))).toEqual([]);
  });
});
