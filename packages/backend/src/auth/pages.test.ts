// Unit tests of the server-rendered pages (access-and-audit tasks.md, task 8.9; design.md,
// "Sign-in routes"; Req 1.5, 1.6, 1.8): every inserted text is HTML-escaped, the denial page asks a
// person without a Role to contact an Administrator, the Content-Security-Policy of each page
// allows exactly its inline elements by their SHA-256 hashes, and `sendPage` sets the security
// headers.
import { createHash } from "node:crypto";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  cloudSignInChoosePage,
  cloudSignInResultPage,
  DENIAL_TITLE,
  denialPage,
  escapeHtml,
  type HtmlPage,
  NO_ROLE_MESSAGE,
  SIGN_IN_FAILED_MESSAGE,
  sendPage,
  signedOutPage,
} from "./pages.js";

const HOSTILE = `<img src=x onerror="alert('x')">&`;
const HOSTILE_ESCAPED = "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;";

function sha256Source(source: string): string {
  return `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;
}

/** The contents of every element `tag` of a document. */
function inlineContents(html: string, tag: "style" | "script"): string[] {
  const pattern = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  return [...html.matchAll(pattern)].map((match) => match[1] ?? "");
}

/** The source list of one directive of a Content-Security-Policy. */
function directive(policy: string, name: string): string[] | undefined {
  for (const part of policy.split(";")) {
    const [directiveName, ...sources] = part.trim().split(/\s+/);
    if (directiveName === name) return sources;
  }
  return undefined;
}

/** The page's policy allows exactly its inline style and scripts, by hash. */
function expectPolicyMatchesInlineContent(page: HtmlPage): void {
  const policy = page.contentSecurityPolicy;
  expect(directive(policy, "default-src")).toStrictEqual(["'none'"]);
  expect(directive(policy, "base-uri")).toStrictEqual(["'none'"]);
  expect(directive(policy, "frame-ancestors")).toStrictEqual(["'none'"]);
  const styles = inlineContents(page.html, "style");
  expect(styles).toHaveLength(1);
  expect(directive(policy, "style-src")).toStrictEqual(styles.map(sha256Source));
  const scripts = inlineContents(page.html, "script");
  if (scripts.length === 0) {
    expect(directive(policy, "script-src")).toBeUndefined();
  } else {
    expect(directive(policy, "script-src")).toStrictEqual(scripts.map(sha256Source));
  }
  // No external script, style sheet, or other asset.
  expect(page.html).not.toMatch(/<script[^>]*\ssrc=/i);
  expect(page.html).not.toMatch(/<link\b/i);
  expect(page.html).not.toMatch(/<img\b/i);
}

describe("escapeHtml", () => {
  it("replaces the five HTML special characters", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
    expect(escapeHtml(HOSTILE)).toBe(HOSTILE_ESCAPED);
  });

  it("leaves other text unchanged", () => {
    expect(escapeHtml("Sign-in failed: invalid_grant (code 400)")).toBe(
      "Sign-in failed: invalid_grant (code 400)",
    );
  });
});

describe("denialPage", () => {
  it("asks a person whose groups map to no Role to contact an Administrator (Req 1.5)", () => {
    const page = denialPage({ kind: "no-role" });
    expect(NO_ROLE_MESSAGE).toMatch(/Contact an Administrator/);
    expect(page.html).toContain(escapeHtml(NO_ROLE_MESSAGE));
    expect(page.html).toContain(escapeHtml(DENIAL_TITLE));
    expect(inlineContents(page.html, "script")).toHaveLength(0);
    expectPolicyMatchesInlineContent(page);
  });

  it("shows the Identity_Provider's reason HTML-escaped (Req 1.6)", () => {
    const page = denialPage({ kind: "failed", reason: HOSTILE });
    expect(page.html).toContain(escapeHtml(SIGN_IN_FAILED_MESSAGE));
    expect(page.html).toContain(HOSTILE_ESCAPED);
    expect(page.html).not.toContain(HOSTILE);
    expect(page.html).not.toContain("<img");
    expect(page.html).toContain('href="/auth/sign-in"');
    expectPolicyMatchesInlineContent(page);
  });
});

describe("signedOutPage", () => {
  it("links to a new sign-in and holds no script (Req 1.8)", () => {
    const page = signedOutPage();
    expect(page.html).toContain('href="/auth/sign-in"');
    expect(inlineContents(page.html, "script")).toHaveLength(0);
    expectPolicyMatchesInlineContent(page);
  });
});

describe("cloudSignInResultPage", () => {
  it("escapes the result and allows only its own close script", () => {
    const page = cloudSignInResultPage({ outcome: "failed", message: HOSTILE });
    expect(page.html).toContain(HOSTILE_ESCAPED);
    expect(page.html).not.toContain(HOSTILE);
    expect(inlineContents(page.html, "script")).toStrictEqual(["window.close();"]);
    expect(directive(page.contentSecurityPolicy, "form-action")).toStrictEqual(["'none'"]);
    expectPolicyMatchesInlineContent(page);
  });
});

describe("cloudSignInChoosePage", () => {
  it("escapes the Cloud_Connection name, the pending identifier, and every choice", () => {
    const page = cloudSignInChoosePage({
      connectionName: HOSTILE,
      pendingId: `"><b>`,
      choices: [
        { id: `a"b`, label: HOSTILE },
        { id: "operator", label: "Operator" },
      ],
    });
    expect(page.html).not.toContain(HOSTILE);
    expect(page.html).not.toContain(`"><b>`);
    expect(page.html).toContain('value="&quot;&gt;&lt;b&gt;"');
    expect(page.html).toContain('value="a&quot;b"');
    expect(page.html).toContain('<form method="post" action="/auth/cloud/choose">');
    expect(directive(page.contentSecurityPolicy, "form-action")).toStrictEqual(["'self'"]);
    expectPolicyMatchesInlineContent(page);
  });
});

describe("sendPage", () => {
  it("sends the page with its status, policy, and the security headers", async () => {
    const page = denialPage({ kind: "failed", reason: "The Identity_Provider refused." });
    const app = Fastify({ logger: false });
    app.get("/page", async (_request, reply) => sendPage(reply, 403, page));
    try {
      const response = await app.inject({ method: "GET", url: "/page" });
      expect(response.statusCode).toBe(403);
      expect(response.body).toBe(page.html);
      expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["content-security-policy"]).toBe(page.contentSecurityPolicy);
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    } finally {
      await app.close();
    }
  });
});
