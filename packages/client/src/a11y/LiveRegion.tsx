// The Screen_Reader_Live_Region of the Hall_View (hall-view tasks.md, task 14.6; Requirement 9,
// criteria 3, 4, 15, and 16): a polite WAI-ARIA live region whose changed text screen readers
// announce without moving keyboard focus. The texts come from `announcements.ts`.
//
// The region is a `role="status"` element with `aria-live="polite"` and `aria-atomic="true"`, so a
// screen reader waits for the current utterance and then reads the whole new text. It is hidden
// visually but not from assistive technology, takes no part in the tab order, and never calls
// `focus()`, so keyboard focus stays where it is. The element stays mounted while the text
// changes, because a live region that is added to the page together with its text is not
// announced by every screen reader.
//
// Each announcement carries a sequence number. Announcing the same text twice in a row (focus
// leaving a panel and coming back) changes nothing in the DOM, so nothing would be spoken; an
// odd sequence number appends a no-break space, which changes the text without changing what a
// screen reader says.
import type { CSSProperties, JSX } from "preact";

/** One text to announce; a new `seq` announces the text again even when it is unchanged. */
export interface Announcement {
  text: string;
  seq: number;
}

export interface LiveRegionProps {
  /** The latest announcement, or null before the first one. */
  announcement: Announcement | null;
}

/** Hidden visually, still read by screen readers. */
const VISUALLY_HIDDEN: CSSProperties = {
  position: "absolute",
  width: "1px",
  height: "1px",
  margin: "-1px",
  padding: "0",
  border: "0",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
};

/** The polite live region that speaks each announcement without moving focus. */
export function LiveRegion({ announcement }: LiveRegionProps): JSX.Element {
  const text =
    announcement === null
      ? ""
      : announcement.seq % 2 !== 0
        ? `${announcement.text}\u00a0`
        : announcement.text;
  return (
    <div role="status" aria-live="polite" aria-atomic="true" style={VISUALLY_HIDDEN}>
      {text}
    </div>
  );
}

/** The next announcement after `previous`, with the next sequence number. */
export function nextAnnouncement(previous: Announcement | null, text: string): Announcement {
  return { text, seq: previous === null ? 0 : previous.seq + 1 };
}
