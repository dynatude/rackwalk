// @vitest-environment happy-dom
// Unit tests of the Screen_Reader_Live_Region (hall-view tasks.md, task 14.9; Requirement 9,
// criteria 3, 4, 15, and 16): a polite live region that announces each text without moving
// keyboard focus, and that announces a repeated text again.
import { h, render } from "preact";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Announcement, LiveRegion, nextAnnouncement } from "./LiveRegion.js";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  render(null, container);
  document.body.replaceChildren();
});

function show(announcement: Announcement | null): HTMLElement {
  render(h(LiveRegion, { announcement }), container);
  const region = container.querySelector<HTMLElement>('[role="status"]');
  if (region === null) throw new Error("no live region");
  return region;
}

describe("LiveRegion", () => {
  it("is a polite, atomic status region outside the tab order", () => {
    const region = show(null);
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.getAttribute("aria-atomic")).toBe("true");
    expect(region.hasAttribute("tabindex")).toBe(false);
    expect(region.hasAttribute("aria-hidden")).toBe(false);
    expect(region.textContent).toBe("");
  });

  it("announces each text while keyboard focus stays where it is", () => {
    const focused = document.createElement("button");
    focused.textContent = "Hall_View";
    document.body.append(focused);
    focused.focus();
    expect(document.activeElement).toBe(focused);

    const first = nextAnnouncement(null, "VM web-1, Degraded, front panel, power Running");
    const region = show(first);
    expect(region.textContent?.trim()).toBe(first.text);
    expect(document.activeElement).toBe(focused);

    const second = nextAnnouncement(first, "Port nic0, Unknown");
    const sameRegion = show(second);
    expect(sameRegion).toBe(region);
    expect(sameRegion.textContent?.trim()).toBe(second.text);
    expect(document.activeElement).toBe(focused);
  });

  it("keeps the region mounted and changes its text when the same text is announced again", () => {
    const first = nextAnnouncement(null, "Hosting Association, 3 items");
    const region = show(first);
    const before = region.textContent;
    const again = nextAnnouncement(first, first.text);
    expect(show(again)).toBe(region);
    expect(region.textContent).not.toBe(before);
    expect(region.textContent?.trim()).toBe(first.text);
  });
});

describe("nextAnnouncement", () => {
  it("numbers announcements from 0 and adds 1 each time", () => {
    const first = nextAnnouncement(null, "a");
    expect(first).toEqual({ text: "a", seq: 0 });
    expect(nextAnnouncement(first, "b")).toEqual({ text: "b", seq: 1 });
  });
});
