# Backend test support

Test-only code for `@rackwalk/backend`: the fixture Extension (`fixture-extension.ts`), the
fast-check arbitraries (`arb/`) that the unit, property, and integration tests share, and a fake
clock, fake timers, and a fake ticker for the adapter runtime (`fake-runtime.ts`).

Nothing here is imported from `src/`, listed in `src/extensions/modules.ts`, or compiled into
`dist/`. The package `tsconfig.json` builds `src/` only.
