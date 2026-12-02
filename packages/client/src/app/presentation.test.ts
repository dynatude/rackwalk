// The presentation aids without the DOM (hall-polish task 22.7; Requirement 20, criteria 1 to 4):
// the hint for 3 seconds, the focus after the Focus_Switch_Key, full screen, and the picture.
// The DOM tests of the shell are task 22.10.
import { describe, expect, it } from "vitest";
import {
  type FullScreenTarget,
  PANELS_HINT_MS,
  PresentationController,
  type PresentationDeps,
  pictureFileName,
} from "./presentation.js";

function setup(overrides: Partial<PresentationDeps> = {}) {
  const timeouts = new Map<number, { run: () => void; ms: number }>();
  let next = 1;
  const log: string[] = [];
  const saved: { blob: Blob; name: string }[] = [];
  const controller = new PresentationController({
    timers: {
      setTimeout: (run, ms) => {
        timeouts.set(next, { run, ms });
        return next++;
      },
      clearTimeout: (handle) => {
        timeouts.delete(handle as number);
      },
    },
    saveFile: (blob, name) => saved.push({ blob, name }),
    region: () => "eu-west-1",
    now: () => new Date(2026, 10, 25, 9, 5, 7).getTime(),
    focusSwitchLabel: () => "F6",
    focusOverlays: () => log.push("focus-overlays"),
    leaveOverlays: () => log.push("leave-overlays"),
    announce: (text) => log.push(`say: ${text}`),
    ...overrides,
  });
  const runTimers = (): void => {
    for (const [handle, timer] of [...timeouts]) {
      timeouts.delete(handle);
      timer.run();
    }
  };
  return { controller, timeouts, log, saved, runTimers };
}

describe("pictureFileName", () => {
  it("names the Region and the local time", () => {
    const at = new Date(2026, 10, 25, 9, 5, 7).getTime();
    expect(pictureFileName("eu-west-1", at)).toBe("rackwalk-eu-west-1-20261125-090507.png");
    expect(pictureFileName("West Europe (Paris)", at)).toBe(
      "rackwalk-west-europe-paris-20261125-090507.png",
    );
    expect(pictureFileName(null, at)).toBe("rackwalk-hall-20261125-090507.png");
  });
});

describe("PresentationController", () => {
  it("hides the panels with a 3-second hint, and shows them again on the second press", () => {
    const { controller, timeouts, log, runTimers } = setup();
    controller.togglePanels();
    expect(controller.panelsHidden.value).toBe(true);
    expect(log[0]).toBe("leave-overlays");
    expect(controller.hint.value).toBe("Panels hidden. Press H or F6 to show them again.");
    expect([...timeouts.values()].map((t) => t.ms)).toEqual([PANELS_HINT_MS]);
    runTimers();
    expect(controller.hint.value).toBeNull();
    expect(controller.panelsHidden.value).toBe(true);

    controller.togglePanels();
    expect(controller.panelsHidden.value).toBe(false);
    expect(log).not.toContain("focus-overlays");
  });

  it("moves focus to the panels after they are drawn for the Focus_Switch_Key", () => {
    const { controller, timeouts, log } = setup();
    controller.togglePanels();
    controller.showPanelsAndFocus();
    expect(controller.panelsHidden.value).toBe(false);
    expect(controller.hint.value).toBeNull();
    expect(timeouts.size).toBe(0);
    expect(log).not.toContain("focus-overlays");
    controller.panelsDrawn();
    controller.panelsDrawn();
    expect(log.filter((entry) => entry === "focus-overlays")).toHaveLength(1);
  });

  it("enters and leaves full screen, and says so where the browser refuses", async () => {
    let on = false;
    const fullScreen: FullScreenTarget = {
      isFullScreen: () => on,
      enter: async () => {
        on = true;
      },
      exit: async () => {
        on = false;
      },
    };
    const { controller } = setup({ fullScreen });
    controller.toggleFullScreen();
    await Promise.resolve();
    expect(on).toBe(true);
    controller.toggleFullScreen();
    await Promise.resolve();
    expect(on).toBe(false);

    const refused = setup({
      fullScreen: {
        isFullScreen: () => false,
        enter: () => Promise.reject(),
        exit: async () => {},
      },
    });
    refused.controller.toggleFullScreen();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refused.log).toContain("say: Full screen is not available in this browser.");
  });

  it("saves the captured frame as a PNG named after the Region and the time", async () => {
    const blob = new Blob(["png"], { type: "image/png" });
    const { controller, saved, log } = setup({ captureFrame: async () => blob });
    expect(await controller.savePicture()).toBe("rackwalk-eu-west-1-20261125-090507.png");
    expect(saved).toEqual([{ blob, name: "rackwalk-eu-west-1-20261125-090507.png" }]);
    expect(log.at(-1)).toBe("say: Picture saved as rackwalk-eu-west-1-20261125-090507.png.");

    const none = setup({ captureFrame: async () => null });
    expect(await none.controller.savePicture()).toBeNull();
    expect(none.saved).toEqual([]);
  });
});
