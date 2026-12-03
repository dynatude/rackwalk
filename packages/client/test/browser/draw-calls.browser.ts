// The draw calls do not grow with the hall (hall-polish tasks.md, task 34.4; design choice 3;
// Requirement 27, criterion 5). It runs in headless Chromium through `vitest.browser.config.ts`
// (`npm run test:browser --workspace=@rackwalk/client`), because only a real WebGL 2 context runs
// the three.js renderer whose counters are read.
//
// The page is the real one, as in `overlays-layout.browser.ts`: the body elements of `index.html`
// and the client composed by `bootstrap`, with a fake `fetch` and a fake State_Sync socket, but
// with the real three.js renderer of `bootstrap-three.ts` (`threeRenderer`), so every layer of the
// Hall_View draws: the static hall, the Decoration, the Equipment with the three.js parts of all
// three client parts, the Components, the Links, the Floor_Guide, and the highlights.
//
// Two Data_Halls with the same declarations and the same appearances are opened, each in a client
// of its own. Both are built of the same block of six Racks: a Host_Rack, a VM_Rack, a Network_Rack,
// a Generic_Rack, a Host_Rack, and a VM_Rack, with rear Network_Ports on the Hosts and the
// Switches, a Virtual_Interface on each VM, Network_Cables from the Host ports to the Switch ports
// and one between the two Switches, one Network per block, Hosting_Associations within the block,
// and Equipment, Components, and Links in every Health_State. The small hall holds 4 Rows of one
// block each; the large hall holds 8 Rows of two blocks each, so it has four times the Racks,
// Equipment, Components, and Links. Every Row holds az-1, so `placeHall` puts both into one zone block,
// with Rows on both sides of the cross aisle that face both ways (Requirement 11). The Network View_Layer is on and the first
// Host_Server is the Selected_Item, so the Association_Highlights and the Floor_Guide draw.
// Two zoned halls of the same blocks follow (task 46.2): 2 zone blocks of 2 Rows against 8 zone
// blocks of 2 Rows, the last one the Regional_Block, so the Block_Marks add no draw call per
// block (see `zonedHall`).
//
// The draw calls of a frame are `WebGLRenderer.info.render.calls` over both passes of the frame:
// the scene into the render target and the copy to the canvas. `info.autoReset` would reset the
// counters at the start of each `render` call and so drop the scene pass; the test hooks
// `Scene.prototype.onBeforeRender` and `onAfterRender`, which `render` calls with the renderer,
// turns `autoReset` off, resets the counters at the start of the scene pass, and reads them after
// the copy pass. It also counts the draws per object (through `onAfterRender`), so a difference
// names the layer that grows.
//
// The draw sets cull by the view frustum, by face orientation, and by the Component_Draw_Distance,
// so an instanced mesh whose instances are all out of view draws nothing, and the count is that of
// the kinds and appearances in view. The poses are therefore ones from which the small hall
// already shows every kind, face, and appearance that the large hall shows: in the outer aisle
// facing the whole first block (`frontPose`), facing the Rear_Panel of the first Host_Server,
// which looks across the Hot_Aisle at the Rear_Panels of the next Row, and in the Overhead_View.
// Reduced motion is on, so each move is instant and no Critical indicator blinks.
//
// Task 66.3 (Requirement 27, criterion 5; Requirement 29, criterion 14; Requirement 38, criterion
// 3): the VM_Racks hold 30 Rack_Slots, and the frames also record which additions of 2026-12-03
// drew, by the names of the layers' meshes (`featureOf`): the Power_Buttons, the Kind_Tags, the
// Type_Accents (a plate instance with an accent rectangle), the Rack_Cores (instances of the Rack
// boxes in the Rack_Core colour, one per Rack), and the Free_Rack_Position outlines.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type DataHallListResponse,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FieldValues,
  HALL_DATA_ROUTES,
  type HealthEntry,
  type HealthState,
  type ItemKey,
  type KindName,
  type LayoutAndState,
  type Link,
  type LinkKey,
  layoutAndStatePath,
  NETWORK_STATE,
  OPEN_DATA_HALLS_ACK_TYPE,
  type RackId,
  type RowId,
  type WireComponent,
} from "@rackwalk/contract";
import { act } from "preact/test-utils";
import {
  type BufferGeometry,
  type Camera,
  InstancedMesh,
  type Material,
  type Object3D,
  Scene,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import INDEX_HTML from "../../index.html?raw";
import {
  type BootstrapDeps,
  type BootstrapElements,
  bootstrap,
  type RackwalkClient,
} from "../../src/app/bootstrap.js";
import { threeRenderer } from "../../src/app/bootstrap-three.js";
import { EYE_HEIGHT, type Pose, placeHall } from "../../src/geometry/place-hall.js";
import { vec3 } from "../../src/geometry/vec.js";
import { browserNavigationClock } from "../../src/navigation/navigation-controller.js";
import { HALL_COLOURS } from "../../src/overlays/palette.js";
import { ACCENT_RECT_ATTRIBUTE } from "../../src/renderer/face-material.js";
import { srgbHexToLinear } from "../../src/renderer/glyph-layout.js";
import type { SettingsStorage } from "../../src/settings/settings.js";
import { fromLayoutAndState } from "../../src/state/displayed-state.js";
import { fakeFetch, fakeWebSocketCtor, flush } from "../support/fake-transport.js";
import { type FixedRack, type FixedRow, fixedHallResponse } from "../support/fixed-hall.js";
import { LAB, LAB_HALL } from "../support/overlay-dom.js";
import { accessDeps, sessionInfo, sessionRouteResponse } from "../support/session-info.js";

/** The bound of Requirement 27, criterion 5. */
const MAX_DRAW_CALLS = 200;

// ---- The declarations ---------------------------------------------------------------------------

const k = (name: string) => name as KindName;

const NET = {
  switchEntity: k("Switch"),
  switchEquipment: k("Switch_Equipment"),
  networkRack: k("Network_Rack"),
  network: k("Network"),
  port: k("Network_Port"),
  vif: k("Virtual_Interface"),
  cable: k("Network_Cable"),
  membership: k("Network_Membership"),
} as const;

const GEN = {
  resource: k("Generic_Resource"),
  equipment: k("Generic_Equipment"),
  rack: k("Generic_Rack"),
} as const;

const field = (name: string, label: string) => ({ name, label, forDisplay: true });

const COMPUTE_DECL: ExtensionDeclarationPublic = {
  name: "Compute",
  entityKinds: [
    { name: COMPUTE_KINDS.host, fields: [], features: [] },
    { name: COMPUTE_KINDS.vm, fields: [field("powerState", "Power state")], features: [] },
  ],
  equipmentKinds: [
    { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
    { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: "compute-vm-server" },
  ],
  rackKinds: [
    { name: COMPUTE_KINDS.hostRack, overviewAppearanceId: "compute-host-rack" },
    { name: COMPUTE_KINDS.vmRack, overviewAppearanceId: "compute-vm-rack" },
  ],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [{ name: COMPUTE_KINDS.hostingAssociation, features: [] }],
  operations: [],
};

const NETWORK_DECL: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [
    { name: NET.switchEntity, fields: [], features: [] },
    { name: NET.network, fields: [], features: [] },
  ],
  equipmentKinds: [{ name: NET.switchEquipment, height: 1, appearanceId: "network-switch" }],
  rackKinds: [{ name: NET.networkRack, overviewAppearanceId: "network-rack" }],
  componentKinds: [
    {
      name: NET.port,
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "network-port",
      fields: [field("linkState", "Link state"), field("speed", "Speed (Mbit/s)")],
      features: [],
    },
    {
      name: NET.vif,
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "virtual-interface",
      fields: [field("connectionState", "Connection state")],
      features: [],
    },
  ],
  linkKinds: [
    {
      name: NET.cable,
      route: "overhead-trays",
      appearanceId: "network-cable",
      fields: [field("speedMbps", "Speed (Mbit/s)"), field("linkState", "Link state")],
      features: [],
    },
  ],
  associationKinds: [
    { name: NET.membership, membershipGroupEntityKind: NET.network, features: [] },
  ],
  viewLayer: "Network",
  operations: [],
};

const GENERIC_DECL: ExtensionDeclarationPublic = {
  name: "Generic",
  entityKinds: [
    { name: GEN.resource, fields: [field("providerType", "Provider type")], features: [] },
  ],
  equipmentKinds: [{ name: GEN.equipment, height: 1, appearanceId: "generic-unit" }],
  rackKinds: [{ name: GEN.rack, overviewAppearanceId: "generic-rack" }],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  operations: [],
};

const DECLARATIONS = [COMPUTE_DECL, NETWORK_DECL, GENERIC_DECL];

// ---- The halls ----------------------------------------------------------------------------------

/** The VM_Slots_Per_Rack default of hall-polish Requirement 40 (task 66.3). */
const VM_SLOTS_PER_RACK = 30;
const HOSTS_PER_RACK = 4;
const VMS_PER_RACK = 8;
const SWITCHES_PER_RACK = 2;
const GENERICS_PER_RACK = 4;
const PORTS_PER_HOST = 2;
/** Ports 1 to 8 take the Host cables; port 9 joins the two Switches. */
const PORTS_PER_SWITCH = 9;

const HEALTH_CYCLE: readonly HealthState[] = [
  "Healthy",
  "Degraded",
  "Healthy",
  "Unknown",
  "Critical",
];
const PROVIDER_TYPES = ["AWS::EC2::Volume", "AWS::RDS::DBInstance", "AWS::ElasticLoadBalancingV2"];
const CABLE_SPEEDS = [1_000, 10_000, 25_000, 100_000];

const entityKey = (name: string) => `c1:${name}` as EntityKey;

function entry(state: HealthState): HealthEntry {
  return state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
}

interface Block {
  racks: FixedRack[];
  components: WireComponent[];
  links: Link[];
  hostings: [EntityKey, EntityKey][];
  network: EntityKey;
}

/** One block of six Racks, as the file header describes it; `id` makes its keys unique. */
function block(id: string, firstPosition: number): Block {
  const rack = (
    n: number,
    slotCount: number,
    count: number,
    kinds: { rackKind: KindName; equipmentKind: KindName; entityKind: KindName },
    fields?: (i: number) => FieldValues,
  ): FixedRack => {
    const rackId = `${id}-r${n}`;
    const first = Math.floor((slotCount - count) / 2) + 1;
    const placements = Array.from(
      { length: count },
      (_, i) => [entityKey(`${rackId}-${i}`), first + i, 1] as const,
    );
    return {
      id: rackId,
      position: firstPosition + n - 1,
      slotCount,
      placements,
      ...kinds,
      ...(fields === undefined
        ? {}
        : {
            fields: Object.fromEntries(placements.map(([entity], i) => [entity, fields(i)])),
          }),
    };
  };
  const host = {
    rackKind: COMPUTE_KINDS.hostRack,
    equipmentKind: COMPUTE_KINDS.hostServer,
    entityKind: COMPUTE_KINDS.host,
  };
  const vm = {
    rackKind: COMPUTE_KINDS.vmRack,
    equipmentKind: COMPUTE_KINDS.vmServer,
    entityKind: COMPUTE_KINDS.vm,
  };
  const power = (i: number): FieldValues => ({ powerState: i % 4 === 3 ? "Stopped" : "Running" });
  const racks = [
    rack(1, 20, HOSTS_PER_RACK, host),
    rack(2, VM_SLOTS_PER_RACK, VMS_PER_RACK, vm, power),
    rack(3, 40, SWITCHES_PER_RACK, {
      rackKind: NET.networkRack,
      equipmentKind: NET.switchEquipment,
      entityKind: NET.switchEntity,
    }),
    rack(
      4,
      40,
      GENERICS_PER_RACK,
      { rackKind: GEN.rack, equipmentKind: GEN.equipment, entityKind: GEN.resource },
      (i) => ({ providerType: PROVIDER_TYPES[i % PROVIDER_TYPES.length] ?? "" }),
    ),
    rack(5, 20, HOSTS_PER_RACK, host),
    rack(6, VM_SLOTS_PER_RACK, VMS_PER_RACK, vm, power),
  ];
  const keysOf = (r: FixedRack | undefined) => (r?.placements ?? []).map(([key]) => key);
  const hosts = [...keysOf(racks[0]), ...keysOf(racks[4])];
  const vms = [...keysOf(racks[1]), ...keysOf(racks[5])];
  const switches = keysOf(racks[2]);
  const network = entityKey(`${id}-network`);

  const components: WireComponent[] = [];
  const component = (
    key: ComponentKey,
    entity: EntityKey,
    kind: KindName,
    fields: FieldValues,
  ): ComponentKey => {
    components.push({
      key,
      providerId: key,
      kind,
      name: key.slice(3),
      entityKey: entity,
      panelFace: "rear",
      healthSignals: [],
      fields,
      groupEntities: [network],
    });
    return key;
  };
  const portFields = (n: number): FieldValues => ({
    linkState: n % 5 === 4 ? NETWORK_STATE.linkState.down : NETWORK_STATE.linkState.up,
    speed: CABLE_SPEEDS[n % CABLE_SPEEDS.length] ?? 0,
  });
  const switchPorts = switches.map((sw) =>
    Array.from({ length: PORTS_PER_SWITCH }, (_, p) =>
      component(`${sw}-p${p + 1}` as ComponentKey, sw, NET.port, portFields(p)),
    ),
  );
  const links: Link[] = [];
  const cable = (from: ComponentKey, to: ComponentKey, n: number): void => {
    const key = `${from}-cable` as LinkKey;
    links.push({
      key,
      providerId: key,
      kind: NET.cable,
      endpoints: [from, to],
      healthSignals: [],
      fields: {
        speedMbps: CABLE_SPEEDS[n % CABLE_SPEEDS.length] ?? 0,
        linkState: portFields(n).linkState ?? NETWORK_STATE.linkState.up,
      },
      groupEntities: [network],
    });
  };
  hosts.forEach((hostKey, h) => {
    for (let p = 0; p < PORTS_PER_HOST; p++) {
      const port = component(
        `${hostKey}-p${p + 1}` as ComponentKey,
        hostKey,
        NET.port,
        portFields(h),
      );
      const target = switchPorts[p]?.[h];
      if (target !== undefined) cable(port, target, h + p);
    }
  });
  const [first, second] = switchPorts;
  const a = first?.[PORTS_PER_SWITCH - 1];
  const b = second?.[PORTS_PER_SWITCH - 1];
  if (a !== undefined && b !== undefined) cable(a, b, 3);
  vms.forEach((vmKey, v) => {
    component(`${vmKey}-vif1` as ComponentKey, vmKey, NET.vif, {
      connectionState:
        v % 6 === 5
          ? NETWORK_STATE.connectionState.disconnected
          : NETWORK_STATE.connectionState.connected,
    });
  });
  const hostings = vms.map((vmKey, v): [EntityKey, EntityKey] => [
    vmKey,
    hosts[v % hosts.length] as EntityKey,
  ]);
  return { racks, components, links, hostings, network };
}

interface Hall {
  response: LayoutAndState;
  /** The first Host of the first Rack, which is the Selected_Item. */
  firstHost: EntityKey;
  counts: { racks: number; equipment: number; components: number; links: number };
}

/**
 * `rows` Rows of `blocksPerRow` blocks each. `zoneOfRow` gives each Row's Availability_Zone
 * (null for the Regional_Block); by default every Row holds az-1.
 */
function hall(
  rows: number,
  blocksPerRow: number,
  zoneOfRow: (row: number) => string | null = () => "az-1",
): Hall {
  const blocks: Block[] = [];
  const fixedRows: FixedRow[] = Array.from({ length: rows }, (_, r) => {
    const racks: FixedRack[] = [];
    for (let b = 0; b < blocksPerRow; b++) {
      const made = block(`row${r + 1}-b${b + 1}`, b * 6 + 1);
      blocks.push(made);
      racks.push(...made.racks);
    }
    return { id: `row-${r + 1}`, racks, availabilityZone: zoneOfRow(r) };
  });
  const components = blocks.flatMap((b) => b.components);
  const links = blocks.flatMap((b) => b.links);
  const response = fixedHallResponse(fixedRows, { components, links });
  for (const b of blocks) {
    response.entities.push({
      key: b.network,
      providerId: b.network,
      kind: NET.network,
      name: b.network.slice(3),
      region: "region-1",
      availabilityZone: "az-1",
      healthSignals: [],
      fields: {},
    });
    for (const [vmKey, hostKey] of b.hostings) {
      response.associations.push({
        associationKind: COMPUTE_KINDS.hostingAssociation,
        keys: [vmKey, hostKey],
      });
    }
  }
  // Every Health_State on Equipment, Racks, Rows, Components, and Links.
  let i = 0;
  const next = () => entry(HEALTH_CYCLE[i++ % HEALTH_CYCLE.length] ?? "Healthy");
  for (const row of fixedRows) {
    response.health.rows[row.id as RowId] = next();
    for (const r of row.racks) {
      response.health.racks[r.id as RackId] = next();
      for (const [entity] of r.placements) {
        const health = next();
        response.health.equipment[entity] = health;
        response.health.items[entity] = health;
      }
    }
  }
  for (const c of components) response.health.items[c.key as ItemKey] = next();
  for (const l of links) response.health.items[l.key as ItemKey] = next();
  response.health.dataHall = entry("Critical");

  const firstHost = fixedRows[0]?.racks[0]?.placements[0]?.[0];
  if (firstHost === undefined) throw new Error("The hall has no Host.");
  const allRacks = fixedRows.flatMap((row) => row.racks);
  return {
    response,
    firstHost,
    counts: {
      racks: allRacks.length,
      equipment: allRacks.reduce((n, r) => n + r.placements.length, 0),
      components: components.length,
      links: links.length,
    },
  };
}

// ---- Counting the draw calls --------------------------------------------------------------------

interface FrameCount {
  /** `info.render.calls` over the scene pass and the copy pass. */
  calls: number;
  /** The draws of the scene pass by object, labelled by the path of names from the scene. */
  byObject: Map<string, number>;
  /** The Face_Design additions that the scene pass drew (task 66.3; `featuresOf`). */
  features: Set<Feature>;
  /** The Rack_Cores among the drawn instances of the Rack boxes (Req 38.3). */
  rackCores: number;
}

/** The additions of 2026-12-03 whose draws task 66.3 checks. */
const FEATURES = [
  "Power_Button",
  "Kind_Tag",
  "Type_Accent",
  "Rack_Core",
  "Free_Rack_Position",
] as const;
type Feature = (typeof FEATURES)[number];

const RACK_CORE_LINEAR = srgbHexToLinear(HALL_COLOURS.rackCore);

/** The instances of `mesh` whose colour is the Rack_Core's. */
function rackCoreCount(mesh: InstancedMesh): number {
  const colours = mesh.instanceColor?.array;
  if (colours === undefined) return 0;
  let n = 0;
  for (let i = 0; i < mesh.count; i++) {
    if (RACK_CORE_LINEAR.every((c, j) => Math.abs((colours[i * 3 + j] ?? -1) - c) < 1e-5)) n++;
  }
  return n;
}

/** Whether a drawn plate instance of `mesh` carries a Type_Accent rectangle that is not empty. */
function drawsAccent(mesh: InstancedMesh): boolean {
  const rects = mesh.geometry.getAttribute(ACCENT_RECT_ATTRIBUTE)?.array;
  if (rects === undefined) return false;
  for (let i = 0; i < mesh.count; i++) {
    const u0 = rects[i * 4] ?? 0;
    const u1 = rects[i * 4 + 2] ?? 0;
    if (u1 > u0) return true;
  }
  return false;
}

/** The feature of task 66.3 that a drawn object shows, by the names of the layers' meshes. */
function featureOf(object: Object3D): Feature | undefined {
  if (!(object instanceof InstancedMesh) || object.count === 0) return undefined;
  const name = object.name;
  if (name.startsWith("power-button-")) return "Power_Button";
  if (name.startsWith("kind-tag ")) return "Kind_Tag";
  if (name.startsWith("face-plates ")) return drawsAccent(object) ? "Type_Accent" : undefined;
  if (name === "rack-boxes") return rackCoreCount(object) > 0 ? "Rack_Core" : undefined;
  if (name === "decoration-free-rack-outlines") return "Free_Rack_Position";
  return undefined;
}

const frames: FrameCount[] = [];
const hooked = new WeakSet<Object3D>();
let current: Map<string, number> | null = null;
let currentFeatures = new Set<Feature>();
let currentRackCores = 0;

function materialName(material: Material | Material[]): string {
  const one = Array.isArray(material) ? material[0] : material;
  return one === undefined ? "none" : one.name || one.type;
}

/**
 * The path from the scene to the object, each step as its name or type and its index among its
 * siblings, and the object's material: the same object in both halls where the scene graph has
 * the same shape.
 */
function labelOf(object: Object3D): string {
  let top: Object3D = object;
  while (top.parent !== null && top.parent.parent !== null) top = top.parent;
  const layer = top.parent === null ? -1 : top.parent.children.indexOf(top);
  const material = (object as { material?: Material | Material[] }).material;
  const one = Array.isArray(material) ? material[0] : material;
  const parts: string[] = [`layer ${layer}`, object.name || object.type];
  if (one !== undefined) {
    parts.push(materialName(one));
    const uniforms = (one as { uniforms?: Record<string, { value: unknown }> }).uniforms ?? {};
    for (const [name, { value }] of Object.entries(uniforms).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const v = value as { isColor?: boolean; isTexture?: boolean; getHexString?: () => string };
      if (v?.isColor === true) parts.push(`${name}=#${v.getHexString?.()}`);
      else if (v?.isTexture === true) parts.push(`${name}=texture`);
    }
    const colour = (one as { color?: { getHexString(): string } }).color;
    if (colour !== undefined) parts.push(`color=#${colour.getHexString()}`);
  }
  const geometry = (object as { geometry?: BufferGeometry }).geometry;
  if (geometry !== undefined) {
    parts.push(
      `${Object.keys(geometry.attributes).sort().join(",")}:${geometry.index?.count ?? geometry.attributes.position?.count ?? 0}`,
    );
  }
  return parts.join(" ");
}

/** The `info.render.calls` at the start of each object's draw. */
const callsBefore = new WeakMap<Object3D, number>();

/** Counts the draw calls of each object of `scene` into the current frame. */
function hookScene(scene: Scene): void {
  scene.traverse((object) => {
    // The scene's own hooks are those of `installCounter`.
    if (object === scene || hooked.has(object)) return;
    hooked.add(object);
    const before = object.onBeforeRender;
    object.onBeforeRender = function (renderer, ...rest) {
      callsBefore.set(object, renderer.info.render.calls);
      before.call(this, renderer, ...rest);
    };
    const after = object.onAfterRender;
    object.onAfterRender = function (renderer, ...rest) {
      const calls = renderer.info.render.calls - (callsBefore.get(object) ?? 0);
      if (current !== null && calls > 0) {
        const label = labelOf(object);
        current.set(label, (current.get(label) ?? 0) + calls);
        const feature = featureOf(object);
        if (feature !== undefined) currentFeatures.add(feature);
        if (feature === "Rack_Core") currentRackCores = rackCoreCount(object as InstancedMesh);
      }
      after.call(this, renderer, ...rest);
    };
  });
}

/**
 * Hooks every Scene's `onBeforeRender` and `onAfterRender`, which `WebGLRenderer.render` calls
 * with the renderer itself; `render` is an own property of each renderer, so it cannot be wrapped
 * on the prototype. `onBeforeRender` runs before `render` checks `info.autoReset`.
 */
function installCounter(): void {
  // A Scene's `onBeforeRender` gets the render target as its fourth argument, not the geometry
  // that the Object3D type names.
  const hooks = Scene.prototype as unknown as {
    onBeforeRender: (
      this: Scene,
      renderer: WebGLRenderer,
      scene: Scene,
      camera: Camera,
      target: WebGLRenderTarget | null,
    ) => void;
    onAfterRender: (this: Scene, renderer: WebGLRenderer) => void;
  };
  hooks.onBeforeRender = function (
    this: Scene,
    renderer: WebGLRenderer,
    _scene: Scene,
    _camera: Camera,
    target: WebGLRenderTarget | null,
  ) {
    renderer.info.autoReset = false;
    // The scene pass draws into the render target; the copy pass draws to the canvas.
    if (target === null) return;
    renderer.info.reset();
    current = new Map();
    currentFeatures = new Set();
    currentRackCores = 0;
    hookScene(this);
  };
  hooks.onAfterRender = function (this: Scene, renderer: WebGLRenderer) {
    if (renderer.getRenderTarget() !== null) return;
    frames.push({
      calls: renderer.info.render.calls,
      byObject: current ?? new Map(),
      features: currentFeatures,
      rackCores: currentRackCores,
    });
    current = null;
  };
}

function removeCounter(): void {
  delete (Scene.prototype as Partial<Scene>).onBeforeRender;
  delete (Scene.prototype as Partial<Scene>).onAfterRender;
}

// ---- The page -----------------------------------------------------------------------------------

function memoryStorage(): SettingsStorage {
  const items = new Map<string, string>();
  return {
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => {
      items.set(name, value);
    },
    removeItem: (name) => {
      items.delete(name);
    },
  };
}

/** The `<style>` and the body elements of `index.html`, added to this page. */
function indexPage(): { elements: BootstrapElements; remove: () => void } {
  const source = new DOMParser().parseFromString(INDEX_HTML, "text/html");
  const style = document.createElement("style");
  style.textContent = [...source.head.querySelectorAll("style")]
    .map((s) => s.textContent)
    .join("\n");
  document.head.append(style);
  const nodes = [...source.body.children]
    .filter((node) => node.tagName !== "SCRIPT" && node.tagName !== "NOSCRIPT")
    .map((node) => document.importNode(node, true));
  document.body.append(...nodes);
  const byId = <E extends HTMLElement>(id: string, type: new () => E): E => {
    const found = document.getElementById(id);
    if (!(found instanceof type)) throw new Error(`index.html has no #${id}.`);
    return found;
  };
  return {
    elements: {
      hallRegion: byId("hall-view", HTMLElement),
      canvas: byId("hall-canvas", HTMLCanvasElement),
      panelHost: byId("hall-panel", HTMLElement),
      overlayHost: byId("overlay-root", HTMLElement),
    },
    remove: () => {
      for (const node of nodes) node.remove();
      style.remove();
    },
  };
}

const ack = (dataHalls: string[]) => JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls });

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

async function settle(): Promise<void> {
  await act(async () => {
    await flush();
  });
  await nextFrame();
  await nextFrame();
}

interface Running {
  client: RackwalkClient;
  remove: () => void;
}

/** Starts a client on the page with `data` open as `LAB_HALL`. */
async function startClient(data: Hall): Promise<Running> {
  const page = indexPage();
  const info = sessionInfo({ role: "Member" });
  const sockets = fakeWebSocketCtor();
  const list: DataHallListResponse = {
    dataHalls: [
      {
        id: LAB_HALL,
        regionName: "region-1",
        connectionId: LAB,
        connectionName: "Lab",
        health: "Critical",
      },
    ],
    extensions: DECLARATIONS,
  };
  const transport = fakeFetch((url) => {
    const answer = sessionRouteResponse(url, info);
    if (answer !== undefined) return answer;
    if (url.pathname === HALL_DATA_ROUTES.dataHallList) return { status: 200, body: list };
    if (url.pathname === layoutAndStatePath(LAB_HALL)) return { status: 200, body: data.response };
    return { status: 404 };
  });
  const deps: BootstrapDeps = {
    document,
    elements: page.elements,
    baseUrl: window.location.origin,
    fetch: transport.fetch,
    WebSocket: sockets.Ctor,
    storage: memoryStorage(),
    offerStorage: null,
    createRenderer: threeRenderer("system-ui, sans-serif"),
    logger: { warn: () => {} },
    timers: {
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
    },
    now: () => 2_000,
    random: () => 0,
    navigationClock: browserNavigationClock(),
    prefersReducedMotion: () => true,
    history: { replaceState: () => {} },
    clipboard: { writeText: () => Promise.resolve() },
    observeResize: (target, onResize) => {
      const observer = new ResizeObserver(() => onResize());
      observer.observe(target);
      return () => observer.disconnect();
    },
    ...accessDeps(info),
  };
  let result: ReturnType<typeof bootstrap> | undefined;
  act(() => {
    result = bootstrap(deps);
  });
  if (result?.kind !== "started") throw new Error(`The client did not start: ${result?.kind}.`);
  const client = result.client;
  const socket = sockets.sockets[0];
  if (socket === undefined) throw new Error("No State_Sync socket was opened.");
  socket.fireOpen();
  await act(async () => {
    socket.fireMessage(ack([]));
    await flush();
  });
  act(() => {
    client.store.openDataHall(LAB_HALL);
  });
  await act(async () => {
    socket.fireMessage(ack([LAB_HALL]));
    await flush();
  });
  if (client.store.displayed.peek()?.dataHallId !== LAB_HALL) throw new Error("No hall loaded.");
  act(() => {
    client.navigation.beginLook();
    client.navigation.endLook();
    client.store.setViewLayer("Network", true);
    client.store.selectItem(data.firstHost);
  });
  await settle();
  return {
    client,
    remove: () => {
      act(() => client.dispose());
      page.remove();
    },
  };
}

/** Runs `move`, waits for the frames it causes to settle, and returns the last drawn frame. */
async function frameAfter(move: () => boolean): Promise<FrameCount> {
  const before = frames.length;
  let moved = false;
  act(() => {
    moved = move();
  });
  if (!moved) throw new Error("The camera did not move.");
  await settle();
  const giveUpAt = performance.now() + 5_000;
  while (frames.length === before) {
    if (performance.now() > giveUpAt) throw new Error("No frame was drawn after the move.");
    await nextFrame();
  }
  for (let i = 0; i < 5; i++) await nextFrame();
  const last = frames.at(-1);
  if (last === undefined) throw new Error("No frame was drawn.");
  return last;
}

const POSES = ["front", "rear", "overhead"] as const;
type PoseName = (typeof POSES)[number];

/** The draw calls of a frame at each pose of the file header, in `data`. */
async function measure(data: Hall): Promise<Record<PoseName, FrameCount>> {
  const running = await startClient(data);
  try {
    const nav = running.client.navigation;
    const front = await frameAfter(() => nav.placeAt(frontPose(data)));
    const rear = await frameAfter(() => nav.faceRearPanel(data.firstHost));
    const overhead = await frameAfter(() => nav.toggleOverheadView());
    return { front, rear, overhead };
  } finally {
    running.remove();
  }
}

/** The objects whose draw count differs between the frames, with both counts. */
function differences(small: FrameCount, large: FrameCount): string[] {
  const labels = new Set([...small.byObject.keys(), ...large.byObject.keys()]);
  return [...labels]
    .filter((label) => small.byObject.get(label) !== large.byObject.get(label))
    .sort()
    .map(
      (label) =>
        `${label}: small ${small.byObject.get(label) ?? 0}, large ${large.byObject.get(label) ?? 0}`,
    );
}

function breakdown(frame: FrameCount): string {
  return [...frame.byObject.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, n]) => `  ${n} × ${label}`)
    .join("\n");
}

// ---- The check ----------------------------------------------------------------------------------

const SMALL = hall(4, 1);
const LARGE = hall(8, 2);

/**
 * In the outer aisle, 2.4 m in front of the middle of the first block of the first Row, facing
 * it: the Front_Panels of all six Racks of the block are in view, with the first Host_Server and
 * its Association_Highlights. The first Row stands on the near side of the one zone block, with
 * its inner end at the cross aisle (Requirement 11), so its first Rack lies 3.6 m further from
 * the cross aisle in the large hall than in the small one; the pose is therefore taken from the
 * geometry of each hall, and faces the same block in both.
 */
function frontPose(data: Hall): Pose {
  const geometry = placeHall(fromLayoutAndState(data.response).layout, {
    racksPerRow: data.response.racksPerRow,
  });
  const first = geometry.racks.get(data.response.dataHall.rows[0]?.racks[0]?.id as RackId);
  if (first === undefined) throw new Error("The first Rack was not placed.");
  const face = first.frontFace;
  const middleX = first.footprint.minX + 3 * (first.footprint.maxX - first.footprint.minX);
  return {
    position: vec3(middleX, EYE_HEIGHT, face.center.z + face.normal.z * 2.4),
    heading: face.normal.z < 0 ? 0 : Math.PI,
    pitch: -0.1,
  };
}
/**
 * The zoned halls of task 46.2 (Requirement 27, criterion 5): two Rows per zone block, one block
 * of six Racks per Row, and the last zone block the Regional_Block (Rows without an
 * Availability_Zone). The small hall holds az-1 and the Regional_Block, 2 zone blocks of 4 Rows;
 * the large one az-1 to az-7 and the Regional_Block, 8 zone blocks of 16 Rows. Each zone block
 * adds its Block_Marks (the outline strips, the floor name, and the Rack-top texts), which stay
 * one instanced mesh and two text batches whatever the number of blocks.
 */
const ROWS_PER_ZONE = 2;
function zonedHall(zoneBlocks: number): Hall {
  return hall(zoneBlocks * ROWS_PER_ZONE, 1, (r) => {
    const zone = Math.floor(r / ROWS_PER_ZONE);
    return zone === zoneBlocks - 1 ? null : `az-${zone + 1}`;
  });
}
const ZONED_SMALL = zonedHall(2);
const ZONED_LARGE = zonedHall(8);

let small: Record<PoseName, FrameCount>;
let large: Record<PoseName, FrameCount>;
let zonedSmall: Record<PoseName, FrameCount>;
let zonedLarge: Record<PoseName, FrameCount>;

beforeAll(async () => {
  installCounter();
  small = await measure(SMALL);
  large = await measure(LARGE);
  zonedSmall = await measure(ZONED_SMALL);
  zonedLarge = await measure(ZONED_LARGE);
}, 120_000);

afterAll(() => {
  removeCounter();
});

describe("the draw calls per frame (Req 27.5)", () => {
  it("builds a large hall of four times the Racks, Equipment, Components, and Links", () => {
    const { racks, equipment, components, links } = SMALL.counts;
    expect(LARGE.counts).toEqual({
      racks: racks * 4,
      equipment: equipment * 4,
      components: components * 4,
      links: links * 4,
    });
  });

  it.each(POSES)("draws the same number in both halls, at most 200 (%s)", (pose) => {
    const s = small[pose];
    const l = large[pose];
    console.log(
      `Draw calls at ${pose}: small ${s.calls}, large ${l.calls} ` +
        `(${JSON.stringify(SMALL.counts)} against ${JSON.stringify(LARGE.counts)})\n` +
        `Large hall, by object:\n${breakdown(l)}`,
    );
    expect(differences(s, l)).toEqual([]);
    expect(l.calls).toBe(s.calls);
    expect(l.calls).toBeLessThanOrEqual(MAX_DRAW_CALLS);
  });
});

describe("the draw calls per frame with zone blocks (Req 27.5; task 46.2)", () => {
  it("builds a zoned hall of four times the zone blocks, Rows, Racks, and Links", () => {
    const zones = (data: Hall) =>
      new Set(data.response.dataHall.rows.map((row) => row.availabilityZone)).size;
    expect(zones(ZONED_LARGE)).toBe(zones(ZONED_SMALL) * 4);
    expect(ZONED_LARGE.response.dataHall.rows.length).toBe(
      ZONED_SMALL.response.dataHall.rows.length * 4,
    );
    const { racks, equipment, components, links } = ZONED_SMALL.counts;
    expect(ZONED_LARGE.counts).toEqual({
      racks: racks * 4,
      equipment: equipment * 4,
      components: components * 4,
      links: links * 4,
    });
  });

  it.each(POSES)("draws the same number in both zoned halls, at most 200 (%s)", (pose) => {
    const s = zonedSmall[pose];
    const l = zonedLarge[pose];
    console.log(
      `Zoned draw calls at ${pose}: small ${s.calls}, large ${l.calls}\n` +
        `Large zoned hall, by object:\n${breakdown(l)}`,
    );
    expect(differences(s, l)).toEqual([]);
    expect(l.calls).toBe(s.calls);
    expect(l.calls).toBeLessThanOrEqual(MAX_DRAW_CALLS);
  });
});

describe("the draw calls per frame with the Face_Designs (Req 27.5, 29.14, 38.3; task 66.3)", () => {
  /** The features drawn in any pose of `measured`. */
  const drawn = (measured: Record<PoseName, FrameCount>) =>
    [...new Set(POSES.flatMap((pose) => [...measured[pose].features]))].sort();

  it("lays the VM_Racks out at 30 Rack_Slots", () => {
    const vmRacks = SMALL.response.dataHall.rows
      .flatMap((row) => row.racks)
      .filter((rack) => rack.rackKind === COMPUTE_KINDS.vmRack);
    expect(vmRacks.length).toBeGreaterThan(0);
    for (const rack of vmRacks) expect(rack.slotCount).toBe(VM_SLOTS_PER_RACK);
  });

  it("draws the Power_Buttons, Kind_Tags, Type_Accents, Rack_Cores, and Free_Rack_Position outlines in both halls", () => {
    const all = [...FEATURES].sort();
    expect(drawn(small)).toEqual(all);
    expect(drawn(large)).toEqual(all);
    // The Power_Buttons, the Kind_Tags, and the Type_Accents of the faces facing the camera.
    for (const measured of [small, large]) {
      for (const feature of ["Power_Button", "Kind_Tag", "Type_Accent"] as const) {
        expect(measured.front.features.has(feature)).toBe(true);
      }
    }
  });

  it("draws every Rack_Core within the Rack boxes, so no Rack_Core adds a draw call (Req 38.3)", () => {
    for (const [data, measured] of [
      [SMALL, small],
      [LARGE, large],
    ] as const) {
      for (const pose of POSES) {
        expect(measured[pose].rackCores).toBe(data.counts.racks);
        const rackBoxCalls = [...measured[pose].byObject]
          .filter(([label]) => label.includes(" rack-boxes "))
          .reduce((n, [, calls]) => n + calls, 0);
        expect(rackBoxCalls).toBe(1);
      }
    }
  });

  it.each(POSES)("keeps the same number of draw calls with them, at most 200 (%s)", (pose) => {
    expect(differences(small[pose], large[pose])).toEqual([]);
    expect(large[pose].calls).toBe(small[pose].calls);
    expect(large[pose].calls).toBeLessThanOrEqual(MAX_DRAW_CALLS);
  });
});
