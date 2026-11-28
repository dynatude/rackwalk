// Tests of the process entry point (tasks.md, task 16.4; Req 1.19). They run the built
// `dist/main.js` in a child process, so `npm run build` must run before `npm test`, as the root
// scripts state. A startup fault must end the process with code 1 and one secret-free message on
// stderr, before anything listens or the SQLite file is created.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));

const directories: string[] = [];

/** Above the 15 s that `runMain` waits, because the child's startup is slow under a full test run. */
const SPAWN_TEST_TIMEOUT_MS = 20_000;

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

interface Exit {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `node dist/main.js` with the arguments in the directory; kills it after `timeoutMs`. */
function runMain(args: readonly string[], cwd: string, timeoutMs = 15_000): Promise<Exit> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN, ...args], { cwd, stdio: "pipe" });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`dist/main.js did not exit within ${timeoutMs} ms`));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe("main.js", () => {
  it("is built", () => {
    expect(existsSync(MAIN), "run `npm run build` before the tests").toBe(true);
  });

  it(
    "exits with code 1 and one secret-free message for a startup fault",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "rackwalk-main-"));
      directories.push(directory);
      const config = join(directory, "bad.config.json");
      writeFileSync(
        config,
        `// A plain-text credential is a startup fault (Req 1.18).
{
  "storage": { "sqlitePath": "var/rackwalk.sqlite" },
  "cloudConnections": [
    {
      "id": "lab",
      "name": "Lab",
      "adapterType": "simulated",
      "credentials": { "token": "plain-secret-0815" },
      "simulated": {
        "regionCount": 1,
        "availabilityZonesPerRegion": 1,
        "hostsPerAvailabilityZone": 1,
        "vmsPerAvailabilityZone": 1
      }
    }
  ]
}
`,
      );

      const exit = await runMain(["--config", config], directory);

      expect(exit.code).toBe(1);
      expect(exit.stdout).toBe("");
      expect(exit.stderr).toContain("cannot start");
      expect(exit.stderr).toContain('"Lab"');
      expect(exit.stderr).toContain('"token"');
      expect(exit.stderr).not.toContain("plain-secret-0815");
      expect(existsSync(join(directory, "var"))).toBe(false);
    },
    SPAWN_TEST_TIMEOUT_MS,
  );

  it(
    "exits with code 1 when the configuration file does not exist",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "rackwalk-main-"));
      directories.push(directory);

      const exit = await runMain([], directory);

      expect(exit.code).toBe(1);
      expect(exit.stdout).toBe("");
      expect(exit.stderr).toContain("rackwalk.config.json");
      expect(exit.stderr).toContain("does not exist");
    },
    SPAWN_TEST_TIMEOUT_MS,
  );
});
