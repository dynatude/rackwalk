// The server-rendered pages of the sign-in and Cloud_Sign_In routes (access-and-audit design.md,
// "Sign-in routes" and "CloudSignInFlow, the vault, and the Cloud_Identity routes"; Req 1.5, 1.6,
// 1.8).
//
// Each page is a short HTML document. Every inserted text, such as the reason that the
// Identity_Provider returns, is HTML-escaped. The pages load no script, no style sheet, and no
// client asset. Only the Cloud_Sign_In result page holds one inline script, which closes the
// popup window, and each page holds one inline style element; the Content-Security-Policy of each
// page allows exactly these inline elements by their SHA-256 hashes and nothing else.
//
// The page builders are pure. `sendPage` is the one helper that writes a page to a Fastify reply,
// with `cache-control: no-store`, the Content-Security-Policy, and `referrer-policy: no-referrer`,
// so the code and `state` of a callback URL never travel in a Referer header.
import { createHash } from "node:crypto";
import { AUTH_PATHS } from "@rackwalk/contract";
import type { FastifyReply } from "fastify";

/** One page: the HTML document and the Content-Security-Policy that it needs. */
export interface HtmlPage {
  readonly html: string;
  readonly contentSecurityPolicy: string;
}

// ---------------------------------------------------------------------------------------------
// Fixed texts
// ---------------------------------------------------------------------------------------------

/** The heading of the denial page. */
export const DENIAL_TITLE = "Access to Rackwalk was denied";

/** What the denial page asks a person whose groups map to no Role (Req 1.5). */
export const NO_ROLE_MESSAGE =
  "You signed in, but your account is not assigned to any Rackwalk Role. Contact an Administrator to get access to Rackwalk.";

/** What the denial page says before the Identity_Provider's reason (Req 1.6). */
export const SIGN_IN_FAILED_MESSAGE = "The sign-in failed. The Identity_Provider gave this reason:";

/** The heading of the signed-out page. */
export const SIGNED_OUT_TITLE = "You signed out of Rackwalk";

/** The text of the link that starts a new sign-in. */
export const SIGN_IN_AGAIN_TEXT = "Sign in again";

/** The heading of the Cloud_Sign_In result page for each result. */
export const CLOUD_SIGN_IN_RESULT_TITLES = Object.freeze({
  connected: "Cloud sign-in completed",
  failed: "Cloud sign-in failed",
} as const);

/** The text of the Cloud_Sign_In result page below the result, for a popup that stays open. */
export const CLOUD_SIGN_IN_CLOSE_TEXT = "You can close this window and return to Rackwalk.";

// ---------------------------------------------------------------------------------------------
// Escaping and the inline elements
// ---------------------------------------------------------------------------------------------

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** The text with `&`, `<`, `>`, `"`, and `'` replaced by character references. Pure. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

/** The one style element of every page. */
const PAGE_STYLE =
  "body{font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;line-height:1.5}" +
  "p.reason{white-space:pre-wrap;overflow-wrap:anywhere;border-left:4px solid #b00020;padding-left:1rem}";

/** The inline script of the Cloud_Sign_In result page: it closes the popup window. */
const CLOSE_SCRIPT = "window.close();";

function cspHash(source: string): string {
  return `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;
}

const STYLE_HASH = cspHash(PAGE_STYLE);
const CLOSE_SCRIPT_HASH = cspHash(CLOSE_SCRIPT);

/** The policy of a page without script: nothing but its own inline style. */
const NO_SCRIPT_POLICY = [
  "default-src 'none'",
  `style-src ${STYLE_HASH}`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** The policy of the Cloud_Sign_In result page: its own inline style and its close script. */
const CLOSE_SCRIPT_POLICY = [
  "default-src 'none'",
  `style-src ${STYLE_HASH}`,
  `script-src ${CLOSE_SCRIPT_HASH}`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** A complete document around an already escaped body. */
function documentOf(title: string, body: string, script?: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title)} - Rackwalk</title>`,
    `<style>${PAGE_STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    `<h1>${escapeHtml(title)}</h1>`,
    body,
    "</main>",
    ...(script === undefined ? [] : [`<script>${script}</script>`]),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function signInLink(): string {
  return `<p><a href="${escapeHtml(AUTH_PATHS.signIn)}">${escapeHtml(SIGN_IN_AGAIN_TEXT)}</a></p>`;
}

// ---------------------------------------------------------------------------------------------
// The pages
// ---------------------------------------------------------------------------------------------

/** Why the denial page denies access. */
export type DenialReason =
  /** The sign-in failed; `reason` is the Identity_Provider's reason or a fixed one (Req 1.6). */
  | { readonly kind: "failed"; readonly reason: string }
  /** The person's Identity_Provider groups map to no Role (Req 1.5). */
  | { readonly kind: "no-role" };

/**
 * The denial page: for a failed sign-in, the reason with a link to sign in again (Req 1.6); for
 * groups that map to no Role, the request to contact an Administrator (Req 1.5). Pure.
 */
export function denialPage(denial: DenialReason): HtmlPage {
  const body =
    denial.kind === "no-role"
      ? `<p>${escapeHtml(NO_ROLE_MESSAGE)}</p>`
      : [
          `<p>${escapeHtml(SIGN_IN_FAILED_MESSAGE)}</p>`,
          `<p class="reason">${escapeHtml(denial.reason)}</p>`,
          signInLink(),
        ].join("\n");
  return { html: documentOf(DENIAL_TITLE, body), contentSecurityPolicy: NO_SCRIPT_POLICY };
}

/** The page shown after sign-out, with a link to sign in again (Req 1.8). Pure. */
export function signedOutPage(): HtmlPage {
  const body = [`<p>${escapeHtml("Your Rackwalk Session has ended.")}</p>`, signInLink()].join(
    "\n",
  );
  return { html: documentOf(SIGNED_OUT_TITLE, body), contentSecurityPolicy: NO_SCRIPT_POLICY };
}

/** What the Cloud_Sign_In result page states. */
export interface CloudSignInResult {
  readonly outcome: "connected" | "failed";
  /** The result in words, such as the provider's reason of a failure. */
  readonly message: string;
}

/**
 * The last page of the Cloud_Sign_In popup: it states the result and closes itself. The result
 * reaches the hall tab over the State_Sync socket, so the page needs to tell its opener nothing
 * (design choice 10). Pure.
 */
export function cloudSignInResultPage(result: CloudSignInResult): HtmlPage {
  const body = [
    `<p${result.outcome === "failed" ? ' class="reason"' : ""}>${escapeHtml(result.message)}</p>`,
    `<p>${escapeHtml(CLOUD_SIGN_IN_CLOSE_TEXT)}</p>`,
  ].join("\n");
  return {
    html: documentOf(CLOUD_SIGN_IN_RESULT_TITLES[result.outcome], body, CLOSE_SCRIPT),
    contentSecurityPolicy: CLOSE_SCRIPT_POLICY,
  };
}

/** The heading of the Cloud_Sign_In choice page. */
export const CLOUD_SIGN_IN_CHOOSE_TITLE = "Choose how to connect";

/** The text of the submit button of the Cloud_Sign_In choice page. */
export const CLOUD_SIGN_IN_CHOOSE_SUBMIT = "Connect";

/** The policy of the Cloud_Sign_In choice page: its own inline style and a form posted to itself. */
const CHOOSE_FORM_POLICY = [
  "default-src 'none'",
  `style-src ${STYLE_HASH}`,
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** What the Cloud_Sign_In choice page offers. */
export interface CloudSignInChoice {
  /** The name of the Cloud_Connection whose Cloud_Identity the User connects. */
  readonly connectionName: string;
  /** The pending Cloud_Sign_In that the form posts back. */
  readonly pendingId: string;
  /** The roles at the provider, at least one. */
  readonly choices: readonly { readonly id: string; readonly label: string }[];
}

/**
 * The page of a `choose` step of a Cloud_Sign_In (decisions item 35): one radio button per role
 * that the provider offers, posted as a same-origin form to the choose route with the pending
 * identifier. No script. Pure.
 */
export function cloudSignInChoosePage(choice: CloudSignInChoice): HtmlPage {
  const options = choice.choices.map((option, index) => {
    const id = `choice-${index}`;
    const checked = index === 0 ? " checked" : "";
    return `<p><input type="radio" id="${id}" name="choice" value="${escapeHtml(option.id)}" required${checked}> <label for="${id}">${escapeHtml(option.label)}</label></p>`;
  });
  const body = [
    `<p>${escapeHtml(`The provider of ${choice.connectionName} offers several ways to connect. Choose one.`)}</p>`,
    `<form method="post" action="${escapeHtml(AUTH_PATHS.cloudSignInChoose)}">`,
    `<input type="hidden" name="pendingId" value="${escapeHtml(choice.pendingId)}">`,
    "<fieldset>",
    `<legend>${escapeHtml(CLOUD_SIGN_IN_CHOOSE_TITLE)}</legend>`,
    ...options,
    "</fieldset>",
    `<p><button type="submit">${escapeHtml(CLOUD_SIGN_IN_CHOOSE_SUBMIT)}</button></p>`,
    "</form>",
  ].join("\n");
  return {
    html: documentOf(CLOUD_SIGN_IN_CHOOSE_TITLE, body),
    contentSecurityPolicy: CHOOSE_FORM_POLICY,
  };
}

// ---------------------------------------------------------------------------------------------
// Sending a page
// ---------------------------------------------------------------------------------------------

/** The `cache-control` of every page. */
export const PAGE_CACHE_CONTROL = "no-store";

/** Writes a page to the reply with its status code and headers (file header). */
export function sendPage(reply: FastifyReply, statusCode: number, page: HtmlPage): FastifyReply {
  return reply
    .code(statusCode)
    .header("content-type", "text/html; charset=utf-8")
    .header("cache-control", PAGE_CACHE_CONTROL)
    .header("content-security-policy", page.contentSecurityPolicy)
    .header("referrer-policy", "no-referrer")
    .header("x-content-type-options", "nosniff")
    .send(page.html);
}
