// @vitest-environment happy-dom
// DOM test of the Overhead_View control in the selection controls (hall-polish Requirement 15,
// criteria 1 and 2): a toggle button whose `aria-pressed` follows `NavigationController.overheadView`
// through `onOverheadChange`, wired as `app/bootstrap.ts` wires it.
import { signal } from "@preact/signals";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import {
  buttonByText,
  cleanUpOverlays,
  mount,
  overlayStore,
  update,
} from "../../test/support/overlay-dom.js";
import { NavigationController } from "../navigation/navigation-controller.js";
import { LocalStorageSettings } from "../settings/settings.js";
import { SelectionControls } from "./SelectionControls.js";

afterEach(cleanUpOverlays);

describe("SelectionControls Overhead_View control", () => {
  it("enters and leaves the Overhead_View, pressed while it is active", () => {
    const { store } = overlayStore();
    const { geometry } = fixedHall([
      { id: "row-1", racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [] }] },
    ]);
    const navigation = new NavigationController({
      store,
      settings: new LocalStorageSettings(null),
      clock: { now: () => 0, requestFrame: () => 0, cancelFrame: () => {} },
      prefersReducedMotion: () => true,
    });
    navigation.setGeometry(geometry);
    const overhead = signal(navigation.overheadView);
    navigation.onOverheadChange((active) => {
      overhead.value = active;
    });

    // Reads the signal while rendering, as the shell reads `model.overheadView.value`.
    const Wired = () =>
      h(SelectionControls, {
        store,
        geometry,
        onNextIssue: () => {},
        canGoBack: false,
        onBack: () => {},
        overheadView: overhead.value,
        onToggleOverhead: () => navigation.toggleOverheadView(),
      });
    const root = mount(h(Wired, null));
    const button = buttonByText(root, "Overhead view");
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-keyshortcuts")).toBe("O");

    update(() => button.click());
    expect(navigation.overheadView).toBe(true);
    expect(buttonByText(root, "Overhead view").getAttribute("aria-pressed")).toBe("true");

    update(() => buttonByText(root, "Overhead view").click());
    expect(navigation.overheadView).toBe(false);
    expect(buttonByText(root, "Overhead view").getAttribute("aria-pressed")).toBe("false");
    navigation.dispose();
  });

  it("is disabled while no Data_Hall is drawn", () => {
    const { store } = overlayStore();
    const root = mount(
      h(SelectionControls, {
        store,
        geometry: null,
        onNextIssue: () => {},
        canGoBack: false,
        onBack: () => {},
        overheadView: false,
        onToggleOverhead: () => {},
      }),
    );
    expect(buttonByText(root, "Overhead view").disabled).toBe(true);
  });
});
