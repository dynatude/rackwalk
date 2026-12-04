// The Rackwalk_Entra_App credentials of the Azure Always_On reads (keyless-connections design.md,
// design choices 4 and 12; criteria 2.18, 2.21, 3.9).
//
// The Backend_Configuration names one multi-tenant Microsoft Entra app, the Rackwalk_Entra_App,
// whose credential, a certificate (a PEM holding the certificate and its private key) or a client
// secret, `resolveEntraApp` reads at startup. An Always_On Cloud_Connection reads its subscription
// with the app's client credentials in the Cloud_Connection's tenant: `EntraAppCredentials` builds,
// per tenant and authority host, one `ClientCertificateCredential` or `ClientSecretCredential` of
// `@azure/identity` and keeps it, so the SDK's token cache serves every Cloud_Connection of that
// tenant.
//
// The app's service principal exists in a tenant only after an administrator of the tenant gives
// admin consent, so a token request before consent fails. `entraAdminConsentUrl` gives the link at
// which the consent is given, which the Azure client names in the problem it records.
import {
  ClientCertificateCredential,
  type ClientCertificateCredentialOptions,
  ClientSecretCredential,
  type TokenCredential,
} from "@azure/identity";
import type { ResolvedEntraApp } from "../../config/load-config.js";

/**
 * The `@azure/identity` options of each credential, apart from the authority host, which comes
 * from the Cloud_Connection's endpoint. Production passes none; a test passes an HTTP client
 * that reaches a fake authorization server.
 */
export type EntraAppCredentialOptions = Omit<ClientCertificateCredentialOptions, "authorityHost">;

/** The admin consent link of the Rackwalk_Entra_App for one tenant (design choice 13). */
export function entraAdminConsentUrl(
  authorityHost: string,
  tenantId: string,
  clientId: string,
): string {
  const host = authorityHost.replace(/\/+$/, "");
  return `${host}/${encodeURIComponent(tenantId)}/adminconsent?client_id=${encodeURIComponent(clientId)}`;
}

/** The client credentials of the Rackwalk_Entra_App, one credential per tenant. */
export class EntraAppCredentials {
  readonly #app: ResolvedEntraApp;
  readonly #options: EntraAppCredentialOptions;
  readonly #byTenant = new Map<string, TokenCredential>();

  constructor(app: ResolvedEntraApp, options: EntraAppCredentialOptions = {}) {
    this.#app = app;
    this.#options = options;
  }

  /** The application (client) ID of the Rackwalk_Entra_App. */
  get clientId(): string {
    return this.#app.clientId;
  }

  /**
   * The client credential of the Rackwalk_Entra_App in `tenantId` at `authorityHost`, built at
   * the first call and kept for the tenant. Tenant IDs compare without letter case.
   */
  forTenant(tenantId: string, authorityHost: string): TokenCredential {
    const host = authorityHost.replace(/\/+$/, "");
    const key = `${host.toLowerCase()} ${tenantId.toLowerCase()}`;
    let credential = this.#byTenant.get(key);
    if (credential === undefined) {
      credential = this.#build(tenantId, host);
      this.#byTenant.set(key, credential);
    }
    return credential;
  }

  /** The admin consent link of the Rackwalk_Entra_App for `tenantId`. */
  adminConsentUrl(tenantId: string, authorityHost: string): string {
    return entraAdminConsentUrl(authorityHost, tenantId, this.#app.clientId);
  }

  #build(tenantId: string, authorityHost: string): TokenCredential {
    const options = { ...this.#options, authorityHost };
    const given = this.#app.credential;
    return given.kind === "certificate"
      ? new ClientCertificateCredential(
          tenantId,
          this.#app.clientId,
          { certificate: given.pem.reveal() },
          options,
        )
      : new ClientSecretCredential(tenantId, this.#app.clientId, given.secret.reveal(), options);
  }
}
