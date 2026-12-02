// The presentation aids of the Rackwalk_Client (hall-polish tasks.md, task 22.7; Requirement 20,
// criteria 1 to 6): hiding the Overlay_Panels, full screen, a picture of the Hall_View, and the
// control and captions of the Guided_Walk, which the Navigation_Controller walks (criteria 5 to 8).
//
// - `togglePanels` (H, or its control) hides every Overlay_Panel but the Disconnected_Banner, the
//   Unavailable_Banner, the Stale_Indicator, and the Confirmation_Dialog, which `Shell.tsx` keeps,
//   and shows for `PANELS_HINT_MS` which key shows them again; pressed again, it shows them. Where
//   keyboard focus is in the Overlay_Panels when they hide, `leaveOverlays` first returns it to the
//   Hall_View, so the next key press still reaches the Hall_View keys.
// - `showPanelsAndFocus` is the Focus_Switch_Key while the panels are hidden: it shows them and,
//   once `Shell.tsx` has drawn them (`panelsDrawn`, from a layout effect), moves focus to them.
// - `toggleFullScreen` (F) puts the whole page, with its Overlay_Panels, in full screen, or leaves
//   it; the browser's own key also leaves it.
// - `savePicture` (P) asks the renderer for the current frame, drawn and read in one task, and
//   saves it as `rackwalk-<region>-<YYYYMMDD-HHMMSS>.png`, in the client's local time.
// - `startGuidedWalk` (G) starts the Guided_Walk; `showCaption` takes each leg's caption from the
//   Navigation_Controller, shows it as `caption`, and announces it.
//
// Pure apart from the injected timers, full screen target, renderer capture, and file saver.
import { type ReadonlySignal, signal } from "@preact/signals";

/** How long the hint that names the key for showing the panels stays shown (Req 20.1). */
export const PANELS_HINT_MS = 3000;

/** The key that hides and shows the Overlay_Panels, as the hint names it. */
export const HIDE_PANELS_KEY_LABEL = "H";

/** The hint shown for 3 seconds after the panels hide (Req 20.1). */
export function panelsHiddenHint(focusSwitchLabel: string): string {
  return `Panels hidden. Press ${HIDE_PANELS_KEY_LABEL} or ${focusSwitchLabel} to show them again.`;
}

export interface PresentationTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The page's full screen, such as `document.documentElement` with `document`. */
export interface FullScreenTarget {
  isFullScreen(): boolean;
  enter(): Promise<void>;
  exit(): Promise<void>;
}

/** Saves a file for the User, such as through a clicked download link. */
export type FileSaver = (blob: Blob, name: string) => void;

export interface PresentationDeps {
  timers: PresentationTimers;
  /** Absent: full screen is not offered. */
  fullScreen?: FullScreenTarget;
  /** Draws and reads the current frame in one task; absent or null: no picture. */
  captureFrame?: () => Promise<Blob | null>;
  saveFile: FileSaver;
  /** The Region of the open Data_Hall, or null where none is open. */
  region(): string | null;
  /** The client clock in epoch milliseconds. */
  now(): number;
  /** The Focus_Switch_Key's label, for the hint. */
  focusSwitchLabel(): string;
  /** Moves DOM keyboard focus to the Overlay_Panels. */
  focusOverlays(): void;
  /** Returns keyboard focus to the Hall_View where it is in the Overlay_Panels. */
  leaveOverlays(): void;
  announce(text: string): void;
  /** Starts the Guided_Walk (Req 20.5); absent: the Guided_Walk is not offered. */
  startGuidedWalk?: () => boolean;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** The Region as a file name part: lower case, runs of other characters as one hyphen. */
function regionPart(region: string | null): string {
  const part = (region ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return part === "" ? "hall" : part;
}

/** `rackwalk-<region>-<YYYYMMDD-HHMMSS>.png`, in local time (Req 20.4). */
export function pictureFileName(region: string | null, epochMs: number): string {
  const t = new Date(epochMs);
  const date = `${pad(t.getFullYear(), 4)}${pad(t.getMonth() + 1)}${pad(t.getDate())}`;
  const time = `${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;
  return `rackwalk-${regionPart(region)}-${date}-${time}.png`;
}

/** A `FileSaver` through a temporary object URL and a clicked link in `document`. */
export function downloadSaver(document: Document): FileSaver {
  return (blob, name) => {
    const view = document.defaultView;
    const url = (view?.URL ?? URL).createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
    // Revoked after the click has started the download.
    (view ?? globalThis).setTimeout(() => (view?.URL ?? URL).revokeObjectURL(url), 0);
  };
}

/** The page's own full screen (`requestFullscreen` on the root element). */
export function documentFullScreen(document: Document): FullScreenTarget {
  return {
    isFullScreen: () => document.fullscreenElement !== null,
    enter: () => document.documentElement.requestFullscreen(),
    exit: () => document.exitFullscreen(),
  };
}

export class PresentationController {
  readonly #deps: PresentationDeps;
  readonly #hidden = signal(false);
  readonly #hint = signal<string | null>(null);
  readonly #caption = signal<string | null>(null);
  #hintTimer: unknown = null;
  #focusWhenDrawn = false;

  constructor(deps: PresentationDeps) {
    this.#deps = deps;
  }

  /** Whether the Overlay_Panels are hidden. */
  get panelsHidden(): ReadonlySignal<boolean> {
    return this.#hidden;
  }

  /** The hint that names the key for showing the panels, while shown; else null. */
  get hint(): ReadonlySignal<string | null> {
    return this.#hint;
  }

  get canFullScreen(): boolean {
    return this.#deps.fullScreen !== undefined;
  }

  get canSavePicture(): boolean {
    return this.#deps.captureFrame !== undefined;
  }

  get canGuidedWalk(): boolean {
    return this.#deps.startGuidedWalk !== undefined;
  }

  /** The caption of the Guided_Walk's current leg while it runs; else null (Req 20.6). */
  get caption(): ReadonlySignal<string | null> {
    return this.#caption;
  }

  /** G or its control (Req 20.5). */
  startGuidedWalk(): void {
    this.#deps.startGuidedWalk?.();
  }

  /**
   * The Navigation_Controller reached a leg of the Guided_Walk (`onGuidedCaption`): its caption is
   * shown and announced through the Screen_Reader_Live_Region (Req 20.6); null hides it.
   */
  showCaption(caption: string | null): void {
    this.#caption.value = caption;
    if (caption !== null) this.#deps.announce(caption);
  }

  /** H or its control (Req 20.1, 20.2). */
  togglePanels(): void {
    if (this.#hidden.peek()) {
      this.#show();
      return;
    }
    this.#deps.leaveOverlays();
    this.#hidden.value = true;
    const hint = panelsHiddenHint(this.#deps.focusSwitchLabel());
    this.#hint.value = hint;
    this.#deps.announce(hint);
    this.#clearHintTimer();
    this.#hintTimer = this.#deps.timers.setTimeout(() => {
      this.#hintTimer = null;
      this.#hint.value = null;
    }, PANELS_HINT_MS);
  }

  /** The Focus_Switch_Key while the panels are hidden (Req 20.2). */
  showPanelsAndFocus(): void {
    this.#focusWhenDrawn = true;
    this.#show();
  }

  /** `Shell.tsx` drew the panels shown: the focus of `showPanelsAndFocus` moves now. */
  panelsDrawn(): void {
    if (!this.#focusWhenDrawn || this.#hidden.peek()) return;
    this.#focusWhenDrawn = false;
    this.#deps.focusOverlays();
  }

  /** F or its control (Req 20.3). */
  toggleFullScreen(): void {
    const target = this.#deps.fullScreen;
    if (target === undefined) return;
    const change = target.isFullScreen() ? target.exit() : target.enter();
    change.catch(() => this.#deps.announce("Full screen is not available in this browser."));
  }

  /** P or its control (Req 20.4); resolves the saved file name, or null where none was saved. */
  async savePicture(): Promise<string | null> {
    const capture = this.#deps.captureFrame;
    // Named at the key press, so the name holds the time of the frame.
    const name = pictureFileName(this.#deps.region(), this.#deps.now());
    const blob = capture === undefined ? null : await capture().catch(() => null);
    if (blob === null) {
      this.#deps.announce("The picture could not be saved.");
      return null;
    }
    this.#deps.saveFile(blob, name);
    this.#deps.announce(`Picture saved as ${name}.`);
    return name;
  }

  dispose(): void {
    this.#clearHintTimer();
  }

  #show(): void {
    this.#clearHintTimer();
    this.#hint.value = null;
    this.#hidden.value = false;
  }

  #clearHintTimer(): void {
    if (this.#hintTimer !== null) this.#deps.timers.clearTimeout(this.#hintTimer);
    this.#hintTimer = null;
  }
}
