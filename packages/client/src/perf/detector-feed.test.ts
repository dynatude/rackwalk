import { describe, expect, it } from "vitest";
import { DetectorFeed } from "./detector-feed.js";
import { FpsMonitor } from "./fps-trigger.js";

const CONTINUOUS = { wanted: true, continuous: true };
const SINGLE = { wanted: true, continuous: false };
const IDLE = { wanted: false, continuous: false };

/** A real `FpsMonitor` that also records the calls it is given. */
class RecordingMonitor extends FpsMonitor {
  readonly calls: string[] = [];
  override hide(t: number): void {
    this.calls.push(`hide ${t}`);
    super.hide(t);
  }
  override show(t: number): void {
    this.calls.push(`show ${t}`);
    super.show(t);
  }
  override frame(t: number): boolean {
    this.calls.push(`frame ${t}`);
    return super.frame(t);
  }
}

/** Continuous refreshes every `step` ms in [from, to); returns whether any triggered the offer. */
function drawContinuously(feed: DetectorFeed, from: number, to: number, step: number): boolean {
  let fired = false;
  for (let t = from; t < to; t += step) fired = feed.refresh(t, CONTINUOUS, true) || fired;
  return fired;
}

describe("DetectorFeed", () => {
  it("feeds only frames drawn at a continuous refresh in a visible tab", () => {
    const monitor = new RecordingMonitor();
    const feed = new DetectorFeed(monitor);
    feed.refresh(0, CONTINUOUS, true);
    feed.refresh(16, SINGLE, true);
    feed.refresh(32, IDLE, false);
    feed.refresh(48, CONTINUOUS, true);
    expect(monitor.calls).toEqual(["frame 0", "hide 16", "show 48", "frame 48"]);
  });

  it("calls show only when both the hidden tab and the idle span have ended", () => {
    const monitor = new RecordingMonitor();
    const feed = new DetectorFeed(monitor);
    feed.refresh(0, CONTINUOUS, true);
    feed.refresh(100, IDLE, false); // idle begins: hide
    feed.tabHidden(200, true); // second cause: no second hide
    feed.tabHidden(300, false); // still idle: no show
    feed.refresh(400, CONTINUOUS, true); // both ended: show, then the frame
    feed.tabHidden(500, true); // tab hides while drawing continuously: hide
    feed.refresh(510, CONTINUOUS, true); // tab still hidden: no show, no frame
    feed.tabHidden(600, false); // both ended: show
    expect(monitor.calls).toEqual([
      "frame 0",
      "hide 100",
      "show 400",
      "frame 400",
      "hide 500",
      "show 600",
    ]);
  });

  it("does not trigger on idle time or blink-only frames between continuous drawing", () => {
    const feed = new DetectorFeed(new FpsMonitor());
    expect(drawContinuously(feed, 0, 2000, 16)).toBe(false);
    // Twenty seconds of blink-only frames every half second, then idle.
    for (let t = 2000; t < 22_000; t += 500) expect(feed.refresh(t, SINGLE, true)).toBe(false);
    feed.tabHidden(22_000, true);
    feed.tabHidden(40_000, false);
    expect(feed.refresh(40_016, IDLE, false)).toBe(false);
    expect(drawContinuously(feed, 41_000, 43_000, 16)).toBe(false);
  });

  it("triggers once after ten seconds of continuous drawing below 20 frames per second", () => {
    const feed = new DetectorFeed(new FpsMonitor());
    let fires = 0;
    for (let t = 0; t <= 12_000; t += 100) {
      // Idle gaps between bursts are cut out, so the slow bursts join into one run.
      if (t % 3000 === 0) feed.refresh(t - 1, IDLE, false);
      if (feed.refresh(t, CONTINUOUS, true)) fires += 1;
    }
    // 10 frames per second of continuous drawing: the eleventh second's first frame triggers.
    expect(fires).toBe(1);
    expect(drawContinuously(feed, 12_100, 30_000, 100)).toBe(false);
  });
});
