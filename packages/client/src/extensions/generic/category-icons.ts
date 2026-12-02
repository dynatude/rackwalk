// The Resource_Category_Icons of the Generic client part (hall-polish Requirement 3, criterion 7;
// design choice 5).
//
// Every icon here is drawn for Rackwalk from plain rectangles, lines, and arcs. None is taken from,
// traced from, or modelled on the AWS Architecture Icons or the Azure architecture icons, whose
// terms do not cover their use as icons in a product (decisions item 39). The icons are bundled as
// path data and no icon is fetched at run time; the face shaders rasterize them in the browser
// when the Generic part's materials are built (task 14.1).
//
// Each icon is one SVG path `d` string in a 24 × 24 box, filled with the even-odd rule, so an
// enclosed subpath cuts a hole. Its subpaths touch but do not overlap except where they cut a hole.
// The strokes are at least 1.5 units wide, so each shape survives rasterization at small sizes.
import {
  RESOURCE_CATEGORIES,
  type ResourceCategory,
  resourceCategoryOf,
} from "./resource-categories.js";

/** The width and height of the box that every icon's path data is drawn in. */
export const CATEGORY_ICON_SIZE = 24;

/** The fill rule of every icon (the `fillRule` of `Path2D` filling in the browser). */
export const CATEGORY_ICON_FILL_RULE = "evenodd";

/** One Resource_Category_Icon. */
export interface CategoryIcon {
  readonly category: ResourceCategory;
  /** SVG path data in a `CATEGORY_ICON_SIZE` square box, filled with `CATEGORY_ICON_FILL_RULE`. */
  readonly path: string;
}

/** The path data of each icon, with what it shows. */
const PATHS: Readonly<Record<ResourceCategory, string>> = {
  // A processor chip: a square body with a square hole and two pins on each side.
  compute: [
    "M6 6H18V18H6Z M9 9V15H15V9Z",
    "M8 2H10V5H8Z M14 2H16V5H14Z M8 19H10V22H8Z M14 19H16V22H14Z",
    "M2 8H5V10H2Z M2 14H5V16H2Z M19 8H22V10H19Z M19 14H22V16H19Z",
  ].join(" "),
  // Three drive trays, each with an activity light cut out at the right.
  storage: [
    "M3 3H21V8H3Z M16 4.5H18V6.5H16Z",
    "M3 9.5H21V14.5H3Z M16 11H18V13H16Z",
    "M3 16H21V21H3Z M16 17.5H18V19.5H16Z",
  ].join(" "),
  // A cylinder with two curved bands cut across it.
  database: [
    "M4 5A8 3 0 0 1 20 5V19A8 3 0 0 1 4 19Z",
    "M5 7.5A8 3 0 0 0 19 7.5V9A8 3 0 0 1 5 9Z",
    "M5 12.5A8 3 0 0 0 19 12.5V14A8 3 0 0 1 5 14Z",
  ].join(" "),
  // Three nodes joined by a branching line.
  network: [
    "M9 2H15V8H9Z M2 16H8V22H2Z M16 16H22V22H16Z",
    "M11 8H13V11H11Z M4 11H20V13H4Z M4 13H6V16H4Z M18 13H20V16H18Z",
  ].join(" "),
  // A shield with a keyhole cut out.
  "security-identity": [
    "M12 2L20 5V11C20 16 16.5 20 12 22C7.5 20 4 16 4 11V5Z",
    "M10.5 11.5A2.5 2.5 0 1 1 13.5 11.5L14 16H10Z",
  ].join(" "),
  // Three boxes stacked as a pyramid.
  containers: "M7.5 3H16.5V11H7.5Z M2 13H11V21H2Z M13 13H22V21H13Z",
  // An envelope: a frame with the flap's V left standing between two holes.
  "messaging-integration": [
    "M2 5H22V19H2Z",
    "M7 7H17L12 10.75Z",
    "M4 7.75L12 13.75L20 7.75V17H4Z",
  ].join(" "),
  // A bar chart on a baseline.
  analytics: "M2 20H22V22H2Z M4 12H8V18H4Z M10 6H14V18H10Z M16 9H20V18H16Z",
  // Three sliders, each a track with a knob.
  management: [
    "M3 5H14V7H3Z M14 3H18V9H14Z M18 5H21V7H18Z",
    "M3 11H6V13H3Z M6 9H10V15H6Z M10 11H21V13H10Z",
    "M3 17H12V19H3Z M12 15H16V21H12Z M16 17H21V19H16Z",
  ].join(" "),
  // A square frame with three dots: "something else".
  other: "M3 3H21V21H3Z M5 5H19V19H5Z M7 11H9V13H7Z M11 11H13V13H11Z M15 11H17V13H15Z",
};

/** The Resource_Category_Icon of each Resource_Category. */
export const CATEGORY_ICONS: Readonly<Record<ResourceCategory, CategoryIcon>> = Object.freeze(
  Object.fromEntries(
    RESOURCE_CATEGORIES.map((category) => [
      category,
      Object.freeze({ category, path: PATHS[category] }),
    ]),
  ) as Record<ResourceCategory, CategoryIcon>,
);

/** The Resource_Category_Icon of a provider type; a type that the map does not name gets `other`. */
export function categoryIconOf(providerType: string | undefined): CategoryIcon {
  return CATEGORY_ICONS[resourceCategoryOf(providerType)];
}
