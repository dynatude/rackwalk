// The AccountPanel Overlay_Panel (access-and-audit tasks.md, task 11.7; design.md, "Client:
// SessionInfo, activity, ended Sessions, Cloud_Sign_In, settings"; Req 1.8, 3.1, 3.10, 3.11).
//
// The panel shows the User's displayed name and Role, a sign-out control that posts
// `/auth/sign-out` and leaves for the returned `redirectTo` (Req 1.8), and one row per
// Cloud_Connection as `accountRows` of `account-panel-model.ts` gives it: the connected
// Cloud_Identity's name with a disconnect control, "Sign in at the provider again" for an expired
// one, the connect control for none, "This Cloud_Connection offers no cloud sign-in." where the
// descriptor is `null`, the reason of the last failed Cloud_Sign_In, and a link that opens the
// start route in a new tab where the browser blocked the popup (Req 3.1, 3.10, 3.11). While a
// Cloud_Sign_In waits at the provider, the row shows its progress (keyless-connections Req 2.2,
// 2.4): the user code with "Waiting for approval at AWS IAM Identity Center…" and the request to
// approve only where AWS shows the same code, or the choice of account and role, one button each.
//
// State and actions come from the injected `AccountController` (`account-controller.ts`), so the
// bootstrap (task 11.8) wires it and the DOM tests (task 11.11) drive it with fakes.
//
// Focus: the panel is an Overlay_Panel of hall-view design choice 10. Its controls are native
// buttons and links in the Overlay_Panels' tab order, so the Focus_Switch_Key reaches them and
// moves focus back to the Hall_View. Each row keeps one control element in one place while its
// action changes (connect, disconnect, sign in again), so keyboard focus stays on the row's control
// when a `cloud-identities` message changes the row. Status changes are spoken through the
// controller's `announce`, which the shell connects to the Screen_Reader_Live_Region; the panel's
// own texts carry no live-region role, so nothing is spoken twice.
import type { JSX } from "preact";
import type { AccountController } from "./account-controller.js";
import {
  ACCOUNT_PANEL_TEXTS,
  type AccountRow,
  accountRows,
  roleText,
  signedInText,
} from "./account-panel-model.js";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  SUBHEADING_STYLE,
  textStyle,
} from "./styles.js";

export interface AccountPanelProps {
  account: AccountController;
}

const HEADING_ID = "rw-account-heading";
const IDENTITIES_HEADING_ID = "rw-account-identities-heading";

/** The element id of the name of the row at `index`, which the row's control references. */
function rowNameId(index: number): string {
  return `rw-account-connection-${index}`;
}

const LINK_STYLE = { ...textStyle("panel-text"), textDecoration: "underline" };

/** The choices of a `choose` stage, each a button that posts the choice. */
function ChoiceList({
  account,
  connectionId,
  choice,
  headingId,
}: {
  account: AccountController;
  connectionId: AccountRow["connectionId"];
  choice: NonNullable<AccountRow["choice"]>;
  headingId: string;
}): JSX.Element {
  return (
    <div>
      <p id={headingId} style={{ ...textStyle("panel-text"), margin: "2px 0" }}>
        {ACCOUNT_PANEL_TEXTS.chooseHeading}
      </p>
      <ul style={LIST_STYLE} aria-labelledby={headingId}>
        {choice.choices.map((option) => (
          <li key={option.id}>
            <button
              type="button"
              style={BUTTON_STYLE}
              aria-disabled={choice.submitting}
              onClick={() => {
                void account.choose(connectionId, option.id);
              }}
            >
              {option.label}
            </button>
          </li>
        ))}
      </ul>
      {choice.submitting ? <p style={MUTED_STYLE}>{ACCOUNT_PANEL_TEXTS.choosing}</p> : null}
      {choice.error === undefined ? null : <p style={ERROR_STYLE}>{choice.error}</p>}
    </div>
  );
}

/** The AccountPanel; see the file header. */
export function AccountPanel({ account }: AccountPanelProps): JSX.Element {
  const rows = accountRows(account.identities.value, account.attempts.value);
  const signOutState = account.signOutState.value;

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        {ACCOUNT_PANEL_TEXTS.heading}
      </h2>
      <p style={{ ...textStyle("panel-text"), margin: "4px 0" }}>
        {signedInText(account.user.displayName)}
      </p>
      <p style={MUTED_STYLE}>{roleText(account.role)}</p>
      <button
        type="button"
        style={BUTTON_STYLE}
        aria-disabled={signOutState === "signing-out"}
        onClick={() => {
          void account.signOut();
        }}
      >
        {signOutState === "signing-out"
          ? ACCOUNT_PANEL_TEXTS.signingOut
          : ACCOUNT_PANEL_TEXTS.signOut}
      </button>
      {signOutState === "failed" ? (
        <p style={ERROR_STYLE}>{ACCOUNT_PANEL_TEXTS.signOutFailed}</p>
      ) : null}

      <h3 id={IDENTITIES_HEADING_ID} style={SUBHEADING_STYLE}>
        {ACCOUNT_PANEL_TEXTS.identitiesHeading}
      </h3>
      {rows.length === 0 ? (
        <p style={MUTED_STYLE}>{ACCOUNT_PANEL_TEXTS.noConnections}</p>
      ) : (
        <ul style={LIST_STYLE} aria-labelledby={IDENTITIES_HEADING_ID}>
          {rows.map((row, index) => {
            const nameId = rowNameId(index);
            const action = row.action;
            return (
              <li key={row.connectionId} style={{ margin: "4px 0" }}>
                <p id={nameId} style={{ ...textStyle("panel-text"), margin: 0, fontWeight: 600 }}>
                  {row.connectionName}
                </p>
                <p style={{ ...textStyle("panel-text"), margin: "2px 0" }}>{row.statusText}</p>
                {row.noReaderText === undefined ? null : (
                  <p style={MUTED_STYLE}>{row.noReaderText}</p>
                )}
                {action === null ? null : (
                  <button
                    type="button"
                    style={BUTTON_STYLE}
                    aria-describedby={nameId}
                    aria-disabled={row.progressText === ACCOUNT_PANEL_TEXTS.disconnecting}
                    onClick={() => {
                      if (action.kind === "disconnect") void account.disconnect(row.connectionId);
                      else account.startSignIn(row.connectionId);
                    }}
                  >
                    {action.label}
                  </button>
                )}
                {row.progressText === undefined ? null : (
                  <p style={MUTED_STYLE}>{row.progressText}</p>
                )}
                {row.approval === undefined ? null : (
                  <>
                    <p style={MUTED_STYLE}>{row.approval.waiting}</p>
                    <p style={{ ...textStyle("panel-text"), margin: "2px 0" }}>
                      {`${ACCOUNT_PANEL_TEXTS.userCodeLabel} `}
                      <strong style={{ fontFamily: "monospace", letterSpacing: "0.1em" }}>
                        {row.approval.userCode}
                      </strong>
                    </p>
                    <p style={MUTED_STYLE}>{row.approval.instruction}</p>
                  </>
                )}
                {row.choice === undefined ? null : (
                  <ChoiceList
                    account={account}
                    connectionId={row.connectionId}
                    choice={row.choice}
                    headingId={`${nameId}-choose`}
                  />
                )}
                {row.failureText === undefined ? null : (
                  <p style={ERROR_STYLE}>{row.failureText}</p>
                )}
                {row.blockedStartUrl === undefined ? null : (
                  <p style={MUTED_STYLE}>
                    {`${ACCOUNT_PANEL_TEXTS.blocked} `}
                    <a
                      href={row.blockedStartUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={LINK_STYLE}
                      aria-describedby={nameId}
                    >
                      {ACCOUNT_PANEL_TEXTS.openInNewTab}
                    </a>
                  </p>
                )}
                {row.disconnectError === undefined ? null : (
                  <p style={ERROR_STYLE}>{row.disconnectError}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
