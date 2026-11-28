// A fake Identity_Provider for tests and the benchmark (access-and-audit design.md,
// "IdentityProviderClient"). It implements the IdentityProviderClient interface without any
// network: `beginSignIn` answers an authorization URL on a fake issuer that carries the `state`,
// and `completeSignIn` checks that the callback query carries a code and the pending sign-in's
// `state`, then answers the outcome the test configured: a signed-in identity with groups, or a
// failure with a reason and, optionally, an identity.
//
// A test drives a sign-in as a browser would: GET `/auth/sign-in`, read the `state` from the
// Location header (or call `callbackQuery(location)`), and GET `/auth/callback?<query>` with the
// sign-in cookie.
import { randomBytes } from "node:crypto";
import type {
  BeginSignInInput,
  CompleteSignInInput,
  EndSessionInput,
  IdentityProviderClient,
  SignInCompletion,
  SignInStart,
} from "../../src/auth/identity-provider.js";
import type { UserIdentity } from "../../src/auth/session-store.js";
import { SecretText } from "../../src/config/secrets.js";

/** The issuer of every identity that the fake returns. */
export const FAKE_ISSUER = "https://idp.fake.test";

/** The authorization endpoint of the fake issuer. */
export const FAKE_AUTHORIZATION_ENDPOINT = `${FAKE_ISSUER}/authorize`;

/** The end-session endpoint of the fake issuer, where `withEndSession` is on. */
export const FAKE_END_SESSION_ENDPOINT = `${FAKE_ISSUER}/logout`;

/** The code that `callbackQuery` puts into a callback. */
export const FAKE_AUTHORIZATION_CODE = "fake-authorization-code";

/** The User that the fake signs in by default. */
export interface FakeUser {
  readonly subject: string;
  readonly displayName?: string;
  readonly groups: readonly string[];
}

type FakeOutcome =
  | { readonly kind: "user"; readonly user: FakeUser }
  | { readonly kind: "failure"; readonly reason: string; readonly identity?: UserIdentity };

export class FakeIdentityProvider implements IdentityProviderClient {
  #outcome: FakeOutcome = {
    kind: "user",
    user: { subject: "member-1", displayName: "Member One", groups: ["rackwalk-users"] },
  };
  #beginFailure: string | undefined;
  #endSession = false;
  #beginCalls = 0;
  #completeCalls = 0;

  /** Every later callback signs in this User. */
  signInAs(user: FakeUser): this {
    this.#outcome = { kind: "user", user };
    return this;
  }

  /** Every later callback fails with `reason`, returning `identity` where given (Req 4.5). */
  failWith(reason: string, identity?: UserIdentity): this {
    this.#outcome =
      identity === undefined ? { kind: "failure", reason } : { kind: "failure", reason, identity };
    return this;
  }

  /** Every later `beginSignIn` fails with `reason`, as a failed discovery does; `undefined` ends it. */
  failBeginWith(reason: string | undefined): this {
    this.#beginFailure = reason;
    return this;
  }

  /** Whether the fake offers an end-session URL. Off by default. */
  withEndSession(on = true): this {
    this.#endSession = on;
    return this;
  }

  /** The number of `beginSignIn` calls. */
  get beginCalls(): number {
    return this.#beginCalls;
  }

  /** The number of `completeSignIn` calls, which stand for token exchanges. */
  get completeCalls(): number {
    return this.#completeCalls;
  }

  /** The identity that a signed-in FakeUser gets. */
  static identityOf(user: FakeUser): UserIdentity {
    return {
      issuer: FAKE_ISSUER,
      subject: user.subject,
      displayName: user.displayName ?? user.subject,
    };
  }

  async beginSignIn(input: BeginSignInInput): Promise<SignInStart> {
    this.#beginCalls += 1;
    if (this.#beginFailure !== undefined) {
      return { outcome: "failed", reason: this.#beginFailure };
    }
    const state = randomBytes(16).toString("base64url");
    const nonce = randomBytes(16).toString("base64url");
    const url = new URL(FAKE_AUTHORIZATION_ENDPOINT);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge_method", "S256");
    return {
      outcome: "redirect",
      authorizationUrl: url.href,
      pending: {
        state,
        nonce,
        codeVerifier: new SecretText(randomBytes(32).toString("base64url")),
        redirectUri: input.redirectUri,
        returnTo: input.returnTo,
        createdAt: input.now,
      },
    };
  }

  async completeSignIn(input: CompleteSignInInput): Promise<SignInCompletion> {
    this.#completeCalls += 1;
    const query = input.callbackUrl.searchParams;
    const error = query.get("error");
    if (error !== null) {
      return { outcome: "failed", reason: query.get("error_description") ?? error };
    }
    if (query.get("state") !== input.pending.state || query.get("code") === null) {
      return { outcome: "failed", reason: "The fake Identity_Provider rejected the callback." };
    }
    const outcome = this.#outcome;
    if (outcome.kind === "failure") {
      return outcome.identity === undefined
        ? { outcome: "failed", reason: outcome.reason }
        : { outcome: "failed", reason: outcome.reason, identity: outcome.identity };
    }
    return {
      outcome: "ok",
      identity: FakeIdentityProvider.identityOf(outcome.user),
      groups: [...outcome.user.groups],
      idToken: new SecretText(`fake-id-token-${outcome.user.subject}`),
    };
  }

  async endSessionUrl(input: EndSessionInput): Promise<string | undefined> {
    if (!this.#endSession) return undefined;
    const url = new URL(FAKE_END_SESSION_ENDPOINT);
    url.searchParams.set("post_logout_redirect_uri", input.postLogoutRedirectUri);
    return url.href;
  }
}

/**
 * The query of the callback that the fake issuer would redirect to for an authorization URL that
 * `beginSignIn` returned: the fake code and the URL's `state`.
 */
export function callbackQuery(authorizationUrl: string): string {
  const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
  return new URLSearchParams({ code: FAKE_AUTHORIZATION_CODE, state }).toString();
}
