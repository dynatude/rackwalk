# Implementation Plan: network-topology

## Overview

This plan adds the Network_Extension, the first Extension of Rackwalk, to the existing workspace. hall-model, hall-view, access-and-audit, vm-operations, administration, and generic-resources are built in `@rackwalk/contract`, `@rackwalk/backend`, `@rackwalk/client`, and `@rackwalk/extension-generic`, so no task recreates the Extension_Registry, the Health_Aggregator, the Simulated_Adapter, the fault pool, the Production_Adapters, the Operation_Service, the Topology_Parser, the appearance registry, or the bench harness. The tasks create the new package `@rackwalk/extension-network` (`packages/extension-network`), make the changes to shared code that the design lists under "Changes to shared code", and wire the module into the backend and the client. Each task that changes an existing module also updates the existing tests that the change affects, so that they pass.

The order follows the design. The contract additions come first, then the new package with its declaration, Health_Rule conditions, address forms, and simulation generator. The generic changes to shared backend code follow: the declaration validator and the fault pool's spread along Links. After a checkpoint come the network reads and the interface-operation steps of the AWS and Azure clients and the Provider_Supports in the extension package, tested against mock SDKs and fake clients, so no test reaches a real cloud. The module then joins `EXTENSION_MODULES`, and the backend property and integration tests run against it. The client appearances and the bench profile come last.

The tasks settle these points that the design leaves open. Each choice follows the design's stated intent:

- **Interface-operation methods live on the operation clients.** Design choices 10 and 11 add the interface-operation methods to the AWS and Azure clients, and "The Provider_Supports" runs them "under the operation client the Production_Adapter builds from the User's Cloud_Identity". `AwsClient` and `AzureClient` send read requests only (administration Req 2.7), so tasks 5.1 and 5.3 add the network reads to them, and tasks 5.2 and 5.4 add the interface-operation steps to the clients that `awsOperationClient` and `azureOperationClient` build. The extension imports no SDK, so the contract gains the SDK-free interfaces `AwsInterfaceOperationClient` and `AzureInterfaceOperationClient` beside the read-client interfaces of design choice 7.
- **Address forms are a declared text form.** Requirement 10, criterion 11 has the declaration state the MAC and IP address forms, and design choice 3 has the Topology_Parser check them. `FieldDecl` has no such mark today, so task 1.3 adds the generic optional `textForm` (`"mac-address" | "ip-address"`) that the Topology_Parser, the published topology schema, and the declaration validator check.
- **Provider records carry a name and a Region.** Every Component has a name and every entity a Region (hall-model Requirement 9, criteria 12 and 20), so `ProviderNetworkInterface` gains `name`, and `ProviderNetwork` gains `region` and an optional `zone`, beside the fields of the design's Data Models.
- **Provider identifiers match the resource lists.** The fallback-kind classifier drops a listed resource whose provider identifier the Cloud_Adapter reports as anything else. The AWS client therefore gives the ARNs of network interfaces, subnets, and VPCs, which Resource Explorer lists, and the Azure client gives the ARM resource ids, compared case-insensitively. With both Extensions enabled, no interface or network then appears twice (network-topology decisions item 2; hall-model Requirement 9, criterion 29).

Left out of these tasks (design, "Scope and non-goals"): the Fallback_View entries for Switch_Equipment, Network_Ports, Virtual_Interfaces, Network_Cables, and Networks come from fallback-view's generic entries, and Requirement 12, criterion 4 waits until fallback-view is built. No task writes code for them. The tasks add the `network` bench profile and its checks. Running the benchmarks is a manual step on Reference_Hardware.

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build` (`tsc -b`), `npm run typecheck`, `npm test` (`vitest run`), and `npm run lint` (`biome check`). `npm run build` runs before `npm run typecheck` and `npm test`, because both use the build output of `@rackwalk/contract` and `@rackwalk/extension-network`. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

## Tasks

- [x] 1. Add the shared types to the contract
  - [x] 1.1 Add the network provider records and the network client interfaces
    - `packages/contract/src/provider-resource.ts` additions with the shapes of the design's Data Models (design choice 7): `ProviderNetworkInterface` (`id`, `name`, `vmProviderId`, `mac`, `ipAddresses`, `connectionState` `"Connected" | "Disconnected"`, `disconnectMethod` `"block" | "detach"`, `subnetId`, `vpcId`), `ProviderNetwork` (`id`, `name`, `region`, optional `zone`, `kind` `"subnet" | "virtual network"`, optional `vlanId`), and `AwsNetworkReadClient` and `AzureNetworkReadClient`, each with `listNetworkInterfaces()` and `listNetworks()`
    - The SDK-free operation-client interfaces `AwsInterfaceOperationClient` and `AzureInterfaceOperationClient`: the steps that the second table of Requirement 8 needs. For AWS: describe a network interface (its VPC, security groups, attachment with instance and device index, and record), find and create the VPC's isolation group, write and remove the record tags, replace the security groups, detach, attach at a device index, and dry-run each request. For Azure: describe a network interface (its network security group and record), find and create the isolation group of a subscription and region, write and remove the record tags, set the network security group, and list the permitted actions at a scope. A step that the provider refuses rejects with the provider's error
    - `NETWORK_STATE`, the shared state values of design choice 3 (`linkState`, `administrativeState`, `connectionState`, `faultStatus`, `networkKind`, `disconnectMethod`), as `as const` objects with their value types
    - Doc comments name the Requirement 5 table and the second table of Requirement 8; the module imports no SDK. Export everything from `packages/contract/src/index.ts`
    - _Requirements: 4.12, 5.2, 5.6, 5.7, 5.18, 5.19, 8.11, 8.13, 8.14, 8.16, 8.17_
  - [x] 1.2 Let a critical fault spread along Links and a non-disruptive Operation declare an impact statement
    - `packages/contract/src/extension.ts`: `SimulationFaultDecl` gains `criticalSpreadsAlong?: KindName[]`, documented as the Link_Kinds along which a Component kind's critical values also apply to the connected Components, with recovery restoring every touched Component (design choice 8)
    - `NonDisruptiveOperationParts` gains the optional `impactStatement?: string`, documented as kept and validated though no Confirmation_Dialog shows it (design choice 9)
    - _Requirements: 8.3, 11.16_
  - [x] 1.3 Add the address text forms to field declarations and the Topology_Parser
    - New `packages/contract/src/text-forms.ts`: `TextForm` (`"mac-address" | "ip-address"`) and `matchesTextForm(form, value)`. `mac-address` is six two-digit lowercase hexadecimal numbers separated by colons. `ip-address` is an IPv4 address in dotted-decimal notation without leading zeros or an IPv6 address in the text form of RFC 5952 (lowercase, leading zeros dropped, the longest run of two or more zero groups shortened to `::`, the first such run on a tie, and dotted IPv4 only in the mapped and compatible forms)
    - `packages/contract/src/extension.ts`: `FieldDecl` gains `textForm?: TextForm`, documented as allowed on `string` and `string-list` fields only
    - `packages/contract/src/topology-definition-file.ts`: `fieldValueSchema` checks a listed field with a `textForm` against the form, for each value of a list, with a rule text that names the form; the published topology schema gains the matching `pattern`
    - Export the module from `packages/contract/src/index.ts`
    - _Requirements: 9.1, 9.2, 10.11_
  - [x] 1.4 Write unit tests for the contract additions
    - New `packages/contract/src/text-forms.test.ts`: valid and malformed MAC addresses (uppercase, dashes, missing octets); IPv4 with and without leading zeros; IPv6 in RFC 5952 form and in forms that RFC 5952 rejects (uppercase, unshortened zero run, `::` for a single zero group, leading zeros)
    - `packages/contract/src/topology-definition-file.test.ts` additions: an entry whose `textForm` field holds a malformed address is rejected with the field named; a list field rejects one malformed value; a field without `textForm` is unchanged
    - `packages/contract/src/extension.test.ts` additions: a declaration with `criticalSpreadsAlong` and a non-disruptive Operation with an `impactStatement` type-check and serialize as JSON
    - _Requirements: 8.3, 9.1, 9.2, 10.11, 11.16_

- [x] 2. Create the `@rackwalk/extension-network` package with its declaration and simulation
  - [x] 2.1 Set up the package and its build wiring
    - New `packages/extension-network/package.json`: `"name": "@rackwalk/extension-network"`, `"version": "0.0.0"`, `"private": true`, `"type": "module"`, `main`, `types`, `exports`, and `files` as in `@rackwalk/extension-generic`, the scripts `build: "tsc -b"`, `typecheck: "tsc --noEmit -p tsconfig.typecheck.json"`, and `test: "vitest run"`, `dependencies: { "@rackwalk/contract": "*" }`, and the devDependencies `typescript` `^7.0.2`, `vitest` `^4.1.12`, and `fast-check` `^4.11.0`; no `pure-rand` ("Package setup")
    - New `packages/extension-network/tsconfig.json` (extends `../../tsconfig.base.json`, `rootDir: "src"`, `outDir: "dist"`, `tsBuildInfoFile: "dist/tsconfig.tsbuildinfo"`, `include: ["src"]`, `exclude: ["src/**/*.test.ts"]`, a reference to `../contract`) and `tsconfig.typecheck.json` (`composite: false`, `noEmit: true`, `include: ["src", "test"]`)
    - New `packages/extension-network/src/index.ts`, the package's export list, which tasks 2.5 and 6.3 fill, so that `npm run build` succeeds from the start
    - Root `tsconfig.json`: a reference to `./packages/extension-network` after `extension-generic`; `packages/backend/tsconfig.json`: a reference to `../extension-network`
    - `packages/backend/package.json` `dependencies`: `"@rackwalk/extension-network": "*"`; no new SDK, because the EC2 and ARM clients are already dependencies. Run `npm install` once, so that `package-lock.json` records the package
    - No change to `vitest.config.ts` or `biome.json`
    - _Requirements: 13.2_
  - [x] 2.2 Implement the address forms of the readers and the generator
    - New `packages/extension-network/src/addresses.ts`: `canonicalMac(text)` and `canonicalIp(text)`, which turn a provider's MAC address (any case, colons or dashes) and IPv4 or IPv6 address into the forms of `matchesTextForm` from `@rackwalk/contract`, or give `undefined` for text that is no such address
    - The readers of task 6 and the generator of task 2.4 produce every MAC address, IP address, and management address through these functions
    - _Requirements: 10.11_
  - [x] 2.3 Write the Extension_Declaration and the Health_Rule conditions
    - New `packages/extension-network/src/declaration.ts`: `NETWORK_EXTENSION_NAME = "Network"`, `NETWORK_FEATURES`, `NETWORK_KINDS`, `NETWORK_OPERATIONS`, `NETWORK_FIELDS`, `NETWORK_SETTINGS`, `NETWORK_SIGNALS`, `NETWORK_COUNTS`, and the `ExtensionDeclaration` as data, as "The Extension_Declaration" lists it: `enabledByDefault: true`, `viewLayer: "Network"`, no `fallbackKind`; the entity kinds Switch and Network with their fields, Health_Signals, and `healthInputs`; Switch_Equipment (height 1, `rackKinds: [Network_Rack]`, `appearanceId: "network-switch"`, no `rowPlacement`); Network_Rack (`declaredSlotCount: 40`, `position: "last"`, `overviewAppearanceId: "network-rack"`); the Component_Kinds Network_Port (with `noDataOptOut: true`) and Virtual_Interface; the Link_Kind Network_Cable (`route: "overhead-trays"`, `healthInputs: { connectedComponents: true }`); the Association_Kind Network_Membership with its member kinds; the setting `portErrorThreshold` (0 to 100, default 0.1); the three Capability_Set features with their kinds and Operations; and the Topology_Definition entries for Switch, Network_Port (without `linkState` and `administrativeState`), Network_Cable, and Network_Membership
    - Field keys and state values follow design choices 2 and 3, using `NETWORK_STATE` from the contract. The `mac`, `ipAddresses`, and `managementAddress` fields carry their `textForm`. The fields marked for display and as search fields are those of Requirement 10, criteria 8 to 10
    - The two Operations of "The Operations": Connect_Interface (not disruptive, pending value Pending, the impact statement with `{groupEntities}`) and Disconnect_Interface (disruptive, `requiresTypedName: false`, pending value Pending, the impact statement with `{target.ipAddresses}`, `{target.disconnectMethod}`, and `{groupEntities}` that states what block and detach do), each with the validity table on `connectionState` while `powerState` is Running, and `conflictsWith` Power_On, Power_Off, Reboot, Suspend, and Resume
    - The default `healthRules` in the order of "The Health_Rule conditions", each naming its condition and result, with `settings: [portErrorThreshold]` on `port-errors` and `port-up`
    - The `simulation` counts of "The simulation definition" with their defaults and ranges, and the faults: Network_Port `critical: { linkState: "Down" }` with `criticalSpreadsAlong: [Network_Cable]` and a `degraded` reduced `speed`; Virtual_Interface `critical: { faultStatus: "fault" }`
    - New `packages/extension-network/src/health.ts`: the condition functions of "The Health_Rule conditions" for Network_Port (8), Virtual_Interface (3), Network_Cable (4), Switch (6), and Network (7), as a `Record<string, HealthCondition>`, reading `own`, `related`, and `settings` with shared helper predicates (down-while-administratively-up, reporting port, up-or-connected member)
    - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 3.1, 3.2, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11, 6.12, 6.13, 6.14, 6.15, 6.16, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 10.1, 10.8, 10.9, 10.10, 10.11, 11.1, 11.16, 11.17, 11.18_
  - [x] 2.4 Implement the simulation generator
    - New `packages/extension-network/src/simulation.ts`: the `SimulationGenerator` whose `generate({ compute, counts, random })` returns the Switches and Networks (`entities`), the Network_Ports and Virtual_Interfaces with their `groupEntities` (`components`), and the Network_Cables (`links`) by the rules of design choice 13 and "The simulation definition"
    - Per Region and Availability_Zone: the leaf Switches with the zone and the Networks (`networkKind` VLAN, distinct `vlanId` 1 to 4,094 within the zone); per Data_Hall: the spine Switches with no single Availability_Zone. Switches report `faultStatus` `no-fault`, and Networks report no `faultStatus`
    - Per Host: the Network_Ports on distinct leaf Switches of the Host's zone while there are enough, each cabled to one leaf-switch port; one cable from each leaf Switch to each spine Switch; each Switch exactly the ports its cables need. Every port reports `linkState` Up, `administrativeState` Up, `errorRate` 0, and `speed` equal to its cable's `speedMbps`
    - Per VM: the Virtual_Interfaces with `connectionState` Connected and `faultStatus` `no-fault`, the VM's IP addresses each on exactly one interface, MAC addresses unique in the Cloud_Connection, and the disconnect methods by the `percentBlock` and `percentDetach` shares, the rest `disconnect`. Management addresses are unique in the Cloud_Connection
    - Memberships: each Virtual_Interface and each Host Network_Port in one zone Network with per-Network counts differing by at most one; each leaf-switch port cabled to a Host in that Host port's Network; every other switch port in none; a Network with no member left out (decisions item 31). With hide-Hosts, only Virtual_Interfaces, Networks, and their memberships
    - Every identifier, address, and choice that is not fixed by the rules is drawn from `random`; addresses go through `addresses.ts`
    - `operationChanges`: Connect_Interface sets the target's `connectionState` to Connected, Disconnect_Interface to Disconnected, and neither changes anything else
    - _Requirements: 4.12, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 11.11, 11.12, 11.13, 11.14, 11.15, 11.19, 11.20, 11.21, 11.24_
  - [x] 2.5 Assemble the Extension module
    - `packages/extension-network/src/index.ts`: export `networkExtension: ExtensionModule` with the declaration of task 2.3, the conditions of `health.ts`, the generator of task 2.4, and `providerSupports: {}`, which task 6.3 fills; export the constants of `declaration.ts` and the functions of `addresses.ts`
    - _Requirements: 1.1, 11.1, 13.2_
  - [x] 2.6 Write unit tests for the declaration, the conditions, the address forms, and the generator
    - `packages/extension-network/src/declaration.test.ts`: the name, `enabledByDefault`, the View_Layer, no fallback kind; the three features and their kinds and Operations, with Network_Port in two features; the entity kinds, Switch_Equipment, and Network_Rack with 40 slots and position `last`; the fields, the Health_Signal value sets, the `textForm` marks, and the display and search marks; the Component_Kinds' Panel_Face, `countsTowardEquipment`, and the Network_Port opt-out; the Link_Kind route and health inputs; the member kinds; the disconnect-method values; the setting's range and default; the two Operations' validity tables, disruptive flags, typed-name flags, pending values, conflicts, and impact templates; the topology entries and the omitted state fields; the appearance identifiers; the counts and faults
    - `packages/extension-network/src/health.test.ts`: each condition on representative signals, including an admin-down port, a down-while-administratively-up port, a port with errors at and above the threshold, a derived port from Critical, Unknown, and Healthy cabled ports, a cable with one down port and with a speed mismatch, and a Switch and a Network with and without a fault status
    - `packages/extension-network/src/addresses.test.ts`: provider MAC and IP forms turned into the canonical forms, and malformed text giving `undefined`
    - `packages/extension-network/src/simulation.test.ts`: the example of Requirement 11, criterion 21 (one Region of 4 zones with 2,000 Hosts, 20,000 VMs, and the maximum counts gives 416 Switches, 44,800 Network_Ports, 80,000 Virtual_Interfaces, 22,400 Network_Cables, and 4,000 Networks), and the same seed giving the same output
    - New `packages/extension-network/test/support/stub-random.ts`: a deterministic `RandomSource` stub that the generator tests share
    - New `packages/extension-network/test/imports.test.ts`: the package's `dependencies` hold only `@rackwalk/contract`, and no file in `src/` that is not a test imports any other package (Requirement 13, criterion 2)
    - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 3.1, 3.2, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11, 6.13, 6.14, 6.15, 6.16, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 10.1, 10.8, 10.9, 10.10, 10.11, 11.1, 11.21, 13.2_
  - [x] 2.7 Write property test for the simulation generator
    - `packages/extension-network/src/simulation.generate.property.test.ts`, over generated counts (0 ports per Host, 0 interfaces per VM, 0 spine Switches, fewer leaf Switches than ports per Host, more Networks than members, and 0 and 100 percent included) and `compute` inputs with several Regions and zones, with the stub of `test/support/stub-random.ts`
    - **Property 5: The simulation generates the configured leaf-and-spine network**
    - **Validates: Requirements 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.11, 11.12, 11.13, 11.14, 11.24**
  - [x] 2.8 Write property test for the simulated operation changes
    - `packages/extension-network/src/simulation.operation-changes.property.test.ts`, over generated Virtual_Interface targets and generated data around them
    - **Property 6: A simulated Connect or Disconnect changes only the Connection_State**
    - **Validates: Requirements 11.19, 11.20**
  - [x] 2.9 Write property test for the hidden-Hosts generation
    - `packages/extension-network/src/simulation.hidden-hosts.property.test.ts`, over generated counts with hide-Hosts enabled and `compute` inputs without Hosts
    - **Property 7: Hidden Hosts leave only interfaces and networks**
    - **Validates: Requirements 11.15**

- [x] 3. Change the shared backend code that the Network_Extension relies on
  - [x] 3.1 Extend the declaration validator
    - `packages/backend/src/extensions/validate-declarations.ts`: parse and check the placeholders of a non-disruptive Operation's `impactStatement` as for a disruptive one (design choice 9); reject `criticalSpreadsAlong` that names no Link_Kind of the declaration connecting the fault's Component_Kind, that is given on a kind other than a Component_Kind, or that is given without `critical` values (design choice 8); reject a `textForm` on a field whose `valueType` is not `string` or `string-list`; each fault names the Extension, the kind, and the part
    - _Requirements: 8.3, 10.11, 11.16_
  - [x] 3.2 Spread a Component's critical fault along the declared Links in the Simulated_Adapter's fault pool
    - `packages/backend/src/adapters/simulated/schedule.ts`: when the pool applies the `critical` values of a fault whose declaration gives `criticalSpreadsAlong`, it also applies them to each Component that a Link of a named Link_Kind connects to the faulted Component, records the prior Health_Signals of every touched Component, and restores them all at recovery; `degraded` values never spread (design choice 8)
    - A Component that a spread touches while its own fault runs keeps the earliest prior signals, so that the last recovery restores the signals from before the first fault
    - Record the amendment in the code comment of the fault pool and in hall-model `design.md`, design choice 12, as the design asks
    - _Requirements: 11.16, 11.17_
  - [x] 3.3 Write unit tests for the validator changes
    - `packages/backend/src/extensions/validate-declarations.operations.test.ts` additions: a non-disruptive Operation with a valid impact statement is accepted and one with an undeclared placeholder is rejected
    - `packages/backend/src/extensions/validate-declarations.test.ts` additions: `criticalSpreadsAlong` with an undeclared Link_Kind, a Link_Kind that does not connect the kind, an entity kind, or no `critical` values is rejected; `textForm` on a `number` field is rejected and on `string` and `string-list` fields accepted
    - _Requirements: 8.3, 10.11, 11.16_
  - [x] 3.4 Write unit tests for the fault spread
    - `packages/backend/src/adapters/simulated/schedule.test.ts` additions, with a declaration of the test's own built from the fixture Extension with `criticalSpreadsAlong` on the Fixture_Port fault, so that the fixture's other tests see no change: a critical port fault sets the cabled port's values too and recovery restores both; a degraded fault changes one port only; an uncabled port's critical fault touches no other Component; two overlapping faults on cabled ports restore the signals from before the first
    - Confirm that `fault-recovery.property.test.ts` (hall-model Property 4) still passes
    - _Requirements: 11.16, 11.17_

- [x] 4. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 5. Add the network reads and the interface-operation steps to the provider clients
  - [x] 5.1 Add the network reads to `AwsClient`
    - `packages/backend/src/adapters/aws/client.ts`: `AwsEc2ReadCommand` admits `DescribeNetworkInterfacesCommand`, `DescribeSubnetsCommand`, `DescribeVpcsCommand`, and `DescribeSecurityGroupsCommand`; all are read requests
    - `listNetworkInterfaces()` reads per Region, through `#pages`, each network interface attached to an instance and each detached one that carries the Rackwalk record (Requirement 8, criterion 17), and the isolation groups by their Rackwalk tag. Each record gives the interface's ARN as `id`, its `Name` tag or interface id as `name`, the instance ARN (`awsInstanceArn`, the recorded instance for a detached one) as `vmProviderId`, the MAC and private and public IP addresses, `disconnectMethod` `block` for device index 0 and `detach` otherwise, `connectionState` Disconnected where the isolation group is the only security group or the interface is detached and carries the record, and the subnet and VPC ARNs
    - `listNetworks()` reads `DescribeSubnets` and `DescribeVpcs` per Region and gives each subnet (with its zone) and VPC by ARN, with its `Name` tag or id as the name
    - A refused read is classified by the existing EC2 rules; problem texts name the service and the error code only
    - `class AwsClient implements ProviderClient, AwsResourceReadClient, AwsNetworkReadClient`
    - `packages/backend/test/support/mock-aws-client.ts`: the fake EC2 client serves network interfaces, subnets, VPCs, and security groups per Region, pages on `NextToken`, and can refuse chosen requests. By default it serves none, so existing tests see no change
    - _Requirements: 5.2, 5.6, 5.7, 5.18, 5.19, 8.13, 8.17_
  - [x] 5.2 Add the interface-operation steps to the AWS operation client
    - `packages/backend/src/adapters/aws/compute-provider.ts`: `AwsEc2OperationCommand` admits the commands of the second table of Requirement 8: `DescribeNetworkInterfaces`, `DescribeSecurityGroups`, `ModifyNetworkInterfaceAttribute`, `CreateTags`, `DeleteTags`, `CreateSecurityGroup`, `RevokeSecurityGroupEgress`, `DetachNetworkInterface`, and `AttachNetworkInterface`
    - New `packages/backend/src/adapters/aws/interface-operations.ts`: the `AwsInterfaceOperationClient` steps over an `AwsOperationClient`, in the Region of the interface's ARN: describe the interface; find the VPC's isolation group by its tag, or create it (`CreateSecurityGroup` with the tag, then `RevokeSecurityGroupEgress` of the default allow-all egress rule); write the record (the security groups, or the instance and device index) as tags, split over numbered tags where a value exceeds the provider's tag-value limit; remove the record; replace the security groups; detach; attach at the recorded device index; and dry-run each request with `DryRun`, mapping `DryRunOperation` to Permitted and `UnauthorizedOperation` to Refused (design choice 10)
    - `packages/backend/src/adapters/aws/operation-client.ts`: `awsOperationClient` returns an object that is both the `AwsOperationClient` and the `AwsInterfaceOperationClient`, signed with the User's Cloud_Identity only
    - _Requirements: 8.9, 8.10, 8.11, 8.12, 8.14, 8.16, 8.17, 8.18_
  - [x] 5.3 Add the network reads to `AzureClient`
    - `packages/backend/src/adapters/azure/client.ts`: `AzureApis` gains the network calls of `Network Interfaces - List All`, `Virtual Networks - List All` (with their subnets), and `Network Security Groups - List All`, built in `createAzureSdkApis` with the compute client's credential and endpoint options; all are read requests
    - `listNetworkInterfaces()` gives each network interface attached to a virtual machine: its ARM id and name, the virtual machine's id as `vmProviderId`, the MAC and private and public IP addresses, `disconnectMethod` `block`, `connectionState` Disconnected where the isolation group (found by its Rackwalk tag) is its network security group, and the subnet and virtual-network ids. `listNetworks()` gives each subnet and virtual network with its location as the Region
    - Refused reads are classified by `classifyAzureError`
    - `class AzureClient implements ProviderClient, AzureResourceReadClient, AzureNetworkReadClient`
    - `packages/backend/test/support/mock-azure-client.ts`: fake network lists, empty by default, with ids that a test can give in another casing, and refusals on request
    - _Requirements: 5.2, 5.6, 5.7, 5.18, 5.19, 8.13_
  - [x] 5.4 Add the interface-operation steps to the Azure operation client
    - `packages/backend/src/adapters/azure/operation-client.ts`: `AzureFetch` admits `PUT` and `PATCH` with a JSON body, sent to the ARM endpoint only
    - New `packages/backend/src/adapters/azure/interface-operations.ts`: the `AzureInterfaceOperationClient` steps: describe the network interface; find the isolation group of the subscription and region by its Rackwalk tag, or create it in the interface's resource group with rules that deny all inbound and all outbound traffic; write and remove the record tags (the network security group id, or that it has none), split over numbered tags where a value exceeds the tag-value limit; set the network security group, waiting on the asynchronous operation as `runVmAction` does; and list the permitted actions at a scope through `Permissions - List For Resource` (design choice 11)
    - `azureOperationClient` returns an object that is both the `AzureOperationClient` and the `AzureInterfaceOperationClient`, with the User's Cloud_Identity token only
    - _Requirements: 8.9, 8.10, 8.11, 8.12, 8.14, 8.16_
  - [x] 5.5 Write unit tests for the AWS network reads
    - New `packages/backend/src/adapters/aws/client.network.test.ts` with the mock SDK: attached interfaces in several Regions with paging; a detached interface with the record reported for the recorded instance and one without the record left out; device index 0 gives `block` and others `detach`; the isolation group as the only security group gives Disconnected and beside other groups gives Connected; subnets and VPCs by ARN with zone and name; a refused `DescribeNetworkInterfaces` classified as a refused read, with no `AWS_MOCK_SECRET` in any problem text
    - _Requirements: 5.2, 5.6, 5.7, 5.18, 5.19, 8.13, 8.17_
  - [x] 5.6 Write unit tests for the AWS interface-operation steps
    - New `packages/backend/src/adapters/aws/interface-operations.test.ts` with a fake operation sender: each step sends its command in the interface's Region; the isolation group is created with the tag and its egress rule revoked; a long security-group list splits over numbered tags and reads back; each dry-run maps `DryRunOperation` and `UnauthorizedOperation`; a refused step rejects with the provider's error; `awsOperationClient` with credentials of another kind throws `OperationCredentialsError`
    - _Requirements: 8.11, 8.12, 8.14, 8.16_
  - [x] 5.7 Write unit tests for the Azure network reads
    - New `packages/backend/src/adapters/azure/client.network.test.ts` with fake APIs: interfaces on virtual machines with private and public addresses; the isolation group as network security group gives Disconnected; subnets and virtual networks with their location; a refused list classified as a refused read
    - _Requirements: 5.2, 5.6, 5.7, 5.18, 5.19, 8.13_
  - [x] 5.8 Write unit tests for the Azure interface-operation steps
    - New `packages/backend/src/adapters/azure/interface-operations.test.ts` with a fake `fetch`: the isolation group is found by tag in the subscription and region or created with deny-all rules; the record tags are written before the network security group changes; the asynchronous update is polled to completion; a request to another origin is refused; an ARM error carries the status and code only
    - _Requirements: 8.11, 8.12, 8.14, 8.16_

- [x] 6. Implement the Provider_Supports in the extension package
  - [x] 6.1 Implement the AWS Provider_Support
    - New `packages/extension-network/src/provider/aws.ts`: one `ProviderKindReader` (`kinds: [Virtual_Interface, Network, Network_Membership]`) that calls `listNetworkInterfaces()` and `listNetworks()` and maps them by "The Provider_Supports": each interface a `RawComponent` Virtual_Interface of its VM with the fields `mac`, `ipAddresses`, `connectionState`, and `disconnectMethod` through `addresses.ts`, the Health_Signal `connectionState` and no `faultStatus`, and `groupEntities` its subnet and VPC Networks; each subnet a Network of `networkKind` `subnet` in its zone, and each VPC a Network of `networkKind` `virtual network` with no single zone; no Network_Port, Switch, or Network_Cable
    - The operation entries for Connect_Interface and Disconnect_Interface over `AwsInterfaceOperationClient`, by the AWS columns of the second table of Requirement 8: Disconnect writes the record before it changes the interface, creates the isolation group where the VPC holds none, and replaces the security groups (primary) or detaches (secondary); Connect restores the recorded security groups or attaches at the recorded device index, then removes the record; a block-method Connect with no record rejects with the stated error and changes nothing; a refused attach keeps the record and rejects with the provider's error; `checkPermission` is Permitted only where every dry-run is Permitted, Refused where any is Refused
    - _Requirements: 5.2, 5.6, 5.7, 5.15, 5.17, 5.18, 5.19, 8.9, 8.10, 8.11, 8.12, 8.13, 8.14, 8.15, 8.16, 8.17, 8.18_
  - [x] 6.2 Implement the Azure Provider_Support
    - New `packages/extension-network/src/provider/azure.ts`: one reader of the same kinds that maps by the Azure column of the Requirement 5 table, finding each interface's VM in `compute` by lower-cased id and using the VM's reported provider identifier; subnets and virtual networks become Networks of `subnet` and `virtual network` with no single zone
    - The operation entries by the Azure column of the second table of Requirement 8: Disconnect records the network security group (or none), creates the isolation group where the subscription and region hold none, and puts it in place; Connect puts the recorded group (or none) back and removes the record; a Connect with no record rejects and changes nothing; `checkPermission` tests every action that the Operation needs (the association change, the tag, and the isolation group's use or creation) against the permitted actions at the interface's scope
    - _Requirements: 5.2, 5.6, 5.7, 5.15, 5.17, 5.18, 5.19, 8.9, 8.10, 8.11, 8.12, 8.13, 8.14, 8.15, 8.16_
  - [x] 6.3 Add the Provider_Supports to the module
    - `packages/extension-network/src/index.ts`: `providerSupports: { aws, azure }`; each covers `network-interfaces` through its reader's kinds and `interface-operations` through its two operation entries, and neither covers `network-cabling`
    - _Requirements: 5.1, 5.8, 5.15, 5.16, 5.17, 8.12_
  - [x] 6.4 Write property test for the provider mapping
    - `packages/extension-network/test/provider-mapping.property.test.ts`, with the arbitraries of the new `packages/extension-network/test/support/provider-network.ts`: `ProviderNetworkInterface` and `ProviderNetwork` records (attached and detached, several interfaces per VM, public IPs present or absent, upper- and lowercase MACs, block and detach methods, Azure VM ids in another casing) through fake clients for both readers
    - **Property 4: The provider mapping follows the Requirement 5 table**
    - **Validates: Requirements 5.2, 5.6, 5.7, 5.18, 5.19, 8.13**
  - [x] 6.5 Write unit tests for the interface-operation entries
    - New `packages/extension-network/src/provider/aws.test.ts` and `azure.test.ts` with recording fake clients: the record is written before the interface changes; the isolation group is created on first use and reused after; Connect restores and removes the record; a block-method Connect with no record changes nothing; a refused AWS attach keeps the record; `checkPermission` gives Permitted, Refused, and the mixed case as stated
    - _Requirements: 8.11, 8.14, 8.15, 8.16, 8.18_

- [x] 7. Add the Network_Extension to the backend and test it there
  - [x] 7.1 Register the module in `EXTENSION_MODULES`
    - `packages/backend/src/extensions/modules.ts`: `EXTENSION_MODULES = [computeExtension, genericExtension, networkExtension]`, with `networkExtension` from `@rackwalk/extension-network`, and the file comment updated
    - Update the tests that assert an exact AWS, Azure, or Simulated_Adapter Capability_Set under `EXTENSION_MODULES` to include the network features, and the tests that assert exact entity, Component, Link, Equipment, Rack, Row, or Data_Hall counts under the default modules with a simulated Cloud_Connection (`src/example.smoke.test.ts` among them) for the default network counts; re-pin any seed-pinned fault test whose scenario moves because the fault pool now holds network items; run the whole suite once to find them
    - _Requirements: 1.2, 5.1, 5.8, 5.15, 5.16, 13.2_
  - [x] 7.2 Write unit tests for the registered module
    - New `packages/backend/test/network-extension.registry.test.ts`: the registry loads the default modules without a fault; the Network_Extension is enabled without a setting and disabled by `enabled: false`; the Network_Slots_Per_Rack is 40 by default and follows `rackKindSlots.Network_Rack`; the Port_Error_Threshold is 0.1 by default, follows the Backend_Configuration, and aborts startup out of range; an out-of-range simulation count aborts startup naming the Extension, the count, and the range; the AWS and Azure Capability_Sets include `network-interfaces` and `interface-operations` and not `network-cabling`, and the Simulated_Adapter's includes all three; with the Network_Extension disabled none does
    - _Requirements: 1.2, 2.4, 5.1, 5.8, 5.15, 5.16, 6.8, 11.1_
  - [x] 7.3 Write property test for port, interface, and cable health
    - `packages/backend/test/network-extension.health.property.test.ts`: the Health_Aggregator with a registry of the Compute and Network modules, over generated Network_Ports, Virtual_Interfaces, and Network_Cables with any signal combination allowed by the property, and their cabled ports
    - **Property 1: Network_Port, Virtual_Interface, and Network_Cable health is total and single-ruled**
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.9, 6.10, 6.11, 6.13, 6.14, 6.15, 6.16, 6.17**
  - [x] 7.4 Write property test for Switch and Network health
    - `packages/backend/test/network-extension.switch-network-health.property.test.ts`: the Health_Aggregator over generated Switches and Networks with any own fault status and any ports, cabled ports, and members
    - **Property 2: Switch and Network health is total and single-ruled**
    - **Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 7.16**
  - [x] 7.5 Write property test for the Port_Error_Threshold
    - `packages/backend/test/network-extension.port-threshold.property.test.ts`: the Health_Aggregator over Up ports with a generated `errorRate` and a generated Port_Error_Threshold in range, including values equal to the threshold
    - **Property 3: The Port_Error_Threshold decides the Degraded boundary**
    - **Validates: Requirements 6.5, 6.6, 6.8**
  - [x] 7.6 Write property test for the structure of the generated network
    - `packages/backend/test/network-extension.structure.property.test.ts`: `generateWorld` with the Compute and Network modules and the Inventory_Service's structure validation, over Simulated_Adapter settings in the style of `test/support/arb/sim-settings.ts` with generated network counts, and over seeds
    - **Property 8: The Inventory_Service skips no generated network item**
    - **Validates: Requirements 11.22**
  - [x] 7.7 Write property test for the health of a faultless simulated network
    - `packages/backend/test/network-extension.simulated-health.property.test.ts`: `generateWorld`, normalization, and the Health_Aggregator over generated settings with Fault_Rate, Read_Failure_Percentage, and Rate_Limit_Rate 0 and no Authentication_Failure_Period, over seeds, after generated sequences of simulated Connect_Interface and Disconnect_Interface
    - **Property 9: A faultless simulated network is Healthy**
    - **Validates: Requirements 11.23**
  - [x] 7.8 Write property test for Topology_Definitions and provider items
    - `packages/backend/test/network-extension.topology.property.test.ts`: the Inventory_Service over generated Inventories and Topology_Definitions with Switch, Network_Port, Network_Cable, and Network_Membership entries, reusing administration's topology arbitraries in `test/support/arb/` where they fit, comparing the Hosts, VMs, Virtual_Interfaces, and Networks with and without the Topology_Definition
    - **Property 10: Topology_Definitions change no Host, VM, Virtual_Interface, or Network**
    - **Validates: Requirements 9.7**
  - [x] 7.9 Write property test for disabling the Network_Extension
    - `packages/backend/test/network-extension.disable.property.test.ts`: the setup of hall-model's Property 33 (`src/layout/map-layout.conservative.property.test.ts`) for the Network_Extension, reusing the inventory, layout-definition, previous-layout, and operation-request arbitraries of `test/support/arb/`, comparing the run with the Network module disabled against a core-only run with the Compute module alone
    - **Property 11: Disabling the Network_Extension equals a core-only Rackwalk**
    - **Validates: Requirements 13.1, 13.2**
  - [x] 7.10 Write integration tests for the AWS and Azure network reads
    - New `packages/backend/test/network-read.integration.test.ts`: a Production_Adapter read through each registration with the mock SDKs, whose lists hold interfaces on reported VMs in subnets and VPCs or virtual networks; the interfaces become Virtual_Interfaces with the mapped fields and two memberships, the subnets and VPCs become Networks, an AWS detached interface with the record stays on its VM, and a refused network read records one `incomplete-data` problem and completes the retrieval with the VMs
    - With the Generic_Extension enabled, the interfaces, subnets, and VPCs or virtual networks that the resource list also holds appear once, as network items, and not as Generic_Resources; with the Network_Extension disabled they appear as Generic_Resources
    - _Requirements: 5.2, 5.6, 5.7, 5.15, 5.19, 8.13, 8.17_
  - [x] 7.11 Write integration tests for the simulated faults
    - New `packages/backend/test/network-simulated-faults.integration.test.ts`: the Simulated_Adapter with the Network_Extension and a Fault_Rate; a port-down fault turns both ports, their Network_Cable, and both Equipment items Critical and a member Network Degraded or Critical; a cable fault turns only the Network_Cable Degraded; an interface fault turns the Virtual_Interface and its VM_Server Critical; each recovers to the prior state
    - _Requirements: 4.1, 4.4, 11.16, 11.17, 11.18_
  - [x] 7.12 Write integration tests for the interface Operations
    - New `packages/backend/test/network-interface-operations.integration.test.ts`: on the Simulated_Adapter, a Disconnect_Interface then a Connect_Interface through the Operation_Service move the Virtual_Interface's Connection_State to Disconnected and back, with Pending while they run, and change nothing else; a Connect of a Connected interface and either Operation on a stopped VM are not accepted; a simulated failure changes nothing
    - On the AWS and Azure registrations with fake operation clients, the Operations are offered and submitted with the requesting User's Cloud_Identity client, never the Cloud_Connection's
    - _Requirements: 8.1, 8.2, 8.5, 8.6, 8.9, 8.10, 8.11, 11.19, 11.20_
  - [x] 7.13 Write the end-to-end integration test on the Simulated_Adapter
    - New `packages/backend/test/network.end-to-end.integration.test.ts`: the backend with the default modules and a simulated Cloud_Connection; Switch_Equipment lands in Network_Racks that stand last in their Row; leaf Switches land in their zone's Rows and spine Switches in a Row without an Availability_Zone; Network_Ports and Virtual_Interfaces are on the rear of their Equipment with the fields marked for display; a search for a MAC address, an IP address, a management address, and a VLAN identifier finds the port, interface, Switch, and Network; the hall data carries each member's Networks
    - _Requirements: 2.3, 2.4, 3.1, 3.2, 4.1, 4.4, 4.9, 10.8, 10.9, 10.10_
  - [x] 7.14 Write integration tests for the Topology_Definition entries
    - New `packages/backend/test/network-topology-entries.integration.test.ts`: an upload through administration with a Switch, its Network_Ports, a Network_Cable to a Host's port, and a membership in a reported Network is accepted and adds them; an entry that gives `linkState` or `administrativeState`, an entry of kind Network or Virtual_Interface, and a malformed MAC or management address are rejected; a Network_Cable naming a Virtual_Interface is skipped and recorded; an entry for a Switch that the provider reports is superseded
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 10.11_

- [x] 8. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 9. Implement the network appearances in the client
  - [x] 9.1 Extend the appearance model
    - `packages/client/src/render-model/appearances.ts`: `ComponentAppearance` gains `stateCue?: { field; symbols }` and `LinkAppearance` gains `downField?: { field; value }` (design choice 12); `MarkerPattern` gains a member for the Switch_Equipment cue, such as `port-row-band`; the registry rejects a `stateCue` symbol that is not in the cue-glyph table of task 9.2
    - Cover the new `MarkerPattern` member wherever a switch over it must be exhaustive, so that `npm run build` and the existing client tests pass
    - _Requirements: 10.2, 10.4, 10.5, 10.7_
  - [x] 9.2 Draw the Component state cue
    - New `packages/client/src/render-model/state-cues.ts`: the cue-glyph table, whose shapes differ from the Health_State icon shapes of `health-icons.ts` (circle, triangle, cross, diamond)
    - `packages/client/src/render-model/component-instances.ts` resolves the cue symbol from the Component's field value, and the symbol of the value `Unknown` where the field is absent; `rebuild` reads the new value after a change; `packages/client/src/renderer/component-layer.ts` draws the glyph beside the Health_State icon
    - _Requirements: 10.4, 10.5_
  - [x] 9.3 Draw the down-dash of a Link
    - `packages/client/src/render-model/link-instances.ts`: a Link whose appearance gives `downField` is dashed where either connected Component reports the value and solid otherwise, combined with the Health_State pattern of `LINK_HEALTH_PATTERNS` so that each combination of Health_State and dashed or solid line is a distinct drawing, with a dash that differs from the highlight rails; while the Reduced_Detail_Mode draws Links as simple lines, the down-dash is dropped (decisions item 29)
    - _Requirements: 10.6, 10.7_
  - [x] 9.4 Implement and register the Network client part
    - New `packages/client/src/extensions/network/appearances.ts`: `NETWORK_CLIENT_PART` for the Extension "Network", with constants restating the appearance identifiers and field names; `network-switch` with the new marker and a text cue on front and rear; `network-port` with the `linkState` state cue (Up, Down, Unknown); `virtual-interface` with the `connectionState` state cue (Connected, Disconnected, Pending, Unknown); `network-cable` with `downField: { field: "linkState", value: "Down" }`; and the `network-rack` Overview_Map look with an outline and pattern that no other Rack_Kind takes, such as `thick` and `cross-hatch`
    - New `packages/client/src/extensions/network/three-appearances.ts`: `NETWORK_THREE_PART` with the switch face and marker materials, the port and interface marker materials and cue glyphs, and the cable line material
    - `packages/client/src/app/bootstrap.ts`: `buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART, NETWORK_CLIENT_PART])`; `packages/client/src/app/bootstrap-three.ts`: `NETWORK_THREE_PART` after the others; update `bootstrap.test.ts` where it lists the parts
    - `@rackwalk/client` takes no new workspace dependency
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_
  - [x] 9.5 Write unit tests for the state cue
    - `packages/client/src/render-model/component-instances.test.ts` additions: the cue symbol for each value, the Unknown symbol where the field is absent, a rebuild after the value changes, and every cue glyph differing from every Health_State icon shape
    - _Requirements: 10.4, 10.5_
  - [x] 9.6 Write unit tests for the down-dash
    - `packages/client/src/render-model/link-instances.test.ts` additions: dashed when either connected Component reports `linkState` Down and solid otherwise; the eight combinations of four Health_States and dashed or solid give eight distinct drawings; the dash differs from the highlight rails; the Reduced_Detail_Mode drops the down-dash
    - _Requirements: 10.6, 10.7_
  - [x] 9.7 Write unit tests for the Network client part
    - New `packages/client/src/extensions/network/appearances.test.ts`: `NETWORK_CLIENT_PART` registers with the Compute and Generic parts without conflicts; the `network-rack` look differs from Host_Rack, VM_Rack, Generic_Rack, and the plain cell; the `network-switch` marker shape and text differ from the VM_Marker and the Generic marker on front and rear; the state cues and the down-dash resolve from fields
    - New `packages/client/src/extensions/network/three-appearances.test.ts`: every network face style, marker, cue glyph, and line style resolves to a material
    - `packages/client/src/render-model/draw-set.test.ts` additions: with the View_Layer "Network" off, the draw set holds no network Component or Link and still holds Switch_Equipment
    - _Requirements: 1.7, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_

- [x] 10. Add the network profile to the bench harness
  - [x] 10.1 Add the `network` profile to the scale hall and the benchmarks
    - `packages/backend/bench/support/scale-hall.ts`: `ScaleHallProfile` and `SCALE_HALL_PROFILES` gain `network` (design choice 14): modules `[computeExtension, networkExtension]`; one Region of 4 zones with 500 Hosts and 5,000 VMs per zone, Migration_Rate and Fault_Rate 0, and the network counts 100 leaf Switches per zone, 16 spine Switches, 8 Network_Ports per Host, 4 Virtual_Interfaces per VM, and 1,000 Networks per zone; expected 416 Switches, 44,800 Network_Ports, 80,000 Virtual_Interfaces, 22,400 Network_Cables, and 4,000 Networks; a round of 500 Virtual_Interfaces to `connectionState` Disconnected and 500 Network_Ports to `linkState` Down
    - `packages/backend/bench/hall-data.perf.ts` and `packages/backend/bench/client/benchmark-walk.walk.ts` accept `RACKWALK_BENCH_PROFILE=network`, check the profile's counts before they measure, report them, and turn the Network_Layer on in the walk; the bounds stay those of hall-model Requirement 7, criteria 1 to 3 and hall-view Requirement 8, criteria 1 to 3
    - _Requirements: 12.1, 12.2, 12.3_
  - [x] 10.2 Write unit tests for the network profile
    - `packages/backend/test/scale-hall-profile.test.ts` additions: `scaleHallConfig` with the `network` profile enables exactly the Compute_Extension and the Network_Extension with the counts above, `benchProfile` reads `network`, and the `fixture` and `generic` profiles are unchanged
    - _Requirements: 12.1, 12.2, 12.3_

- [x] 11. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

### Amendment of 2026-12-02: Virtual_Switches and Virtual_Links

Tasks 1 to 11 are complete and stay as written. Tasks 12 to 22 add the amendment of 2026-12-02: Requirement 14, the changes it makes to Requirements 1 to 13, design decisions 7 to 10, design choices 15 to 24, the amended Properties 1, 2, and 4 to 10, and the new Properties 12 to 20. Where the amendment changes the behavior that a completed task built or tested, a new task changes the code or the test, and the completed task keeps its text and status. The order is: the contract and declaration changes with the four core corrections (task 12), the pure derivation (task 13), the provider reads (task 14), the simulation (task 15), the Topology_Definition check (task 16), a checkpoint, the client (task 18), the `virtual-switch` bench profile (task 19), a final checkpoint, the measurement (task 21), and the open decision of decisions item 63 (task 22). The build and the tests pass at the end of each top-level task.

- [x] 12. Add the virtual switches kinds to the contract and the declaration, and make the four core corrections
  - [x] 12.1 Add the derived identifiers and the generic contract fields
    - New `packages/contract/src/derived-ids.ts`: `DERIVED_ID_PREFIX = "rackwalk-derived:"`, `derivedProviderId(role, sourceId)` returning `${DERIVED_ID_PREFIX}${role}:${sourceId}` and throwing `RangeError` for a role that does not match `/^[a-z][a-z-]*$/`, and `isDerivedProviderId(id)` (design choice 16); export it from `packages/contract/src/index.ts`
    - `packages/contract/src/extension.ts`: `ProviderKindReader.features?: FeatureId[]` (design choice 17); `SimulatedRelatedChange` (a `SimulatedItemChange` with `providerId`) and `SimulatedOperationChange.applyRelated?(target)` (design choice 18); `AssociationKindPublic.memberRecordKinds?: KindName[]` (design choice 20), each with the doc comment of the design's Data Models
    - `packages/contract/src/memberships.ts`: `membershipPairs` takes the same optional member-kind filter, so that it and the client agree (design choice 20)
    - _Requirements: 1.8, 4.15, 5.15, 11.19, 14.9_
  - [x] 12.2 Declare the virtual switches feature, the represents field, the Virtual_Link, Network_Representation, and the Virtual_Link Health_Rules
    - `packages/extension-network/src/declaration.ts`: `NETWORK_FEATURES.virtualSwitches = "virtual-switches"` with the kinds Switch, Network_Port, Network_Cable, Virtual_Link, and Network_Representation and no Operation; `NETWORK_KINDS.virtualLink` and `NETWORK_KINDS.networkRepresentation`; the Switch field `represents` (`string`, marked for display, no search mark, not in the Switch topology entry); the Link_Kind Virtual_Link (`componentKinds: [Virtual_Interface, Network_Port]`, `route: "overhead-trays"`, no fields, no Health_Signals, `healthInputs: { connectedComponents: true }`, `appearanceId: "virtual-link"`); the Association_Kind Network_Representation (`membershipGroupEntityKind: Network`, `memberKinds: [Switch_Equipment]`); the three Virtual_Link rules after the Network_Cable rules ("The Extension_Declaration", additions of 2026-12-02). The topology entries stay unchanged
    - `packages/extension-network/src/health.ts`: the conditions `virtualLinkCritical`, `virtualLinkHealthy`, and `virtualLinkUnknown` of "The Health_Rule conditions", telling the related Virtual_Interface and Network_Port apart by their kind
    - Update the existing tests that assert the exact feature list of the declaration or the exact Simulated_Adapter Capability_Set under `EXTENSION_MODULES`, which now holds `virtual-switches`; run the whole suite once to find them
    - _Requirements: 1.3, 1.8, 2.9, 4.13, 4.14, 4.15, 6.18, 6.19, 6.20, 6.21, 9.8, 9.9, 10.1, 10.16_
  - [x] 12.3 Let a reader limit the features it covers
    - `packages/backend/src/adapters/provider-support.ts`: `coversFeature` counts the kinds of a reader that lists `features` toward those features only, and the kinds of a reader without `features` toward every feature as before (design choice 17); the Compute and Generic Provider_Supports are unchanged
    - _Requirements: 1.8, 5.15, 5.17, 5.20_
  - [x] 12.4 Let a simulated Operation change the items that mirror its target
    - `packages/backend/src/adapters/simulated/simulated-operations.ts` and the simulated world: `SimulatedOperationWorld.applyTo(providerId, change): boolean`; on a successful run `createSimulatedOperations` applies the target's change and then each `applyRelated` change whose item the world reports, each with its own Change_Event one provider order after the previous one, skipping an item that the world does not report; a failed run applies none (design choice 18)
    - _Requirements: 11.19, 11.20_
  - [x] 12.5 Keep the fault pool off derived items
    - `packages/backend/src/adapters/simulated/schedule.ts`: the fault pool never picks, and never spreads a critical fault to, an item whose provider identifier `isDerivedProviderId` accepts (design choice 19)
    - Record the amendment in the code comment of the fault pool and in hall-model `design.md`, design choice 12, as task 3.2 did for the spread
    - _Requirements: 11.16, 11.17_
  - [x] 12.6 Keep membership Association_Kinds to their member kinds
    - `packages/backend/src/extensions/registry.ts`: the public projection gives each membership Association_Kind its `memberRecordKinds`: each listed Component_Kind and Link_Kind and, for each listed Equipment_Kind, the entity kind that the Equipment_Kind represents
    - `packages/client/src/selection/associations.ts`: `addGroupMembers` adds a member under a membership Association_Kind only where the member's record kind is in that kind's `memberRecordKinds`, or where the list is absent, for a Selected_Item and for a Selected_Group_Entity (design choice 20)
    - Record the correction in hall-view `design.md` beside its "Selection and associations" section
    - _Requirements: 4.15_
  - [x] 12.7 Write unit tests for the derived identifiers, the declaration additions, and the Virtual_Link conditions
    - New `packages/contract/src/derived-ids.test.ts`: the prefix, two (role, source) pairs never giving one identifier, `isDerivedProviderId` on derived, `arn:`, `/subscriptions/`, and `sim:` identifiers, and a role with a colon throwing `RangeError`
    - `packages/extension-network/src/declaration.test.ts` additions: the four features and the kinds of `virtual-switches`; the `represents` field with its display mark, without a search mark, and absent from the Switch topology entry; the Virtual_Link route and health inputs; the Network_Representation member kinds; the `virtual-link` appearance identifier
    - `packages/extension-network/src/health.test.ts` additions: a Virtual_Link with a faulty interface, a Connected, a Disconnected, a Pending, and an Unknown interface, and a port down while administratively up
    - _Requirements: 1.3, 1.8, 2.9, 4.13, 4.14, 4.15, 6.18, 6.19, 6.20, 6.21, 9.8, 9.9, 10.1, 10.16, 14.9_
  - [x] 12.8 Write unit tests for the reader features, the related changes, the fault pool, and the member kinds
    - `packages/backend/src/adapters/provider-support.test.ts` additions: a reader listing `network-interfaces` and `virtual-switches` covers both and not `network-cabling`; a reader without `features` covers as before
    - `packages/backend/src/adapters/simulated/simulated-operations.test.ts` additions: an `applyRelated` change applied after the target's with its own Change_Event; a change for an item the world does not report skipped; none applied on a failure
    - `packages/backend/src/adapters/simulated/schedule.test.ts` additions, with a declaration of the test's own so the fixture's other tests see no change: a derived Component is never faulted, and a critical fault never spreads along a Link to a derived Component
    - Registry test additions: `memberRecordKinds` of Switch for Network_Representation and of Network_Port and Virtual_Interface for Network_Membership
    - `packages/client/src/selection/associations.test.ts` additions: selecting a subnet lists its Virtual_Interfaces under Network_Membership and its Virtual_Switch under Network_Representation; selecting a Virtual_Interface lists no Virtual_Switch under Network_Membership
    - _Requirements: 1.8, 4.15, 5.15, 11.16, 11.17, 11.19, 11.20_
  - [x] 12.9 Write property test for the reader features
    - `packages/backend/src/adapters/provider-support.reader-features.property.test.ts`, over generated declarations and Provider_Supports whose readers list or omit `features`
    - **Property 17: A reader counts toward the features it lists only**
    - **Validates: Requirements 1.8, 5.15, 5.17, 5.20**
  - [x] 12.10 Write property test for the membership member kinds
    - `packages/client/src/selection/associations.member-kinds.property.test.ts`, with its arbitraries in `packages/client/test/support/`: displayed states with group entities whose members are of several kinds and declarations with two membership Association_Kinds over one group entity kind
    - **Property 18: Membership Association_Kinds keep to their member kinds**
    - **Validates: Requirements 4.15**
  - [x] 12.11 Update the Property 1 and Property 2 tests to the amended properties
    - `packages/backend/test/network-extension.health.property.test.ts` (task 7.3): generate Virtual_Links with their connected Virtual_Interface and Network_Port and compare them with a model of Requirement 6, criteria 19 to 21; update the property text in the tag
    - `packages/backend/test/network-extension.switch-network-health.property.test.ts` (task 7.4): give each generated Network at most one Switch_Equipment member through Network_Representation with any `faultStatus`; update the property text in the tag
    - **Property 1: Network_Port, Virtual_Interface, Network_Cable, and Virtual_Link health is total and single-ruled**
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.9, 6.10, 6.11, 6.13, 6.14, 6.15, 6.16, 6.17, 6.19, 6.20, 6.21**
    - **Property 2: Switch and Network health is total and single-ruled**
    - **Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 7.16**

- [x] 13. Implement the virtual-switch derivation
  - [x] 13.1 Implement `deriveVirtualSwitches`
    - New `packages/extension-network/src/virtual-switches.ts`, importing only `@rackwalk/contract` and `declaration.ts`: `deriveVirtualSwitches({ networks, interfaces, virtualNetworkOf })` by the rules of design choice 15, with the identifiers of the role table of design choice 16; `accessPortValues(connectionState)` (Requirement 14, criterion 6); `UPLINK_PORT_VALUES` (criterion 7); and `virtualNetworksOf(networks, idOf?)`
    - One Virtual_Switch per subnet and virtual network and none for other kinds, with the Network's name and Region, `represents`, `faultStatus` `no-fault`, no model or management address, the subnet's zone or none, and `groupEntities: [network]`; one access port and one Virtual_Link for each Virtual_Interface whose first subnet membership has a Virtual_Switch, kept while Disconnected; one uplink port pair and one Network_Cable without speed for each subnet whose virtual network has a Virtual_Switch; repeated identifiers counted once; output in the order of the inputs
    - Export the functions from `packages/extension-network/src/index.ts`
    - _Requirements: 2.9, 5.21, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 14.11_
  - [x] 13.2 Write unit tests for the derivation
    - New `packages/extension-network/src/virtual-switches.test.ts`: `accessPortValues` for Connected, Pending, Disconnected, Unknown, and none; `UPLINK_PORT_VALUES`; a VLAN, port group, and other Network without a Virtual_Switch; a subnet whose virtual network is not reported without an uplink; a Virtual_Interface without a subnet without an access port; a Virtual_Interface in two subnets taking the first; `virtualNetworksOf` with an `idOf` that changes letter case
    - _Requirements: 14.1, 14.2, 14.4, 14.5, 14.6, 14.7, 14.10, 14.11_
  - [x] 13.3 Write property test for the derivation
    - `packages/extension-network/src/virtual-switches.derive.property.test.ts`, with the model of Requirement 14 in the new `packages/extension-network/test/support/virtual-switch-model.ts` and the `VirtualSwitchSource` arbitrary in the new `packages/extension-network/test/support/virtual-switch-source.ts` (Networks of all five kinds with and without zones; interfaces with zero, one, or several memberships and any Connection_State; relations to reported, unreported, and non-virtual-network identifiers)
    - **Property 12: The derivation follows Requirement 14**
    - **Validates: Requirements 2.9, 5.21, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.10, 14.11**
  - [x] 13.4 Write property test for the derived identifiers
    - `packages/extension-network/src/virtual-switches.ids.property.test.ts`, with the arbitrary of `test/support/virtual-switch-source.ts`: two derivations from the same identifiers, the second with shuffled inputs and changed names, Connection_States, and fault statuses
    - **Property 13: Derived identifiers are stable, distinct, and never a provider's**
    - **Validates: Requirements 14.9**
  - [x] 13.5 Write property test for the health of the derived items
    - `packages/backend/test/network-extension.virtual-switch-health.property.test.ts`: derive with the built `@rackwalk/extension-network`, normalize with the Compute and Network modules, and aggregate, over generated sources with any interface Connection_State and fault status, every Health_Signal received within the Staleness_Threshold
    - **Property 14: Virtual_Switches stay Healthy whatever the interfaces do**
    - **Validates: Requirements 14.12, 6.19, 6.20, 6.21**

- [x] 14. Derive the Virtual_Switches in the AWS and Azure readers
  - [x] 14.1 Report the virtual network of each subnet
    - `packages/contract/src/provider-resource.ts`: `ProviderNetwork.virtualNetworkId?: ProviderId`, documented as the virtual network that holds a subnet and absent otherwise (design choice 15)
    - `packages/backend/src/adapters/aws/client.ts`: `awsSubnetNetworkOf` sets `virtualNetworkId` to the VPC ARN built from the subnet's `VpcId` and `OwnerId`, as `subnetArnsOf` builds it for interfaces; `packages/backend/src/adapters/azure/client.ts`: `azureProviderNetworks` sets it to the id of the virtual network that lists the subnet. Neither client sends a new request
    - `packages/backend/test/support/mock-aws-client.ts` and `mock-azure-client.ts`: the fake subnets carry the owner and virtual-network data that the clients read
    - _Requirements: 5.20, 5.21_
  - [x] 14.2 Derive the virtual switches items in both Provider_Supports
    - `packages/extension-network/src/provider/aws.ts` and `provider/azure.ts`: `NETWORK_READER_KINDS` becomes the kinds of `network-interfaces` and `virtual-switches`; the reader gives `features: [network-interfaces, virtual-switches]`; after mapping, it appends `deriveVirtualSwitches({ networks, interfaces, virtualNetworkOf: virtualNetworksOf(listed) })` to its output; a refused or failed read reports nothing, derived items included
    - Azure: `regionWide` copies `virtualNetworkId` through `networkId`, as it copies `subnetId` and `vpcId`, and `virtualNetworksOf` gets the `idOf` that gives ids in the casing of the Networks
    - Update the existing tests that assert the exact AWS and Azure Capability_Sets (task 7.2 and the production-adapter capability tests among them): both now include `network-interfaces`, `virtual-switches`, and `interface-operations`, and still not `network-cabling`
    - _Requirements: 1.8, 5.15, 5.17, 5.19, 5.20, 5.21, 14.1, 14.2_
  - [x] 14.3 Write unit tests for the virtual network of each subnet
    - `packages/backend/src/adapters/aws/client.network.test.ts` and `packages/backend/src/adapters/azure/client.network.test.ts` additions: each subnet carries its `virtualNetworkId`, a virtual network carries none, and the mock SDKs see no request beyond the existing lists
    - _Requirements: 5.20, 5.21_
  - [x] 14.4 Write unit tests for the reader derivation
    - New `packages/extension-network/src/provider/aws.read.test.ts` and `provider/azure.read.test.ts` with fake clients that count calls: one `listNetworkInterfaces` and one `listNetworks` per read whatever the derived output; AWS subnet Virtual_Switches in the subnet's zone and VPC Virtual_Switches in none; every Azure Virtual_Switch in no single zone; the Azure reader keeping `virtualNetworkId` through `regionWide`, so each subnet gets its uplink; a refused list reporting no derived item
    - _Requirements: 5.15, 5.21, 14.2, 14.5_
  - [x] 14.5 Update the Property 4 test to the amended property
    - `packages/extension-network/test/provider-mapping.property.test.ts` (task 6.4): the arbitraries of `test/support/provider-network.ts` gain `virtualNetworkId` on subnets, pointing to listed and unlisted virtual networks; each reader's whole output equals the mapped items together with `deriveVirtualSwitches` of them; update the property text in the tag
    - **Property 4: The provider mapping follows the Requirement 5 table**
    - **Validates: Requirements 5.2, 5.6, 5.7, 5.17, 5.18, 5.19, 5.21, 8.13**
  - [x] 14.6 Write integration tests for the AWS and Azure virtual switches
    - New `packages/backend/test/network-virtual-switches.integration.test.ts`: a Production_Adapter read with the mock SDKs whose lists hold a VPC or virtual network with two subnets, one without interfaces, and an AWS subnet shared from another account whose VPC is not listed; the Data_Hall holds one Virtual_Switch per subnet and VPC or virtual network, an uplink for each subnet whose VPC is listed and none for the shared one, one Virtual_Link per interface, and no record for a missing item; the mock SDKs see no request beyond the existing lists
    - `packages/backend/test/network-read.integration.test.ts` (task 7.10) additions: with the Generic_Extension enabled no derived item appears as a Generic_Resource
    - _Requirements: 5.15, 5.20, 5.21, 14.1, 14.2, 14.3, 14.4, 14.5, 14.9_

- [x] 15. Generate subnets, virtual networks, and Virtual_Switches in the simulation
  - [x] 15.1 Add the two counts and the generator steps
    - `packages/extension-network/src/declaration.ts`: the counts `virtualNetworksPerDataHall` (default 1, 0 to 100) and `subnetsPerZone` (default 2, 0 to 1,000), named in `NETWORK_COUNTS`
    - `packages/extension-network/src/simulation.ts`, by "The simulation definition" (additions of 2026-12-02): per Data_Hall the virtual networks in no single zone (`sim:network:vnet:${region}:${index}`, `${region}-vnet-${index + 1}`); where there is at least one, per zone the subnets (`sim:network:subnet:${region}:${zone}:${index}`, `${zone}-subnet-${index + 1}`) assigned to the virtual networks in turn; each Virtual_Interface of a zone with a subnet joins one subnet by a third `Rotation` from a new `subnets` fork and that subnet's virtual network after its VLAN; every subnet and virtual network kept with or without members; last, `deriveVirtualSwitches` over the generated Networks and Virtual_Interfaces with the subnet-to-virtual-network map, also with hide-Hosts on. The new forks depend only on the seed and their labels, so every item of the earlier counts stays the same for a seed
    - `operationChanges`: Connect_Interface and Disconnect_Interface gain `applyRelated`, giving the access port `accessPortValues` of the new Connection_State, and nothing for a target without an access port
    - _Requirements: 11.1, 11.15, 11.19, 11.25, 11.26, 11.27, 11.28_
  - [x] 15.2 Keep the existing totals of the `network` and `all` profiles and of count tests
    - `packages/backend/bench/support/scale-hall.ts`: the `network` and `all` profiles set `virtualNetworksPerDataHall` and `subnetsPerZone` to 0, so their expected totals stay as they are (design choice 24)
    - `packages/extension-network/src/simulation.test.ts`: the example of Requirement 11, criterion 21 sets both counts to 0
    - Update the tests whose exact counts under default settings change with the new defaults (`packages/backend/src/example.smoke.test.ts` among them), and re-pin any seed-pinned fault test whose scenario moves because the world now holds derived items that the fault pool skips; run the whole suite once to find them
    - _Requirements: 11.21_
  - [x] 15.3 Write unit tests for the generated subnets and virtual networks
    - `packages/extension-network/src/simulation.test.ts` additions: the example of Requirement 11, criterion 29 (4,412 Switches, 3,996 of them Virtual_Switches, 132,760 Network_Ports, 80,000 Virtual_Interfaces, 26,380 Network_Cables, 80,000 Virtual_Links, 4,000 Networks); with 0 virtual networks no subnet; for one seed, the items of the earlier counts equal with the new counts at 0 and at their defaults; the related change of a Disconnect sets the access port Down and Down
    - _Requirements: 11.25, 11.26, 11.28, 11.29_
  - [x] 15.4 Write property test for the generated subnets and virtual networks
    - `packages/extension-network/src/simulation.subnets.property.test.ts`, over generated counts (0 virtual networks, 0 subnets, and more subnets than interfaces included) and `compute` inputs of several Regions and zones, with hide-Hosts on and off, with the stub of `test/support/stub-random.ts`
    - **Property 15: The simulation generates the configured subnets and virtual networks**
    - **Validates: Requirements 11.25, 11.26, 11.27, 11.28, 2.9**
  - [x] 15.5 Update the Property 5, 6, and 7 tests to the amended properties
    - `packages/extension-network/src/simulation.generate.property.test.ts` (task 2.7): the membership clause holds for Networks of kind VLAN, and the generated counts include the two new counts
    - `packages/extension-network/src/simulation.operation-changes.property.test.ts` (task 2.8): the related changes are exactly one access-port change with `accessPortValues` where the target has an access port and none otherwise
    - `packages/extension-network/src/simulation.hidden-hosts.property.test.ts` (task 2.9): the derived items of the generated Networks and Virtual_Interfaces are allowed, and no other Switch, Network_Port, or Network_Cable
    - Update the property text in each tag
    - **Property 5: The simulation generates the configured leaf-and-spine network**
    - **Validates: Requirements 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.11, 11.12, 11.13, 11.14, 11.24**
    - **Property 6: A simulated Connect or Disconnect changes only the Connection_State and the access port**
    - **Validates: Requirements 11.19, 11.20, 14.6**
    - **Property 7: Hidden Hosts leave only interfaces, networks, and the derived items**
    - **Validates: Requirements 11.15**
  - [x] 15.6 Update the Property 8 and Property 9 tests to the amended properties
    - `packages/backend/test/network-extension.structure.property.test.ts` (task 7.6): generated settings include the two new counts; no Virtual_Link or Network_Representation membership is skipped
    - `packages/backend/test/network-extension.simulated-health.property.test.ts` (task 7.7): every Virtual_Link and every generated subnet and virtual network is Healthy, after sequences of simulated Connect and Disconnect with their related changes
    - Update the property text in each tag
    - **Property 8: The Inventory_Service skips no generated network item**
    - **Validates: Requirements 11.22**
    - **Property 9: A faultless simulated network is Healthy**
    - **Validates: Requirements 11.23**
  - [x] 15.7 Write property test for faults on derived items
    - `packages/backend/test/network-extension.fault-pool.property.test.ts`: `generateWorld` with the Network module and the fault pool over generated settings, seeds, Fault_Rates, and Fault_Durations, collecting every applied and spread fault
    - **Property 16: Faults never touch a derived item**
    - **Validates: Requirements 11.16, 11.17**
  - [x] 15.8 Update the interface-Operation and end-to-end integration tests
    - `packages/backend/test/network-interface-operations.integration.test.ts` (task 7.12) additions: on the Simulated_Adapter the access port follows a Disconnect and a Connect with its own Change_Event; the Virtual_Interface end of the Virtual_Link reports `connectionState` Disconnected while disconnected, which the down-dash reads; the Virtual_Switch stays Healthy throughout
    - `packages/backend/test/network.end-to-end.integration.test.ts` (task 7.13) additions: the Virtual_Switch of each subnet in a Network_Rack of the subnet's zone and that of each virtual network in a Row without an Availability_Zone; each Virtual_Switch's Network_Ports on the rear; a search for a subnet's name giving the Network and its Virtual_Switch as two results of the kinds Network and Switch; the Virtual_Switch's `groupEntities` naming its Network and `represents` among its displayed fields
    - _Requirements: 3.2, 8.9, 8.10, 10.16, 11.19, 14.1, 14.2, 14.3, 14.6, 14.11, 14.12_

- [x] 16. Reject Topology_Definition entries that name derived items
  - [x] 16.1 Implement `checkDerivedReferences`
    - `packages/backend/src/administration/records.ts`: `checkDerivedReferences(file)` gives one error for each entry identifier, Component entity identifier, Link Component identifier, membership member, and membership Group_Entity that `isDerivedProviderId` accepts, at that value's path, naming the entry and the identifier and saying that a Cloud_Adapter derives the item (design choice 23)
    - The upload path of `packages/backend/src/administration/administration-service.ts` runs it beside `checkTopologyReferences` and rejects the file where either gives an error
    - Record the check in administration `design.md` beside Requirement 5, criterion 9
    - _Requirements: 9.7, 9.8, 9.9_
  - [x] 16.2 Write unit and integration tests for the Topology_Definition rules of the amendment
    - Contract topology-file test additions: a Switch entry that gives `represents` and entries of the kinds Virtual_Link and Network_Representation are rejected
    - `packages/backend/test/network-topology-entries.integration.test.ts` (task 7.14) additions: an upload with a Network_Port on a Virtual_Switch, a Network_Cable to an access port, and a membership naming a Virtual_Switch is rejected with one error each; a Switch entry with a Virtual_Switch's identifier is rejected at upload, not superseded
    - _Requirements: 9.7, 9.8, 9.9_
  - [x] 16.3 Write property test for the derived-item check
    - `packages/backend/src/administration/records.derived.property.test.ts`, over generated Topology_Definition files with derived identifiers placed at random paths
    - **Property 20: Topology_Definition entries that name derived items are rejected**
    - **Validates: Requirements 9.7**
  - [x] 16.4 Update the Property 10 test to the amended property
    - `packages/backend/test/network-extension.topology.property.test.ts` (task 7.8): the reported Inventories include derived Virtual_Switch items, and the comparison covers the Virtual_Switches, Virtual_Links, and Network_Representation memberships; update the property text in the tag
    - **Property 10: Topology_Definitions change no Host, VM, Virtual_Interface, Network, or derived item**
    - **Validates: Requirements 9.7**

- [x] 17. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 18. Draw the Virtual_Switches and Virtual_Links in the client
  - [x] 18.1 Add marker variants chosen by a field value
    - `packages/client/src/render-model/appearances.ts`: `MarkerVariant`, `EquipmentAppearance.markerVariants?`, `markerOf(appearance, fields)` matched as `ShapeVariant` is (first variant whose field holds one of its values without regard to letter case, else the base marker), and the `MarkerPattern` member `dashed-port-row-band` (design choice 21)
    - `packages/client/src/render-model/face-furniture.ts` reserves the marker band where the base marker or any variant is on the face, and the text extent of the widest marker text among them; `packages/client/src/render-model/equipment-instances.ts` draws the marker that `markerOf` gives for the represented entity's fields; `packages/client/src/overlays/legend-model.ts` lists each variant as its own face-marker entry with its field condition. The Reduced_Detail_Mode keeps face markers
    - Cover the new `MarkerPattern` member wherever a switch over it must be exhaustive
    - _Requirements: 10.12_
  - [x] 18.2 Add beads to the Link appearance
    - `packages/client/src/render-model/appearances.ts`: `LinkBeads` and `LinkAppearance.beads?` (design choice 22)
    - `packages/client/src/render-model/link-instances.ts` passes the bead spacing as one more segment float (0 for none) and drops it in the Reduced_Detail_Mode; the Link shader in `packages/client/src/renderer/link-layer.ts` lights a bead only where the line itself is lit, with a TypeScript bead function beside `linkPatternLit` that the GLSL text matches; `legend-model.ts` lists the beads as an entry of the Link_Kind
    - _Requirements: 10.13, 10.14_
  - [x] 18.3 Add the Virtual_Switch marker and the virtual-link appearance to the Network client part
    - `packages/client/src/extensions/network/appearances.ts`: `NETWORK_APPEARANCE_IDS.virtualLink = "virtual-link"`, `NETWORK_CUE_FIELDS.represents = "represents"`, `VIRTUAL_SWITCH_MARKER_VARIANT` (field `represents`, values `subnet` and `virtual network`, marker `{ pattern: "dashed-port-row-band", weight: "bold", text: "VSW" }`) on `SWITCH_APPEARANCE`, and `VIRTUAL_LINK_APPEARANCE` (`lineStyle: "virtual-link"`, `downField: { field: "connectionState", value: "Disconnected" }`, `beads: { spacing: 0.15, radius: 2 }`, no `widthBy`, no `tierCue`) after `NETWORK_CABLE_APPEARANCE`
    - `packages/client/src/extensions/network/three-appearances.ts`: the `dashed-port-row-band` marker material under `markerPatterns`
    - _Requirements: 10.1, 10.12, 10.13, 10.14_
  - [x] 18.4 Write property test for the marker variants
    - `packages/client/src/render-model/appearances.marker-variants.property.test.ts`, over generated appearances, variants, and field values, letter case included
    - **Property 19: The face marker follows the first matching variant**
    - **Validates: Requirements 10.12**
  - [x] 18.5 Write unit tests for the marker variants
    - `face-furniture.test.ts`, `equipment-instances.test.ts`, and `legend-model.test.ts` additions: the face layout reserves room for the wider of two markers; an item whose entity's field matches draws the variant and others the base marker; the Legend lists each variant with its field condition; the Reduced_Detail_Mode keeps the variant marker
    - _Requirements: 10.12_
  - [x] 18.6 Write unit tests for the beads
    - `packages/client/src/render-model/link-instances.test.ts` additions: a bead spacing for a Link with `beads` and none for one without; none in the Reduced_Detail_Mode; beads lit only where the line is lit, so a dashed Link stays dashed; the TypeScript bead function compared with its GLSL text, as `linkPatternLit` is; `legend-model.test.ts` additions: the beads entry of the Link_Kind
    - _Requirements: 10.13, 10.14_
  - [x] 18.7 Write unit tests for the Network client part additions
    - `packages/client/src/extensions/network/appearances.test.ts` additions: the part still registers with the Compute and Generic parts without conflicts; the `VSW` marker differs from the Switch marker (`SW`), the VM_Marker (`VM`), and the Generic marker (`RES`) by pattern and by text on front and rear; a Switch reporting `represents` resolves to the `VSW` marker and one without to `SW`; a Virtual_Link is dashed exactly while its Virtual_Interface reports Disconnected; each combination of Health_State, dashed or solid, and Link_Kind of Network_Cable and Virtual_Link is a distinct drawing
    - `packages/client/src/extensions/network/three-appearances.test.ts` additions: the `dashed-port-row-band` pattern resolves to a material
    - _Requirements: 10.1, 10.12, 10.13, 10.14_

- [x] 19. Add the `virtual-switch` profile to the bench harness
  - [x] 19.1 Add the profile and its counts
    - `packages/backend/bench/support/scale-hall.ts`: `ScaleHallProfile` and `SCALE_HALL_PROFILES` gain `virtual-switch` (design choice 24): modules `[computeExtension, networkExtension]`; one Region of 4 zones with 500 Hosts and 5,000 VMs each, Migration_Rate and Fault_Rate 0; 100 leaf Switches per zone, 16 spine Switches, 8 Network_Ports per Host, 4 Virtual_Interfaces per VM, 1 Network per zone, 16 virtual networks, and 995 subnets per zone; the expected totals of design choice 24, with 272,000 Network_Membership and 3,996 Network_Representation memberships; `HallScale` gains `virtualSwitches` (Switches that report `represents`) and `virtualLinks`; a `ChangeGroup` takes a list of signal-and-field changes, so the round of 1,000 changes sets 500 Virtual_Interfaces to `connectionState` Disconnected and their 500 access ports to `linkState` Down and `administrativeState` Down
    - `packages/backend/bench/hall-data.perf.ts` and `packages/backend/bench/client/benchmark-walk.walk.ts` accept `RACKWALK_BENCH_PROFILE=virtual-switch`, check the counts before they measure, turn the Network_Layer on in the walk, and, for this profile, report the average frame rate of the slowest 60 consecutive seconds of the Benchmark_Walk with the Reduced_Detail_Mode inactive and active; the bounds stay those of hall-model Requirement 7, criteria 1 to 3 and hall-view Requirement 8, criteria 1 to 3
    - _Requirements: 12.1, 12.2, 12.3, 12.5_
  - [x] 19.2 Write unit tests for the `virtual-switch` profile
    - `packages/backend/test/scale-hall-profile.test.ts` additions: `scaleHallConfig` with `virtual-switch` enables exactly the Compute_Extension and the Network_Extension with the counts above; `benchProfile` reads `virtual-switch`; a change group with several changes sets each; the `fixture`, `generic`, `network`, and `all` profiles keep their totals with the two new counts at 0
    - _Requirements: 11.21, 11.29, 12.5_

- [x] 20. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 21. Measure the `virtual-switch` profile and record the results
  - On the Reference_Hardware, run `npm run bench` and `npm run bench:client` once each with `RACKWALK_BENCH_PROFILE=virtual-switch` (both are single `vitest run` executions, not watch mode)
  - Record in `.kiro/specs/hall-view/rendering-spike.md`: the machine, its GPU, and the browser; the counts that the benchmark checked; the Layout-and-state response time, the 1,000-change update delivery time to 50 clients, and the first full refresh time against hall-model Requirement 7, criteria 1 to 3; the frame rate over the Benchmark_Walk, the time to a navigable Hall_View, and the time to show the 1,000-change update against hall-view Requirement 8, criteria 1 to 3; and the average frame rate of the slowest 60 consecutive seconds with the Reduced_Detail_Mode inactive and active
  - Where the run is not on the Reference_Hardware, record it with its machine, as `rendering-spike.md` records its earlier runs, and state that the Reference_Hardware measurement is still owed
  - _Requirements: 12.1, 12.2, 12.3, 12.5_

- [x] 22. Bring the measurement to the user for decisions item 63
  - Present the results of task 21 against each bound, and the options of decisions item 63 as "Open Items and Dependencies on Other Specs" lists them: A (a draw distance for Virtual_Links), B (Virtual_Links on demand), C (bundled drawing), D (one shared access port), E (a View_Layer of their own), and F (a lower bound at the new scale), with the part of the design each would change and item 63's suggestion to try C before A and to avoid B
  - Ask the user to choose; record the choice in `decisions.md`, item 63. Implement no option in this task: the chosen option needs its own change to requirements, design, and tasks
  - _Requirements: 12.3, 12.5_

## Notes

- Every task is required, including every property, unit, and integration test, as in the other Rackwalk task lists. No sub-task carries the optional marker.
- Each property test implements one design property, runs at least 100 fast-check iterations through the shared `vitest.setup.ts`, and is tagged `Feature: network-topology, Property {number}: {property text}`. Properties 4 to 7 run in `@rackwalk/extension-network`, because they need no backend. Properties 1 to 3 and 8 to 11 run in `@rackwalk/backend/test/`, because the extension package cannot depend on the backend that depends on it.
- Test helpers go in each package's `test/support/`: the stub random source and the provider-record arbitraries in `packages/extension-network/test/support/`, and the mock SDK changes in `packages/backend/test/support/`. No non-test `src/` file imports `vitest` or `fast-check`; `npm run lint` with `noUndeclaredDependencies` checks this.
- `@rackwalk/extension-network` depends only on `@rackwalk/contract` at run time and imports no provider SDK. The read clients send read requests only, and the interface-operation steps run only on the operation clients built from the requesting User's Cloud_Identity (administration Req 2.7 and 2.8).
- Task 3.2 amends hall-model design choice 12 and records the amendment there, as the design requires. Task 7.1 can move seed-pinned fault scenarios, because the fault pool then holds network items, so it re-pins them.
- Requirement 5, criteria 3 to 5 and 9 to 14 state how a Production_Adapter reports the Network_Ports of Hosts, Neighbor_Data, Switches, and Network_Cables. Neither supported provider exposes Hosts or Neighbor_Data, so Requirement 5, criterion 15 applies to both and no task writes a reader for those criteria. They take effect with a later Production_Adapter for a provider that exposes Hosts. Tasks 6.3, 7.2, and 7.10 check that AWS and Azure leave the network cabling feature out and report no such items.
- The Fallback_View entries and Requirement 12, criterion 4 wait for fallback-view and have no task here. Task 10 builds the `network` profile; the benchmark runs (`npm run bench` and `npm run bench:client` with `RACKWALK_BENCH_PROFILE=network`) are manual runs on Reference_Hardware that produce the measurements that `rendering-spike.md` says are still owed.
- Amendment of 2026-12-02 (tasks 12 to 22). Tasks 12.11, 14.5, 15.5, 15.6, and 16.4 change the tests of the completed tasks 7.3, 7.4, 6.4, 2.7, 2.8, 2.9, 7.6, 7.7, and 7.8 to the amended Properties 1, 2, 4 to 10; the completed tasks keep their text, status, and recorded PBT results. Property 3 and Property 11 are unchanged. Properties 12, 13, and 15 run in `@rackwalk/extension-network`; Properties 14, 16, 17, and 20 in `@rackwalk/backend`; Properties 18 and 19 in `@rackwalk/client`.
- Tasks 12.5, 12.6, and 16.1 record their amendments of shared code in the hall-model, hall-view, and administration designs, as task 3.2 did.
- Requirement 10, criterion 15 (the control in the details of a Virtual_Switch's Switch_Equipment that selects its Network) waits for hall-view to list the Group_Entities of an Equipment item in its details (Dependencies, item 23). No task builds the control; task 15.8 checks that the hall data already carries what it needs.
- Task 21 runs on the Reference_Hardware, and task 22 is a decision for the user. Neither implements any option of decisions item 63.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1"] },
    { "id": 1, "tasks": ["1.3", "3.2"] },
    { "id": 2, "tasks": ["1.4", "2.2", "2.3", "3.1", "3.4"] },
    { "id": 3, "tasks": ["2.4", "3.3"] },
    { "id": 4, "tasks": ["2.5", "2.6"] },
    { "id": 5, "tasks": ["2.7", "2.8", "2.9"] },
    { "id": 6, "tasks": ["4"] },
    { "id": 7, "tasks": ["5.1", "5.2", "5.3", "5.4", "6.1", "6.2"] },
    { "id": 8, "tasks": ["5.5", "5.6", "5.7", "5.8", "6.3", "6.4", "6.5"] },
    { "id": 9, "tasks": ["7.1"] },
    { "id": 10, "tasks": ["7.2", "7.3", "7.4", "7.5", "7.6", "7.7", "7.8", "7.9", "7.10", "7.11", "7.12", "7.13", "7.14"] },
    { "id": 11, "tasks": ["8"] },
    { "id": 12, "tasks": ["9.1", "10.1"] },
    { "id": 13, "tasks": ["9.2", "9.3", "10.2"] },
    { "id": 14, "tasks": ["9.4", "9.5", "9.6"] },
    { "id": 15, "tasks": ["9.7"] },
    { "id": 16, "tasks": ["11"] },
    { "id": 17, "tasks": ["12.1"] },
    { "id": 18, "tasks": ["12.2", "12.3", "12.4", "12.5", "12.6"] },
    { "id": 19, "tasks": ["12.7", "12.8", "12.9", "12.10", "12.11"] },
    { "id": 20, "tasks": ["13.1", "14.1"] },
    { "id": 21, "tasks": ["13.2", "13.3", "13.5", "14.2", "14.3"] },
    { "id": 22, "tasks": ["13.4", "14.4", "14.5", "14.6"] },
    { "id": 23, "tasks": ["15.1", "16.1"] },
    { "id": 24, "tasks": ["15.2"] },
    { "id": 25, "tasks": ["15.3", "15.4", "15.5", "15.6", "15.7", "15.8", "16.2", "16.3", "16.4"] },
    { "id": 26, "tasks": ["17"] },
    { "id": 27, "tasks": ["18.1", "19.1"] },
    { "id": 28, "tasks": ["18.2", "18.4", "18.5", "19.2"] },
    { "id": 29, "tasks": ["18.3", "18.6"] },
    { "id": 30, "tasks": ["18.7"] },
    { "id": 31, "tasks": ["20"] },
    { "id": 32, "tasks": ["21"] },
    { "id": 33, "tasks": ["22"] }
  ]
}
```
