// The Extension modules compiled into this build (design choices 4 and 16).
//
// Each Extension is a code module of the Rackwalk build, not a data file. The Extension_Registry
// takes this list by default and enables each module as the Backend_Configuration states
// (Req 9.1, 9.33). The Compute_Extension comes first, so its kinds come first in every list that
// the registry gives. The network-topology and generic-resources specs add their modules here.
//
// The test-only fixture Extension (`test/support/fixture-extension.ts`) is never listed here:
// tests pass it to the registry builder in a module list of their own.
import type { ExtensionModule } from "@rackwalk/contract";
import { computeExtension } from "./compute.js";

/** The compiled Extension modules, in the order in which the registry lists the enabled ones. */
export const EXTENSION_MODULES: readonly ExtensionModule[] = [computeExtension];
