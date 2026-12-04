# Requirements Document

## Introduction

This spec covers access and audit: how people sign in to Rackwalk, the two Roles that decide the actions that only Rackwalk controls, the Cloud_Identity under which each User's Operations run at the cloud provider, and the Audit_Log of sign-ins and of changes to Rackwalk itself. It covers:

- sign-in through the Identity_Provider, Sessions, the Session_Idle_Timeout and the User activity reports that keep a Session open, the Session_Max_Lifetime, sign-out, the end of a Session in the Rackwalk_Client and in the State_Sync, and TLS for all pages and API endpoints;
- the Roles Member and Administrator, their assignment from Identity_Provider groups, the Permission_Matrix, and the authorization of the Rackwalk_Backend requests that the Permission_Matrix covers;
- the Cloud_Sign_In through which a User connects a Cloud_Identity for a Cloud_Connection, and the keeping, renewal, separation, and removal of the credentials of each Cloud_Identity;
- the Audit_Log: the Audit_Entries for sign-in events, Session ends, Cloud_Identity events, and authorization errors, the fields of every Audit_Entry, and the audit output to which the Rackwalk_Backend writes them;
- reading and checking the settings of this spec in the Backend_Configuration, including the Identity_Provider client secret, which the Rackwalk_Backend reads through a Secret_Reference;
- the Rackwalk_Client screens that show sign-in messages and the state of the User's Cloud_Identities.

This spec builds on hall-model (#[[file:.kiro/specs/hall-model/requirements.md]]) and hall-view (#[[file:.kiro/specs/hall-view/requirements.md]]). hall-model provides the Data_Halls and the hall data that the Rackwalk_Backend sends to Rackwalk_Clients (hall-model Requirement 8). The sign-in screens and the controls for Cloud_Identities live in the Rackwalk_Client. The product overview, the spec map, the assumptions, and the shared glossary are in #[[file:.kiro/steering/rackwalk-product.md]].

The user decided how access is divided between Rackwalk and the cloud provider:

- **Rackwalk decides** who may sign in and who may change Rackwalk's own configuration. Every signed-in User may view every Data_Hall (Requirement 2).
- **The provider decides every Operation.** Each User connects a Cloud_Identity, which is the User's own identity at the provider of a Cloud_Connection (Requirement 3). The Operation_Service submits each Operation with the credentials of the requesting User's Cloud_Identity (vm-operations Requirement 6), so the provider's own permissions permit or refuse the Operation, and the provider's own record names the User.
- **Rackwalk therefore has** no Role for running Operations, no limit of Users to Regions or Data_Halls, and no audit record of Operations.

Rackwalk holds two kinds of cloud credentials and keeps them apart:

- **The credentials of a Cloud_Connection**, which an Administrator enters, are used for read requests only (administration Requirement 2, criterion 7). They load the Inventory that every User sees, so credentials that permit only reading are enough.
- **The credentials of a Cloud_Identity** belong to one User and one Cloud_Connection, last no longer than that User's Session, and are used only for that User's Operations and permission checks (Requirement 3, criteria 5 and 13).

In this spec, User activity means keyboard or pointer input in the Rackwalk_Client, including walking in the Hall_View. The Rackwalk_Client reports User activity to the Auth_Service (Requirement 1, criterion 12), and the Session_Idle_Timeout counts from the most recent report (Requirement 1, criterion 7).

When the Auth_Service rejects a request or a State_Sync reconnection attempt because the Session has ended, the State_Sync stops reconnecting and the Rackwalk_Client redirects the User to the Identity_Provider sign-in (Requirement 1, criteria 10 and 11). This behavior takes precedence over the Disconnected_Banner and the reconnection of hall-view Requirement 6, criteria 5 to 7. When the Auth_Service ends a Session, the State_Sync also stops sending State_Sync updates to the Rackwalk_Clients of that Session and closes their connections (Requirement 1, criterion 13), so that each such Rackwalk_Client meets this rejection at its next reconnection attempt.

The Audit_Log records what the provider cannot see: who signed in to Rackwalk, which Cloud_Identity each User connected, and who changed Rackwalk's configuration. The Audit_Entry of a connected Cloud_Identity gives the name of the Cloud_Identity as the provider reports it, which links a Rackwalk User to the entries of the provider's own record. This spec owns the Audit_Log itself: the fields of every Audit_Entry and the audit output (Requirement 4, criteria 4 to 9). The spec that triggers an audited event owns the criterion that records the event:

- **access-and-audit** (this spec) records the sign-in events, the Session ends, the Cloud_Identity events, and the authorization errors (Requirement 4, criteria 1 to 3).
- **administration** records the creation, change, and deletion of Cloud_Connections and the application of Layout_Definitions and Topology_Definitions (administration Requirement 4).
- **vm-operations** records nothing in the Audit_Log. The provider records each Operation under the User's Cloud_Identity.

The Rackwalk_Backend writes Audit_Entries to an audit output and offers no way to search, export, or remove them. Keeping, searching, and removing the records belong to the system that collects the audit output.

Parts of this spec take effect only when later specs arrive:

- **Permission_Matrix rows.** The Cloud_Connection, Layout_Definition, and Topology_Definition rows apply when administration adds those actions.
- **Cloud_Identities.** vm-operations uses the credentials of Cloud_Identities when it adds Operations (vm-operations Requirement 6). Until administration adds the Production_Adapters, the only Cloud_Sign_In is the simulated one of the Simulated_Adapter (vm-operations Requirement 1, criterion 2). administration Requirement 2 states the Cloud_Sign_In of each supported provider.
- **Audit_Entries of administration.** Until administration adds its Audit_Entries, the Audit_Log holds only the Audit_Entries that this spec records.

Other specs own the related parts that this spec leaves out:

- **hall-model**: the Inventory, the Layout, the Health_State model, and the backend side of live updates, including the delivery of State_Sync updates to every connected Rackwalk_Client.
- **hall-view**: the Hall_Selector, navigation and search, Critical notifications, and all other display of Data_Halls. This spec only ends reconnection when the Session ends.
- **vm-operations**: all Operations, including the submission of each Operation with the requesting User's Cloud_Identity, the permission check that decides which Operations the Rackwalk_Client offers, and the controls that start the Cloud_Sign_In on the panels.
- **administration**: Cloud_Connection management, the Production_Adapters with the Cloud_Sign_In and the permission check of each supported provider, Layout_Definition files, Topology_Definition files, and the Audit_Entries for Cloud_Connection changes, applied Layout_Definitions, and applied Topology_Definitions.
- **fallback-view**: the 2D Fallback_View.

### Additions to Confirm

The Additions to Confirm of this spec, items 1 to 38, are in `.kiro/specs/access-and-audit/decisions.md`, under the item numbers that this spec and the other specs cite. Each item records behavior that was added or chosen while these requirements were written, names the criteria that state it, and gives the reason. The items titled "(user decision)" record decisions of the user. The user marked all items as reviewed on 2026-11-25, and each item can still be revised. Item 33 records the user decision that replaced most of the earlier items, which are marked as superseded. The criteria below are complete without the items.

## Glossary

Shared terms are defined in #[[file:.kiro/steering/rackwalk-product.md]]. The terms below are new in this spec and also appear in the shared glossary.

- **Audit_Outcome**: The outcome recorded in each Audit_Entry: Accepted or Rejected for the decision on a request, and Succeeded, Failed, or Timed_Out for the result of an action or event.
- **Cloud_Identity**: The identity of one User at the provider of one Cloud_Connection, which the User connects through the Cloud_Sign_In. The Rackwalk_Backend holds the credentials of a Cloud_Identity no longer than the User's Session and submits the User's Operations with them, so that the provider authorizes and records each Operation under that identity.
- **Cloud_Sign_In**: The sign-in at a provider through which a User connects a Cloud_Identity for a Cloud_Connection. The User signs in at the provider and enters no provider password, key, or token into Rackwalk. Each Cloud_Adapter states the Cloud_Sign_In of its provider, and the Simulated_Adapter offers a simulated one.
- **Member**: A Role permitted to view every Data_Hall, with health and details, to connect Cloud_Identities, and to request Operations, which the provider permits or refuses.
- **Session_Max_Lifetime**: The longest time that a Session lasts, whatever the User activity. When a Session has lasted this long, the Auth_Service ends the Session, so that the next sign-in reads the User's Identity_Provider groups again. Configurable from 1 to 168 hours. Default 12 hours.

## Requirements

### Requirement 1: User Authentication

**User Story:** As an Administrator, I want only signed-in users to reach Rackwalk, so that cloud resources are protected from unauthorized access.

#### Acceptance Criteria

1. WHEN an unauthenticated person requests a Rackwalk page, THE Auth_Service SHALL redirect the request to the Identity_Provider sign-in.
2. WHEN an unauthenticated request reaches a Rackwalk_Backend API endpoint, THE Auth_Service SHALL reject the request with an authentication error.
3. WHEN the Identity_Provider confirms a sign-in, THE Auth_Service SHALL start a Session and assign the User the Role to which the Backend_Configuration maps the User's Identity_Provider groups.
4. IF a User's Identity_Provider groups map to both Roles, THEN THE Auth_Service SHALL assign the User the Administrator Role.
5. IF a signed-in person's Identity_Provider groups map to no Role, THEN THE Auth_Service SHALL deny access and show a message directing the person to contact an Administrator.
6. IF sign-in fails at the Identity_Provider, THEN THE Auth_Service SHALL deny access and show the failure reason returned by the Identity_Provider.
7. IF the Auth_Service receives no User activity report (criterion 12) for a Session within the Session_Idle_Timeout after the Session starts or after the previous User activity report, THEN THE Auth_Service SHALL end the Session and require a new sign-in.
8. WHEN a User signs out, THE Auth_Service SHALL end the Session and invalidate the Session's credentials.
9. THE Rackwalk_Backend SHALL serve all pages and API endpoints over TLS 1.2 or later.
10. IF the Auth_Service rejects a Rackwalk_Backend request or a State_Sync reconnection attempt from a Rackwalk_Client because the Session of the Rackwalk_Client's User has ended, THEN THE State_Sync SHALL stop reconnection attempts in that Rackwalk_Client, taking precedence over hall-view Requirement 6, criteria 5 to 7.
11. IF the Auth_Service rejects a Rackwalk_Backend request or a State_Sync reconnection attempt from a Rackwalk_Client because the Session of the Rackwalk_Client's User has ended, THEN THE Rackwalk_Client SHALL redirect the User to the Identity_Provider sign-in.
12. WHEN the User gives keyboard or pointer input in the Rackwalk_Client, including walking in the Hall_View, THE Rackwalk_Client SHALL report User activity to the Auth_Service within 1 minute, sending at most one User activity report per minute.
13. WHEN the Auth_Service ends a Session (criteria 7, 8, and 14), THE State_Sync SHALL stop sending State_Sync updates to every Rackwalk_Client of that Session and close the connection of each such Rackwalk_Client to the Rackwalk_Backend within 5 seconds.
14. IF a Session has lasted for the Session_Max_Lifetime, THEN THE Auth_Service SHALL end the Session and require a new sign-in.
15. WHEN a Session starts or the Rackwalk_Client is reloaded during a Session, THE Rackwalk_Backend SHALL provide the Rackwalk_Client with the Rackwalk_Settings that the Rackwalk_Backend stores for the User.
16. WHEN a User changes the Rackwalk_Settings, THE Rackwalk_Backend SHALL store the changed Rackwalk_Settings for that User, so that criterion 15 provides them in each later Session of that User.

### Requirement 2: Roles and Rackwalk-Only Actions

**User Story:** As an Administrator, I want every signed-in user to see every data hall and only administrators to change Rackwalk's own configuration, so that access to Rackwalk stays simple and the cloud provider decides what each user may do to cloud resources.

The Permission_Matrix defines the actions each Role may perform:

| Action | Member | Administrator |
|---|---|---|
| View every Data_Hall, with health and details | Yes | Yes |
| Connect a Cloud_Identity and request Operations, which the provider permits or refuses | Yes | Yes |
| Manage Cloud_Connections | No | Yes |
| Upload, apply, and export Layout_Definitions | No | Yes |
| Upload, apply, and export Topology_Definitions | No | Yes |
| See the errors and records that Rackwalk keeps for Administrators | No | Yes |

The Permission_Matrix holds no row for single Operations and no row for single Data_Halls. Whether a User may run an Operation on a target is the provider's decision about the User's Cloud_Identity (Requirement 3, and vm-operations Requirement 6).

#### Acceptance Criteria

1. THE Auth_Service SHALL authorize each Rackwalk_Backend request according to the Permission_Matrix entry for the requesting User's Role.
2. IF a User requests an action that the Permission_Matrix denies for the User's Role, THEN THE Auth_Service SHALL reject the request with an authorization error.
3. THE Auth_Service SHALL permit an action, for every combination of Role and action, exactly when the Permission_Matrix permits the action for the Role (model-based property).
4. THE Auth_Service SHALL permit every User to view every Data_Hall and to request an Operation on every target, whatever the User's Role.
5. WHEN a Session starts or the Rackwalk_Client is reloaded during a Session, THE Auth_Service SHALL provide the Rackwalk_Client with the User's Role and the actions that the Permission_Matrix permits for that Role.
6. THE Rackwalk_Backend SHALL include the error recorded with a Cloud_Connection's Unavailable mark (hall-model Requirement 8, criterion 7) in the hall data only for Users whose Role is Administrator, and send other Users the Unavailable mark without the error.

### Requirement 3: Cloud Identity

**User Story:** As an Operator, I want to sign in at my cloud provider from Rackwalk once per session, so that the Operations I request run under my own cloud identity and the provider, not Rackwalk, decides and records what I may do.

The Cloud_Sign_In of each supported provider is in administration Requirement 2, and the simulated one of the Simulated_Adapter is in vm-operations Requirement 1, criterion 2. vm-operations Requirement 6 uses the credentials that this requirement holds.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL offer each User, for each Cloud_Connection whose Cloud_Adapter offers a Cloud_Sign_In, a control that starts the Cloud_Sign_In and, while the User's Session holds a Cloud_Identity for that Cloud_Connection, a control that disconnects that Cloud_Identity.
2. WHEN a User completes the Cloud_Sign_In of a Cloud_Connection, THE Auth_Service SHALL hold the credentials of the Cloud_Identity for that User's Session and that Cloud_Connection, together with the name of the Cloud_Identity as the provider reports it.
3. THE Auth_Service SHALL obtain the credentials of a Cloud_Identity only through the Cloud_Sign_In of the Cloud_Connection's Cloud_Adapter, in which the User signs in at the provider and enters no provider password, key, or token into Rackwalk.
4. THE Rackwalk_Backend SHALL exclude the credentials of every Cloud_Identity from every response sent to a Rackwalk_Client.
5. THE Rackwalk_Backend SHALL use the credentials of a Cloud_Identity only for the Operations and the permission checks that the User who connected the Cloud_Identity requests for the Cloud_Connection of the Cloud_Identity (vm-operations Requirement 6), and, while the Cloud_Identity is the Reading_Cloud_Identity of a Quick_Connect Cloud_Connection, for that Cloud_Connection's reads, no longer than the owner's Session (keyless-connections criterion 2.11).
6. WHEN a Session ends or a User disconnects a Cloud_Identity, THE Auth_Service SHALL delete the credentials of each Cloud_Identity concerned and, where the provider offers revocation, revoke them at the provider.
7. WHERE the provider renews the credentials of a Cloud_Identity without the User, THE Auth_Service SHALL renew those credentials before they expire for as long as the Session lasts.
8. IF the credentials of a Cloud_Identity expire and the provider does not renew them without the User, THEN THE Auth_Service SHALL mark the Cloud_Identity as expired and delete its credentials.
9. WHEN a Session starts, the Rackwalk_Client is reloaded during a Session, or a Cloud_Identity of the User is connected, disconnected, or marked as expired, THE Auth_Service SHALL provide the Rackwalk_Client, for each Cloud_Connection, with whether the User's Session holds a Cloud_Identity, the name of that Cloud_Identity, and whether it is expired.
10. THE Rackwalk_Client SHALL show the User, for each Cloud_Connection, whether a Cloud_Identity is connected, the name of that Cloud_Identity, and, for an expired Cloud_Identity, that the User must sign in at the provider again.
11. IF a Cloud_Sign_In fails or the User cancels it, THEN THE Rackwalk_Client SHALL show the reason that the provider gives, while the Session and the User's other Cloud_Identities stay unchanged.
12. THE Rackwalk_Backend SHALL treat each secret among the Cloud_Sign_In settings of a Cloud_Connection as a credential of that Cloud_Connection (hall-model Requirement 1, criteria 17, 18, and 23, and administration Requirement 1, criteria 9 and 10).
13. FOR ALL Users, Sessions, and Cloud_Connections, the credentials that the Auth_Service gives the Operation_Service for a User and a Cloud_Connection SHALL be those of the Cloud_Identity that this User connected for this Cloud_Connection in the current Session, or none where the Session holds no such Cloud_Identity (isolation property).
14. THE Auth_Service SHALL keep the credentials of each Cloud_Identity encrypted wherever it stores them outside the memory of the Rackwalk_Backend.

### Requirement 4: Audit Log

**User Story:** As an Administrator, I want a record of who signed in, which cloud identity each user connected, and who changed Rackwalk's configuration, so that I can link the provider's record of an Operation to a person and investigate changes to Rackwalk.

#### Acceptance Criteria

1. WHEN a person signs in, fails to sign in (Requirement 1, criteria 5 and 6), or signs out, or the Auth_Service ends a Session because of the Session_Idle_Timeout or the Session_Max_Lifetime (Requirement 1, criteria 7 and 14), THE Audit_Log SHALL record an Audit_Entry with the event type and with the Audit_Outcome Failed for a failed sign-in, Timed_Out for a Session that the Auth_Service ended, and Succeeded otherwise.
2. WHEN a User completes or fails a Cloud_Sign_In, disconnects a Cloud_Identity, or a Cloud_Identity is marked as expired, or the Inventory_Service starts or stops reading a Quick_Connect Cloud_Connection under a Reading_Cloud_Identity, or an Azure ownership check passes or fails (keyless-connections criteria 2.19 and 2.23), THE Audit_Log SHALL record an Audit_Entry with the event type, the Cloud_Connection as the target, and, where the provider reported it, the name of the Cloud_Identity.
3. WHEN the Auth_Service rejects a Rackwalk_Backend request with an authorization error, THE Audit_Log SHALL record exactly one Audit_Entry for the request, with the requested action, the target, the Audit_Outcome Rejected, and the authorization error as the reason.
4. THE Audit_Log SHALL record in every Audit_Entry a unique entry identifier, the event type, the User identity, the User's Role, the UTC timestamp, the client IP address of the request that caused the Audit_Entry, the action, the target when the action has one, the Audit_Outcome, and the reason when there is one.
5. WHEN a person fails to sign in, THE Audit_Log SHALL record as the User identity the identity that the Identity_Provider returns, or unknown when the Identity_Provider returns no identity, and, as the reason, the Identity_Provider error or, for a denial under Requirement 1, criterion 5, that the person's Identity_Provider groups map to no Role.
6. THE Rackwalk_Backend SHALL write each Audit_Entry as one record to the audit output that the Backend_Configuration names, adding each record after the records already written.
7. THE Rackwalk_Backend SHALL offer no request and no function that changes or removes a written Audit_Entry.
8. WHEN a Rackwalk_Backend component writes an Audit_Entry, THE Audit_Log SHALL report the write to that component as successful only after the audit output has accepted the record, and as failed otherwise.
9. THE Audit_Log SHALL leave every credential and every secret out of every Audit_Entry.

### Requirement 5: Access and Audit Configuration

**User Story:** As an Administrator, I want the sign-in, Role, Session, and audit settings read from the Backend_Configuration and checked at startup, with the Identity_Provider client secret held in an environment variable or secret store, so that a wrong value stops Rackwalk at startup instead of weakening access control.

#### Acceptance Criteria

1. WHEN the Rackwalk_Backend starts, THE Rackwalk_Backend SHALL read the Identity_Provider settings, the mapping from Identity_Provider groups to the Roles Member and Administrator, the Session_Idle_Timeout, the Session_Max_Lifetime, and the audit output from the Backend_Configuration.
2. IF the Backend_Configuration sets the Session_Idle_Timeout or the Session_Max_Lifetime outside the allowed range that the shared glossary gives for the setting, THEN THE Rackwalk_Backend SHALL abort startup and report the setting's name and allowed range, as hall-model Requirement 1, criterion 22 requires for every setting of the core specs whose allowed range the shared glossary gives.
3. WHEN the Rackwalk_Backend starts, THE Rackwalk_Backend SHALL read the Identity_Provider client secret from the environment variable or secret store entry that the client secret's Secret_Reference in the Backend_Configuration names.
4. IF the Backend_Configuration gives the Identity_Provider client secret as a plain-text value instead of a Secret_Reference, THEN THE Rackwalk_Backend SHALL abort startup and report the client secret's setting name, excluding the client secret value.
5. IF the Rackwalk_Backend cannot read the Identity_Provider client secret from the environment variable or secret store entry that the client secret's Secret_Reference names, THEN THE Rackwalk_Backend SHALL abort startup and report the Secret_Reference, excluding every credential value.
6. IF the Backend_Configuration names no audit output, or the Rackwalk_Backend cannot write to the audit output when it starts, THEN THE Rackwalk_Backend SHALL abort startup and report the audit output setting.
