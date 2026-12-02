// The Filter panel (hall-polish tasks.md, task 20.6; Requirement 14, criteria 1, 6, and 9): the
// groups of the Filter of `selection/filter.ts` as checkboxes, and, while a Filter is active, that
// it is active, the count of the matching Equipment items, and a control that clears it. The
// owner places it beside the Health_Summary.
//
// The groups sit in a native `<details>` disclosure, as the Keyboard_Help's list does. The `i` key
// of the Hall_View opens it through the `open` prop and moves focus to its summary,
// `FILTER_PANEL_SUMMARY_ID`; `onToggle` reports each open and close.
//
// The choices of each group come from the current Data_Hall: the Equipment_Kinds of the
// declarations, the Health_States in the Severity_Order, the Power_States, and the
// Availability_Zones, provider types, and tags that its drawable Equipment items carry. A group
// with no choice is left out. Each change of a checkbox sets the new Filter on the store, which
// dims the other items and leaves the selection, Tab, and the Next_Issue order as they are
// (Requirement 14, criterion 5); opening another Data_Hall clears it in the store (criterion 9).
import {
  type ExtensionDeclarationPublic,
  type KindName,
  type PowerState,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import { useMemo } from "preact/hooks";
import type { AppStore } from "../app/store.js";
import { type Filter, filterActive, PROVIDER_TYPE_FIELD, TAGS_FIELD } from "../selection/filter.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import { kindLabel } from "./overlay-text.js";
import {
  BUTTON_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface FilterPanelProps {
  store: AppStore;
  /** Whether the groups are open. */
  open?: boolean;
  /** Called with the disclosure's open state after each open and close. */
  onToggle?: (open: boolean) => void;
}

/** The id of the Filter panel's summary, which receives keyboard focus on `i`. */
export const FILTER_PANEL_SUMMARY_ID = "rw-filter-summary";

const POWER_STATES: readonly PowerState[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
];

/** The groups of the Filter by their field in `Filter`. */
type GroupKey = keyof Filter;

interface FilterGroup {
  key: GroupKey;
  legend: string;
  choices: readonly { value: string; label: string }[];
}

const FIELDSET_STYLE: CSSProperties = { border: "none", margin: "4px 0", padding: 0 };
const LEGEND_STYLE: CSSProperties = { ...SUBHEADING_STYLE, padding: 0 };
const CHOICE_STYLE: CSSProperties = { ...textStyle("panel-text"), display: "block" };

/** The text of the active Filter's status (Requirement 14, criterion 6). */
export function filterStatusText(matching: number): string {
  return `Filter active: ${matching} matching equipment ${matching === 1 ? "item" : "items"}`;
}

/** The groups and their choices for the current Data_Hall; see the file header. */
export function filterGroups(
  state: DisplayedState | null,
  decls: readonly ExtensionDeclarationPublic[],
): FilterGroup[] {
  const kinds: KindName[] = [];
  for (const decl of decls) {
    for (const kind of decl.equipmentKinds) if (!kinds.includes(kind.name)) kinds.push(kind.name);
  }
  const zones = new Set<string>();
  const types = new Set<string>();
  const tags = new Set<string>();
  if (state !== null) {
    for (const key of state.placements.keys()) {
      const entity = state.entities.get(key);
      if (entity === undefined || !isEquipmentResolved(state, key)) continue;
      if (entity.availabilityZone !== undefined) zones.add(entity.availabilityZone);
      const type = entity.fields[PROVIDER_TYPE_FIELD];
      if (typeof type === "string") types.add(type);
      const tagValue = entity.fields[TAGS_FIELD];
      for (const tag of Array.isArray(tagValue) ? tagValue : [tagValue]) {
        if (typeof tag === "string") tags.add(tag);
      }
    }
  }
  const plain = (values: Iterable<string>) =>
    [...values].sort().map((value) => ({ value, label: value }));
  const groups: FilterGroup[] = [
    {
      key: "equipmentKinds",
      legend: "Equipment kind",
      choices: kinds.map((value) => ({ value, label: kindLabel(value) })),
    },
    {
      key: "health",
      legend: "Health",
      choices: SEVERITY_ORDER.map((value) => ({ value, label: value })),
    },
    {
      key: "power",
      legend: "Power",
      choices: POWER_STATES.map((value) => ({ value, label: value })),
    },
    { key: "zones", legend: "Availability zone", choices: plain(zones) },
    { key: "providerTypes", legend: "Provider type", choices: plain(types) },
    { key: "tags", legend: "Tags", choices: plain(tags) },
  ];
  return groups.filter((group) => group.choices.length > 0);
}

/** The Filter with `value` added to or removed from the group `key`. */
export function toggleFilterValue(filter: Filter, key: GroupKey, value: string): Filter {
  const next: Filter = { ...filter, [key]: new Set<string>(filter[key] as ReadonlySet<string>) };
  const set = next[key] as Set<string>;
  if (set.has(value)) set.delete(value);
  else set.add(value);
  return next;
}

/** The Filter panel; see the file header. */
export function FilterPanel({ store, open = false, onToggle }: FilterPanelProps): JSX.Element {
  const filter = store.filter.value;
  const dimming = store.dimming.value;
  const state = store.displayed.value;
  const version = store.hallVersion.value;
  const decls = store.declarations.value;
  const groups = useMemo(() => {
    void version;
    return filterGroups(state, decls);
  }, [state, version, decls]);
  const active = filterActive(filter);
  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-label="Filter">
      {active ? (
        <p style={{ ...textStyle("panel-text"), margin: "4px 0" }}>
          <span role="status">{filterStatusText(dimming.matching)}</span>{" "}
          <button type="button" style={BUTTON_STYLE} onClick={() => store.clearFilter()}>
            Clear filter
          </button>
        </p>
      ) : null}
      <details
        open={open}
        onToggle={
          onToggle === undefined
            ? undefined
            : (event) => onToggle((event.currentTarget as HTMLDetailsElement).open)
        }
      >
        <summary
          id={FILTER_PANEL_SUMMARY_ID}
          style={{ ...textStyle("panel-text"), fontWeight: 600, cursor: "pointer" }}
        >
          Filter
        </summary>
        {state === null ? (
          <p style={MUTED_STYLE}>No data hall is open.</p>
        ) : (
          groups.map((group) => (
            <fieldset key={group.key} style={FIELDSET_STYLE}>
              <legend style={LEGEND_STYLE}>{group.legend}</legend>
              {group.choices.map((choice) => (
                <label key={choice.value} style={CHOICE_STYLE}>
                  <input
                    type="checkbox"
                    checked={(filter[group.key] as ReadonlySet<string>).has(choice.value)}
                    onChange={() =>
                      store.setFilter(
                        toggleFilterValue(store.filter.peek(), group.key, choice.value),
                      )
                    }
                  />{" "}
                  {choice.label}
                </label>
              ))}
            </fieldset>
          ))
        )}
      </details>
    </section>
  );
}
