// The example Backend_Configuration (task 17.1; Req 1.1, 1.5, 1.14, 1.19) passes every startup
// check with the compiled Extension modules. The smoke test of task 17.2 starts a backend from it.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GENERIC_EXTENSION_NAME } from "@rackwalk/extension-generic";
import { NETWORK_EXTENSION_NAME } from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { COMPUTE_EXTENSION_NAME } from "../extensions/compute.js";
import { loadConfig } from "./load-config.js";

const PACKAGE_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const EXAMPLE_ARGUMENT = "config/example.simulated.json";

describe("the example Backend_Configuration", () => {
  it("loads with the compiled Extension modules, the way `npm run start:example` loads it", async () => {
    // npm runs a workspace script in the package directory, so `--config` resolves from there.
    // The checks run as in production, without the test option `plainHttpForTests`: the example
    // has a `server.tls` section and an `https` publicUrl (access-and-audit task 9.3).
    const loaded = await loadConfig({
      argv: ["--config", EXAMPLE_ARGUMENT],
      cwd: PACKAGE_DIRECTORY,
    });
    if (!loaded.ok) {
      expect.fail(loaded.faults.map((fault) => fault.message).join("\n"));
    }
    const { parsed, cloudConnections, registry } = loaded.config;

    expect(parsed.server.host).toBe("127.0.0.1");
    // The access-and-audit sections (Req 5.1, 5.3, 5.6). Every secret is a Secret_Reference that
    // a developer supplies: the TLS private key in the git-ignored var/ directory, the client
    // secret in the environment. The file holds no secret value.
    expect(parsed.server.publicUrl).toBe(`https://localhost:${parsed.server.port}`);
    const tls = parsed.server.tls;
    expect(tls).toBeDefined();
    expect(resolve(PACKAGE_DIRECTORY, "config", tls?.certificateFile ?? "")).toBe(
      join(PACKAGE_DIRECTORY, "var", "tls", "localhost.crt"),
    );
    expect(tls?.privateKey).toEqual({ secretRef: { store: "localhost.key" } });
    expect(resolve(PACKAGE_DIRECTORY, "config", parsed.secretStore?.directory ?? "")).toBe(
      join(PACKAGE_DIRECTORY, "var", "tls"),
    );
    expect(parsed.access?.identityProvider?.clientSecret).toEqual({
      secretRef: { env: "RACKWALK_OIDC_CLIENT_SECRET" },
    });
    expect(parsed.access?.roleGroups).toEqual({
      Member: ["rackwalk-users"],
      Administrator: ["rackwalk-admins"],
    });
    expect(parsed.audit?.output).toEqual({ stdout: true });
    expect(resolve(PACKAGE_DIRECTORY, "config", parsed.storage.sqlitePath)).toBe(
      join(PACKAGE_DIRECTORY, "var", "rackwalk.sqlite"),
    );
    // administration Req 1.9: the credential key of saved Cloud_Connections is a Secret_Reference
    // to the environment, so the file holds no key.
    expect(parsed.storage.credentialKey).toEqual({
      secretRef: { env: "RACKWALK_CREDENTIAL_KEY" },
    });
    // The client's build output; it need not exist, since a missing directory is no fault.
    const { clientAssetsDir } = parsed.server;
    expect(clientAssetsDir).toBeDefined();
    expect(resolve(PACKAGE_DIRECTORY, "config", clientAssetsDir ?? "")).toBe(
      join(PACKAGE_DIRECTORY, "..", "client", "dist", "app"),
    );
    expect(registry.declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);

    expect(cloudConnections).toHaveLength(2);
    const settings = cloudConnections.map(({ simSettings }) => simSettings);
    expect(settings.every((sim) => sim?.seed !== undefined)).toBe(true);
    expect(settings.map((sim) => sim?.hideHosts)).toEqual([false, true]);
    expect(settings[0]?.hostsPerAvailabilityZone).toBeGreaterThan(0);
    for (const sim of settings) {
      expect(sim?.faultRate).toBeGreaterThan(0);
      expect(sim?.faultDuration).toBeGreaterThan(0);
    }
    expect(settings[0]?.migrationRate).toBeGreaterThan(0);
  });

  it("is the file that the root `start:example` script passes to the backend's `start`, after the client build", async () => {
    const rootPackage = JSON.parse(
      await readFile(join(PACKAGE_DIRECTORY, "../../package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const backendPackage = JSON.parse(
      await readFile(join(PACKAGE_DIRECTORY, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };

    expect(backendPackage.scripts.start).toBe("node dist/main.js");
    expect(rootPackage.scripts["start:example"]).toBe(
      "npm run build && npm run build --workspace=@rackwalk/client && " +
        `npm run start --workspace=@rackwalk/backend -- --config ${EXAMPLE_ARGUMENT}`,
    );
  });
});
