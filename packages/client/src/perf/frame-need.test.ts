import { describe, expect, it } from "vitest";
import { FrameNeed } from "./frame-need.js";

/** One refresh of the loop: ask, and take the frame when it is wanted. */
function tick(need: FrameNeed, blinkPhaseChanged = false) {
  const r = need.refresh(blinkPhaseChanged);
  if (r.wanted) need.tookFrame();
  return r;
}

describe("FrameNeed", () => {
  it("wants no frame while nothing changes", () => {
    const need = new FrameNeed();
    expect(tick(need)).toEqual({ wanted: false, continuous: false });
    expect(tick(need)).toEqual({ wanted: false, continuous: false });
  });

  it("draws one non-continuous frame after a single input change, then idles", () => {
    const need = new FrameNeed();
    need.markDirty();
    expect(tick(need)).toEqual({ wanted: true, continuous: false });
    expect(tick(need)).toEqual({ wanted: false, continuous: false });
  });

  it("keeps the dirty flag until a frame is taken", () => {
    const need = new FrameNeed();
    need.markDirty();
    expect(need.refresh(false).wanted).toBe(true);
    expect(need.refresh(false)).toEqual({ wanted: true, continuous: true });
  });

  it("reports continuous drawing while an input changes at every refresh", () => {
    const need = new FrameNeed();
    need.markDirty();
    expect(tick(need).continuous).toBe(false);
    need.markDirty();
    expect(tick(need)).toEqual({ wanted: true, continuous: true });
    need.markDirty();
    expect(tick(need)).toEqual({ wanted: true, continuous: true });
    expect(tick(need)).toEqual({ wanted: false, continuous: false });
    need.markDirty();
    expect(tick(need).continuous).toBe(false);
  });

  it("wants a blink-phase frame that is not continuous", () => {
    const need = new FrameNeed();
    expect(tick(need, true)).toEqual({ wanted: true, continuous: false });
    expect(tick(need, false)).toEqual({ wanted: false, continuous: false });
  });

  it("draws continuously while any animation runs", () => {
    const need = new FrameNeed();
    need.setAnimating("arrival", true);
    need.setAnimating("change-pulse", true);
    expect(tick(need)).toEqual({ wanted: true, continuous: true });
    need.setAnimating("arrival", false);
    expect(tick(need)).toEqual({ wanted: true, continuous: true });
    need.setAnimating("change-pulse", false);
    need.markDirty(); // the shell marks the end of an animation
    expect(tick(need)).toEqual({ wanted: true, continuous: false });
    expect(tick(need)).toEqual({ wanted: false, continuous: false });
  });

  it("treats a repeated start or end of the same animation as one", () => {
    const need = new FrameNeed();
    need.setAnimating("zoom", false);
    expect(tick(need).wanted).toBe(false);
    need.setAnimating("zoom", true);
    need.setAnimating("zoom", true);
    need.setAnimating("zoom", false);
    expect(tick(need)).toEqual({ wanted: false, continuous: false });
  });
});
