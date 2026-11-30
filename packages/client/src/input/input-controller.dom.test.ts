// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { domInputSource, type InputHandlers, type InputWheelEvent } from "./input-controller.js";

/** Records every handler call that `domInputSource` makes. */
function recorder() {
  const calls: { name: keyof InputHandlers; event?: unknown }[] = [];
  const wheels: InputWheelEvent[] = [];
  const handlers: InputHandlers = {
    keyDown: (event) => calls.push({ name: "keyDown", event }),
    keyUp: (event) => calls.push({ name: "keyUp", event }),
    pointerDown: (event) => calls.push({ name: "pointerDown", event }),
    pointerMove: (event) => calls.push({ name: "pointerMove", event }),
    pointerUp: (event) => calls.push({ name: "pointerUp", event }),
    pointerLeave: () => calls.push({ name: "pointerLeave" }),
    contextMenu: (event) => calls.push({ name: "contextMenu", event }),
    wheel: (event) => {
      wheels.push(event);
      calls.push({ name: "wheel", event });
    },
    focus: () => calls.push({ name: "focus" }),
    blur: () => calls.push({ name: "blur" }),
  };
  return { calls, wheels, handlers };
}

function byId(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`missing #${id}`);
  return element;
}

function wheelEvent(init: WheelEventInit = {}): WheelEvent {
  return new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
}

describe("domInputSource", () => {
  let region: HTMLElement;
  let canvas: HTMLElement;
  let cleanups: (() => void)[];

  beforeEach(() => {
    // The markup of index.html: the region holds the canvas and the panel; overlays sit outside.
    document.body.innerHTML = `
      <main id="hall-view" data-focus-region="hall">
        <canvas id="hall-canvas" tabindex="0"></canvas>
        <div id="hall-panel"><button id="panel-entry">Entry</button></div>
      </main>
      <div id="overlay-root" data-focus-region="overlays"><button id="overlay-button">Help</button></div>`;
    region = byId("hall-view");
    canvas = byId("hall-canvas");
    cleanups = [];
  });

  afterEach(() => {
    for (const cleanup of cleanups) cleanup();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  function listen() {
    const rec = recorder();
    const cleanup = domInputSource({ region, canvas }).listen(rec.handlers);
    cleanups.push(cleanup);
    return { ...rec, cleanup };
  }

  it("registers the canvas wheel listener as not passive and removes it on cleanup", () => {
    const add = vi.spyOn(canvas, "addEventListener");
    const remove = vi.spyOn(canvas, "removeEventListener");
    const { calls, cleanup } = listen();

    const added = add.mock.calls.find(([type]) => type === "wheel");
    expect(added?.[2]).toEqual({ passive: false });

    cleanup();
    const removed = remove.mock.calls.find(([type]) => type === "wheel");
    expect(removed?.[1]).toBe(added?.[1]);
    canvas.dispatchEvent(wheelEvent({ deltaX: 5 }));
    expect(calls).toEqual([]);
  });

  it("passes deltaX, deltaMode, ctrlKey, and the canvas-relative position of a canvas wheel", () => {
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 20,
      right: 810,
      bottom: 620,
      width: 800,
      height: 600,
      x: 10,
      y: 20,
      toJSON: () => ({}),
    } as DOMRect);
    const { wheels } = listen();

    const event = wheelEvent({ deltaX: -3, deltaMode: 1 });
    // happy-dom's WheelEvent lacks the MouseEvent fields that browsers give it.
    Object.defineProperties(event, {
      ctrlKey: { value: true },
      clientX: { value: 110 },
      clientY: { value: 70 },
    });
    canvas.dispatchEvent(event);

    expect(wheels).toHaveLength(1);
    const [seen] = wheels;
    expect(seen).toMatchObject({ deltaX: -3, deltaMode: 1, ctrlKey: true, x: 100, y: 50 });
    expect(event.defaultPrevented).toBe(false);
    seen?.preventDefault();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each(["panel-entry", "overlay-button"])(
    "lets a wheel on #%s reach no handler and keep its default action",
    (id) => {
      const { calls } = listen();
      const event = wheelEvent({ deltaX: 40 });
      byId(id).dispatchEvent(event);
      expect(calls).toEqual([]);
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it("calls blur when focus leaves the region for an Overlay_Panel, and not within the region", () => {
    const { calls } = listen();

    canvas.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: byId("panel-entry") }),
    );
    expect(calls.filter((call) => call.name === "blur")).toHaveLength(0);

    canvas.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: byId("overlay-button") }),
    );
    expect(calls.filter((call) => call.name === "blur")).toHaveLength(1);
  });

  it("calls blur when the window loses focus, until cleanup", () => {
    const { calls, cleanup } = listen();

    window.dispatchEvent(new Event("blur"));
    expect(calls.map((call) => call.name)).toEqual(["blur"]);

    cleanup();
    window.dispatchEvent(new Event("blur"));
    expect(calls.map((call) => call.name)).toEqual(["blur"]);
  });
});
