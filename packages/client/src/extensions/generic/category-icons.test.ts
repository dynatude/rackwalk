import { describe, expect, it } from "vitest";
import { CATEGORY_ICON_SIZE, CATEGORY_ICONS, categoryIconOf } from "./category-icons.js";
import { RESOURCE_CATEGORIES } from "./resource-categories.js";

describe("CATEGORY_ICONS", () => {
  it("gives each Resource_Category its own icon", () => {
    const paths = RESOURCE_CATEGORIES.map((category) => {
      const icon = CATEGORY_ICONS[category];
      expect(icon.category).toBe(category);
      return icon.path;
    });
    expect(new Set(paths).size).toBe(RESOURCE_CATEGORIES.length);
  });

  it("is plain path data within the icon box, with nothing to fetch", () => {
    for (const category of RESOURCE_CATEGORIES) {
      const { path } = CATEGORY_ICONS[category];
      expect(path).toMatch(/^M[MLHVCAZ0-9. ]*$/);
      const numbers = path.match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
      expect(numbers.length).toBeGreaterThan(0);
      for (const n of numbers) {
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(CATEGORY_ICON_SIZE);
      }
    }
  });

  it("gives an unnamed provider type the icon of other", () => {
    expect(categoryIconOf("unknown:thing")).toBe(CATEGORY_ICONS.other);
    expect(categoryIconOf("Microsoft.Compute/Disks")).toBe(CATEGORY_ICONS.storage);
  });
});
