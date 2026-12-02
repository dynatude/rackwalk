// The browser-mode accessibility suite (hall-view tasks.md, task 14.10; design.md, "Testing
// Strategy"). `npm run test:browser --workspace=@rackwalk/client` runs it in headless Chromium
// through the Playwright provider, for the checks that need real CSS layout and a real tab ring:
// no keyboard trap (Requirement 9, criterion 10), the Focus_Switch_Key (criteria 7 and 8), and
// visible focus. The suite's files are `test/browser/**/*.browser.ts`, which the root
// `vitest.config.ts` (`*.test.ts` only) never includes, so `npm test` does not run them.
//
// The browser comes from `npx playwright install chromium`. This file is the whole configuration
// of the run: it does not read `vite.config.ts` (the build and development server) or the root
// `vitest.config.ts`, and JSX in the sources follows `jsxImportSource` in `tsconfig.json`.
//
// `commands.emulateMedia` lets a test set the `forced-colors` and `prefers-contrast` media features
// (hall-polish task 22.11; Requirement 23, criterion 6) through Playwright's `page.emulateMedia`,
// which applies to the tester page and the test's iframe in it. `test/browser/overlays-layout.
// browser.ts` declares its type for `commands` of `vitest/browser`.
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

/** The media features that `commands.emulateMedia` sets; null resets a feature. */
interface EmulatedMedia {
  forcedColors: "active" | "none" | null;
  contrast: "more" | "no-preference" | null;
}

const emulateMedia: BrowserCommand<[media: EmulatedMedia]> = async (context, media) => {
  if (context.provider.name !== "playwright") {
    throw new Error(`emulateMedia needs the Playwright provider, not ${context.provider.name}.`);
  }
  await context.page.emulateMedia(media);
};

export default defineConfig({
  // Pre-bundled before the first test file loads; found later, Vite reloads the running test.
  optimizeDeps: { include: ["axe-core", "preact/test-utils"] },
  test: {
    name: "@rackwalk/client (browser)",
    include: ["test/browser/**/*.browser.ts"],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: "chromium" }],
      // Wide enough for the hall area and the overlay column side by side.
      viewport: { width: 1280, height: 900 },
      // A failure reports the focused element and the problem; no screenshot files in the tree.
      screenshotFailures: false,
      commands: { emulateMedia },
    },
  },
});
