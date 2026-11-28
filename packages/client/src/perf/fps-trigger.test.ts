import { describe, expect, it } from "vitest";
import {
  FpsMonitor,
  fpsTrigger,
  type HiddenInterval,
  type OfferFlagStorage,
  REDUCED_DETAIL_OFFER_KEY,
  ReducedDetailOffer,
} from "./fps-trigger.js";

/** Frame timestamps from `from` (inclusive) to `to` (exclusive), `step` ms apart. */
function frames(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let t = from; t < to; t += step) out.push(t);
  return out;
}

describe("fpsTrigger", () => {
  it("triggers at the frame that completes the tenth window under 20 frames per second", () => {
    const ts = frames(0, 20_000, 100); // 10 frames per second
    expect(fpsTrigger(ts, [])).toEqual({ frameIndex: 100, timestamp: 10_000 });
  });

  it("does not trigger at exactly 20 frames per second, and triggers at 19", () => {
    expect(fpsTrigger(frames(0, 30_000, 50), [])).toBeNull();
    const nineteen = frames(0, 30_000, 1000).flatMap((s) => frames(s, s + 19 * 50, 50));
    expect(fpsTrigger(nineteen, [])).toEqual({ frameIndex: 190, timestamp: 10_000 });
  });

  it("does not judge the window still open at the last frame", () => {
    expect(fpsTrigger(frames(0, 10_000, 100), [])).toBeNull();
  });

  it("restarts the run after a window at 20 frames per second or more", () => {
    const head = [...frames(0, 5000, 100), ...frames(5000, 6000, 25)];
    expect(fpsTrigger([...head, ...frames(6000, 15_100, 100)], [])).toBeNull();
    const ts = [...head, ...frames(6000, 20_000, 100)];
    expect(fpsTrigger(ts, [])?.timestamp).toBe(16_000);
  });

  it("counts a stall without frames as windows at 0 frames per second", () => {
    const ts = [...frames(0, 2000, 10), 12_000];
    expect(fpsTrigger(ts, [])).toEqual({ frameIndex: 200, timestamp: 12_000 });
  });

  it("joins the visible time on either side of a hidden interval", () => {
    const ts = [...frames(0, 5000, 100), ...frames(65_000, 80_000, 100)];
    const hidden: HiddenInterval[] = [{ start: 5000, end: 65_000 }];
    // Visible time is t - 60 s after the interval, so window 9 ends at t = 70 s.
    expect(fpsTrigger(ts, hidden)).toEqual({ frameIndex: 100, timestamp: 70_000 });
    // Without the interval the hidden minute counts as 60 empty windows.
    expect(fpsTrigger(ts, [])).toEqual({ frameIndex: 50, timestamp: 65_000 });
  });

  it("skips frames in a hidden interval, with the start hidden and the end visible", () => {
    const ts = [...frames(0, 3000, 100), ...frames(3000, 4000, 10), ...frames(4000, 20_000, 100)];
    // Counted, the 100 frames of window 3 end the run, so the trigger waits for windows 4 to 13.
    expect(fpsTrigger(ts, [])?.timestamp).toBe(14_000);
    // 30 frames before, 100 hidden frames, then t = 11 s is visible time 10 s.
    expect(fpsTrigger(ts, [{ start: 3000, end: 4000 }])).toEqual({
      frameIndex: 30 + 100 + 70,
      timestamp: 11_000,
    });
  });

  it("merges overlapping and unsorted intervals and ignores unusable ones", () => {
    const ts = [...frames(0, 5000, 100), ...frames(65_000, 80_000, 100)];
    const hidden: HiddenInterval[] = [
      { start: 30_000, end: 65_000 },
      { start: 5000, end: 40_000 },
      { start: Number.NaN, end: 90_000 },
      { start: 70_000, end: 70_000 },
      { start: 75_000, end: 72_000 },
    ];
    expect(fpsTrigger(ts, hidden)).toEqual({ frameIndex: 100, timestamp: 70_000 });
  });

  it("counts no frame after an interval that has not ended", () => {
    const ts = frames(0, 60_000, 100);
    expect(fpsTrigger(ts, [{ start: 5000, end: Number.POSITIVE_INFINITY }])).toBeNull();
  });

  it("skips non-finite and out-of-order timestamps", () => {
    const ts = frames(0, 20_000, 100);
    ts.splice(10, 0, Number.NaN, 50, Number.POSITIVE_INFINITY);
    expect(fpsTrigger(ts, [])).toEqual({ frameIndex: 103, timestamp: 10_000 });
  });

  it("reports nothing for no frames", () => {
    expect(fpsTrigger([], [{ start: 0, end: 10 }])).toBeNull();
  });
});

describe("FpsMonitor", () => {
  it("agrees with fpsTrigger when fed events in time order, and fires once", () => {
    const ts = [...frames(0, 5000, 100), ...frames(65_000, 90_000, 100)];
    const monitor = new FpsMonitor();
    const fired: number[] = [];
    for (const t of ts) {
      if (t === 65_000) monitor.show(65_000);
      if (monitor.frame(t)) fired.push(t);
      if (t === 4900) monitor.hide(5000);
    }
    expect(fired).toEqual([fpsTrigger(ts, [{ start: 5000, end: 65_000 }])?.timestamp]);
    expect(monitor.fired).toBe(true);
  });

  it("ignores a repeated hide or show", () => {
    const monitor = new FpsMonitor();
    monitor.show(0);
    monitor.frame(0);
    monitor.hide(1000);
    monitor.hide(3000);
    monitor.show(2000);
    monitor.show(4000);
    // Hidden for 1 s only, so the frame at t = 11 s is visible time 10 s, where window 9 ends.
    let firedAt: number | undefined;
    for (const t of frames(2000, 20_000, 100)) {
      if (monitor.frame(t) && firedAt === undefined) firedAt = t;
    }
    expect(firedAt).toBe(11_000);
  });
});

/** A `sessionStorage` stand-in over a Map, shared between the offers of one tab. */
function memoryStorage(): OfferFlagStorage & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

const failing: OfferFlagStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

describe("ReducedDetailOffer", () => {
  it("offers once and records the flag in the storage", () => {
    const storage = memoryStorage();
    const offer = new ReducedDetailOffer(storage);
    expect(offer.offered).toBe(false);
    expect(offer.tryOffer()).toBe(true);
    expect(offer.tryOffer()).toBe(false);
    expect(offer.offered).toBe(true);
    expect(storage.items.has(REDUCED_DETAIL_OFFER_KEY)).toBe(true);
  });

  it("does not offer again after a reload in the same tab, and offers in a new tab", () => {
    const tab = memoryStorage();
    expect(new ReducedDetailOffer(tab).tryOffer()).toBe(true);
    expect(new ReducedDetailOffer(tab).tryOffer()).toBe(false);
    expect(new ReducedDetailOffer(memoryStorage()).tryOffer()).toBe(true);
  });

  it("with a Session tag, offers once per Session across reloads and offers in the next Session", () => {
    const browser = memoryStorage();
    expect(new ReducedDetailOffer(browser, "session-1").tryOffer()).toBe(true);
    expect(browser.items.get(REDUCED_DETAIL_OFFER_KEY)).toBe("session-1");
    // A reload or another tab of the same Session reads the same storage and tag.
    expect(new ReducedDetailOffer(browser, "session-1").tryOffer()).toBe(false);
    // The next Session has another tag, so the flag of the earlier one does not count.
    expect(new ReducedDetailOffer(browser, "session-2").offered).toBe(false);
    expect(new ReducedDetailOffer(browser, "session-2").tryOffer()).toBe(true);
  });

  it("never throws on storage errors and still offers at most once in the page", () => {
    const offer = new ReducedDetailOffer(failing);
    expect(offer.offered).toBe(false);
    expect(offer.tryOffer()).toBe(true);
    expect(offer.tryOffer()).toBe(false);
  });

  it("offers at most once in the page without a storage", () => {
    const offer = new ReducedDetailOffer(null);
    expect(offer.tryOffer()).toBe(true);
    expect(offer.tryOffer()).toBe(false);
  });
});
