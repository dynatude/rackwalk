import {
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
  type LinkKey,
  type RackId,
  type RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { cameraAt } from "../../test/support/arb/geometry.js";
import {
  fixedComponent,
  fixedHall,
  fixedHallResponse,
  fixedLink,
} from "../../test/support/fixed-hall.js";
import { componentPosition } from "../geometry/component-position.js";
import { routeLink } from "../geometry/link-route.js";
import { placeHall } from "../geometry/place-hall.js";
import { vec3 } from "../geometry/vec.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  drawnEquipment,
  drawnItems,
  effectiveDrawDistance,
  faceIndicators,
  type RenderSettings,
  renderSettings,
  visibleComponents,
  visibleLinks,
} from "./draw-set.js";

const kind = (name: string) => name as KindName;
const e1 = "c1:host-1" as EntityKey;
const e2 = "c1:host-2" as EntityKey;
const vm = "c1:vm-1" as EntityKey;
const front1 = "c1:port-f1" as ComponentKey;
const rear1 = "c1:port-r1" as ComponentKey;
const front2 = "c1:port-f2" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;

const NET = "net";

/** An Extension that declares the fixed hall's `Port` and `Cable` kinds, with or without a View_Layer. */
function netDeclaration(viewLayer: string | undefined): ExtensionDeclarationPublic {
  return {
    name: NET,
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [
      {
        name: kind("Port"),
        panelFace: "front",
        countsTowardEquipment: true,
        appearanceId: "port",
        fields: [],
        features: [],
      },
    ],
    linkKinds: [
      {
        name: kind("Cable"),
        route: "overhead-trays",
        appearanceId: "cable",
        fields: [],
        features: [],
      },
    ],
    associationKinds: [],
    ...(viewLayer === undefined ? {} : { viewLayer }),
    operations: [],
  };
}

const WITH_LAYER = [netDeclaration("Network")];

function settings(overrides: Partial<RenderSettings> = {}): RenderSettings {
  return {
    effectiveDrawDistance: 10,
    layersOn: new Set([NET]),
    reducedDetail: false,
    declarations: WITH_LAYER,
    ...overrides,
  };
}

/**
 * Two Rows of one Rack each, with the default 3.0 m aisles: Row 1 on the near side of the block,
 * ending at the cross aisle (Rack x 15.0 to 15.6, z 3.0 to 4.2), Row 2 on the far side, starting
 * at the cross aisle (Rack x 18.0 to 18.6). Both face -z, so their
 * front faces lie at z = 3.0 and their rear faces at z = 4.2. Rack 1 holds a Host in slot 16 and
 * a VM_Server in slot 17, and Rack 2 a Host in slot 16, so the Equipment lies at y 1.5 to 1.7,
 * in the view of a camera at eye height a few metres from a face.
 */
function hall() {
  const response = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-1",
            position: 1,
            slotCount: 20,
            placements: [
              [e1, 16, 1],
              [vm, 17, 1],
            ],
          },
        ],
      },
      {
        id: "row-2",
        racks: [{ id: "rack-2", position: 1, slotCount: 20, placements: [[e2, 16, 1]] }],
      },
    ],
    {
      components: [
        fixedComponent(front1, e1, "front"),
        fixedComponent(rear1, e1, "rear"),
        fixedComponent(front2, e2, "front"),
      ],
      links: [fixedLink(cable, front1, front2)],
    },
  );
  const placement = response.dataHall.rows[0]?.racks[0]?.placements[1];
  if (placement !== undefined) placement.equipmentKind = COMPUTE_KINDS.vmServer;
  const state = fromLayoutAndState(response);
  return { state, geometry: placeHall(state.layout) };
}

/** The x of a point `dx` along x from the centre of Rack 1's front face. */
function fromRack1(geometry: ReturnType<typeof hall>["geometry"], dx: number): number {
  const rack = geometry.racks.get("rack-1" as RackId);
  if (rack === undefined) throw new Error("rack-1 is not placed");
  return rack.frontFace.center.x + dx;
}

/** In Row 1's front aisle (z 0 to 3.0), 1.8 m to the -x side of Rack 1, facing its front faces. */
function frontOfRow1(geometry: ReturnType<typeof hall>["geometry"]): ReturnType<typeof cameraAt> {
  return cameraAt(vec3(fromRack1(geometry, -1.8), 1.6, 0.2), 0);
}

/**
 * At the centre of Row 1's rear aisle, in line with Rack 1, facing its rear faces; derived from
 * the geometry so that it follows the aisle width.
 */
function rearOfRow1(geometry: ReturnType<typeof hall>["geometry"]): ReturnType<typeof cameraAt> {
  const row = geometry.rows.get("row-1" as RowId);
  const rack = geometry.racks.get("rack-1" as RackId);
  if (row === undefined || rack === undefined) throw new Error("row-1 or rack-1 is not placed");
  const aisle = row.rearAisle.rect;
  expect(rack.facing).toBe(-1);
  return cameraAt(vec3(rack.rearFace.center.x, 1.6, (aisle.minZ + aisle.maxZ) / 2), Math.PI);
}

describe("effectiveDrawDistance", () => {
  it("is the stored distance, or at most 4 m while the Reduced_Detail_Mode is on", () => {
    expect(effectiveDrawDistance({ componentDrawDistance: 10, reducedDetailMode: false })).toBe(10);
    expect(effectiveDrawDistance({ componentDrawDistance: 10, reducedDetailMode: true })).toBe(4);
    expect(effectiveDrawDistance({ componentDrawDistance: 3, reducedDetailMode: true })).toBe(3);
  });

  it("builds the frame settings without changing the stored ones", () => {
    const stored = { componentDrawDistance: 25, reducedDetailMode: true };
    const built = renderSettings(stored, new Set([NET]), WITH_LAYER);
    expect(built).toEqual({
      effectiveDrawDistance: 4,
      layersOn: new Set([NET]),
      reducedDetail: true,
      declarations: WITH_LAYER,
    });
    expect(stored.componentDrawDistance).toBe(25);
  });
});

describe("visibleComponents", () => {
  it("draws the Components on the faces turned toward the camera only", () => {
    const { state, geometry } = hall();
    expect(visibleComponents(state, geometry, frontOfRow1(geometry), settings())).toEqual([front1]);
    expect(visibleComponents(state, geometry, rearOfRow1(geometry), settings())).toEqual([rear1]);
  });

  it("draws nothing behind the camera", () => {
    const { state, geometry } = hall();
    const away = cameraAt(vec3(fromRack1(geometry, -1.8), 1.6, 0.2), Math.PI);
    expect(visibleComponents(state, geometry, away, settings())).toEqual([]);
  });

  it("applies the effective Component_Draw_Distance exactly", () => {
    const { state, geometry } = hall();
    const position = componentPosition(geometry, state, front1);
    if (position === undefined) throw new Error("no position");
    const x = fromRack1(geometry, -1.8);
    const camera = cameraAt(vec3(x, 1.6, -5), 0);
    const distance = Math.hypot(x - position.x, 1.6 - position.y, -5 - position.z);
    // Both front Components lie within 10 m; Rack 2's lies 3 m farther to the side than front1.
    expect(visibleComponents(state, geometry, camera, settings())).toEqual([front1, front2]);
    expect(
      visibleComponents(state, geometry, camera, settings({ effectiveDrawDistance: distance })),
    ).toEqual([front1]);
    expect(
      visibleComponents(
        state,
        geometry,
        camera,
        settings({ effectiveDrawDistance: distance - 1e-9 }),
      ),
    ).toEqual([]);
    const reduced = renderSettings(
      { componentDrawDistance: 10, reducedDetailMode: true },
      new Set([NET]),
      WITH_LAYER,
    );
    expect(visibleComponents(state, geometry, camera, reduced)).toEqual([]);
  });

  it("omits the Components of a View_Layer that is off", () => {
    const { state, geometry } = hall();
    expect(
      visibleComponents(state, geometry, frontOfRow1(geometry), settings({ layersOn: new Set() })),
    ).toEqual([]);
  });

  it("always draws the kinds of an Extension without a View_Layer, and kinds no declaration names", () => {
    const { state, geometry } = hall();
    const off = new Set<string>();
    for (const declarations of [[netDeclaration(undefined)], []]) {
      expect(
        visibleComponents(
          state,
          geometry,
          frontOfRow1(geometry),
          settings({ layersOn: off, declarations }),
        ),
      ).toEqual([front1]);
    }
  });
});

describe("visibleLinks", () => {
  it("draws a Link at any distance while its route is in view", () => {
    const { state, geometry } = hall();
    const far = cameraAt(vec3(3, 1.6, -100), 0);
    expect(visibleLinks(state, geometry, far, settings())).toEqual([cable]);
    expect(visibleComponents(state, geometry, far, settings())).toEqual([]);
  });

  it("omits a Link whose route is out of view or whose View_Layer is off", () => {
    const { state, geometry } = hall();
    const away = cameraAt(vec3(3, 1.6, -100), Math.PI);
    expect(visibleLinks(state, geometry, away, settings())).toEqual([]);
    const far = cameraAt(vec3(3, 1.6, -100), 0);
    expect(visibleLinks(state, geometry, far, settings({ layersOn: new Set() }))).toEqual([]);
  });

  it("gives picking the drawn Components and the routes of the drawn Links", () => {
    const { state, geometry } = hall();
    const drawn = drawnItems(state, geometry, frontOfRow1(geometry), settings());
    const link = state.links.get(cable);
    if (link === undefined) throw new Error("no link");
    expect([...drawn.components]).toEqual([front1]);
    expect(drawn.links.get(cable)).toEqual(
      routeLink(geometry, state, link, { route: "overhead-trays" }),
    );
  });
});

describe("drawnEquipment and faceIndicators", () => {
  it("draws Equipment whatever View_Layers are on, and nothing behind the camera", () => {
    const { state, geometry } = hall();
    expect(drawnEquipment(state, geometry, frontOfRow1(geometry))).toEqual([e1, vm]);
    const away = cameraAt(vec3(fromRack1(geometry, -1.8), 1.6, 0.2), Math.PI);
    expect(drawnEquipment(state, geometry, away)).toEqual([]);
  });

  it("draws the Status_LED of the faces turned toward the camera, and the VM_Marker with it", () => {
    const { state, geometry } = hall();
    expect(faceIndicators(state, geometry, frontOfRow1(geometry))).toEqual([
      { entityKey: e1, face: "front", statusLed: true, vmMarker: false },
      { entityKey: e1, face: "rear", statusLed: false, vmMarker: false },
      { entityKey: vm, face: "front", statusLed: true, vmMarker: true },
      { entityKey: vm, face: "rear", statusLed: false, vmMarker: false },
    ]);
    const rearVm = faceIndicators(state, geometry, rearOfRow1(geometry)).filter(
      (f) => f.entityKey === vm,
    );
    expect(rearVm).toEqual([
      { entityKey: vm, face: "front", statusLed: false, vmMarker: false },
      { entityKey: vm, face: "rear", statusLed: true, vmMarker: true },
    ]);
  });

  it("draws the Status_LED and the VM_Marker at a distance beyond the Component_Draw_Distance", () => {
    const { state, geometry } = hall();
    const far = cameraAt(vec3(fromRack1(geometry, -1.8), 1.6, -60), 0);
    const vmFront = faceIndicators(state, geometry, far).find(
      (f) => f.entityKey === vm && f.face === "front",
    );
    expect(vmFront).toEqual({ entityKey: vm, face: "front", statusLed: true, vmMarker: true });
  });
});

describe("the Network View_Layer", () => {
  const NETWORK = "Network";
  const host = "c1:host-n" as EntityKey;
  const vmN = "c1:vm-n" as EntityKey;
  const sw = "c1:switch-n" as EntityKey;
  const hostPort = "c1:host-n-eth0" as ComponentKey;
  const vif = "c1:vm-n-nic0" as ComponentKey;
  const swPort = "c1:switch-n-p1" as ComponentKey;
  const netCable = "c1:cable-n" as LinkKey;
  const SWITCH_EQUIPMENT = kind("Switch_Equipment");

  /** The Compute declaration (no View_Layer) and a Network declaration with the View_Layer "Network". */
  const DECLARATIONS: ExtensionDeclarationPublic[] = [
    {
      name: "Compute",
      entityKinds: [],
      equipmentKinds: [
        { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
        { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: "compute-vm-server" },
      ],
      rackKinds: [],
      componentKinds: [],
      linkKinds: [],
      associationKinds: [],
      operations: [],
    },
    {
      name: NETWORK,
      entityKinds: [],
      equipmentKinds: [{ name: SWITCH_EQUIPMENT, height: 1, appearanceId: "network-switch" }],
      rackKinds: [{ name: kind("Network_Rack"), overviewAppearanceId: "network-rack" }],
      componentKinds: [
        {
          name: kind("Network_Port"),
          panelFace: "rear",
          countsTowardEquipment: true,
          appearanceId: "network-port",
          fields: [],
          features: [],
        },
        {
          name: kind("Virtual_Interface"),
          panelFace: "rear",
          countsTowardEquipment: true,
          appearanceId: "virtual-interface",
          fields: [],
          features: [],
        },
      ],
      linkKinds: [
        {
          name: kind("Network_Cable"),
          route: "overhead-trays",
          appearanceId: "network-cable",
          fields: [],
          features: [],
        },
      ],
      associationKinds: [],
      viewLayer: NETWORK,
      operations: [],
    },
  ];

  /**
   * One Row of a Host_Rack, a VM_Rack, and a Network_Rack, side by side; each Equipment item has a
   * rear network Component, and a Network_Cable joins the Host's port to the Switch's port.
   */
  function networkHall() {
    const rack = (
      id: string,
      position: number,
      entityKey: EntityKey,
      rackKind: KindName,
      equipmentKind: KindName,
    ) => ({
      id,
      position,
      slotCount: 20,
      placements: [[entityKey, 16, 1]] as const,
      rackKind,
      equipmentKind,
    });
    return fixedHall(
      [
        {
          id: "row-1",
          racks: [
            rack("rack-h", 1, host, COMPUTE_KINDS.hostRack, COMPUTE_KINDS.hostServer),
            rack("rack-v", 2, vmN, COMPUTE_KINDS.vmRack, COMPUTE_KINDS.vmServer),
            rack("rack-n", 3, sw, kind("Network_Rack"), SWITCH_EQUIPMENT),
          ],
        },
      ],
      {
        components: [
          { ...fixedComponent(hostPort, host, "rear"), kind: kind("Network_Port") },
          { ...fixedComponent(vif, vmN, "rear"), kind: kind("Virtual_Interface") },
          { ...fixedComponent(swPort, sw, "rear"), kind: kind("Network_Port") },
        ],
        links: [{ ...fixedLink(netCable, hostPort, swPort), kind: kind("Network_Cable") }],
      },
    );
  }

  /** In the Row's rear aisle, in line with the VM_Rack, facing the rear faces of all three Racks. */
  function rearOfRow(geometry: ReturnType<typeof networkHall>["geometry"]) {
    const row = geometry.rows.get("row-1" as RowId);
    const middle = geometry.racks.get("rack-v" as RackId);
    if (row === undefined || middle === undefined) throw new Error("row-1 or rack-v is not placed");
    const aisle = row.rearAisle.rect;
    expect(middle.facing).toBe(-1);
    return cameraAt(vec3(middle.rearFace.center.x, 1.6, (aisle.minZ + aisle.maxZ) / 2), Math.PI);
  }

  const networkSettings = (layersOn: ReadonlySet<string>): RenderSettings => ({
    effectiveDrawDistance: 10,
    layersOn,
    reducedDetail: false,
    declarations: DECLARATIONS,
  });

  it("draws the network Components and Links while the View_Layer is on (Req 10.1)", () => {
    const { state, geometry } = networkHall();
    const camera = rearOfRow(geometry);
    const drawn = drawnItems(state, geometry, camera, networkSettings(new Set([NETWORK])));
    expect([...drawn.components].sort()).toEqual([hostPort, swPort, vif].sort());
    expect([...drawn.links.keys()]).toEqual([netCable]);
  });

  it("with the View_Layer off, draws no network Component or Link and still draws the Switch_Equipment (Req 1.7)", () => {
    const { state, geometry } = networkHall();
    const camera = rearOfRow(geometry);
    const off = networkSettings(new Set());
    const drawn = drawnItems(state, geometry, camera, off);
    expect([...drawn.components]).toEqual([]);
    expect([...drawn.links.keys()]).toEqual([]);
    expect(visibleComponents(state, geometry, camera, off)).toEqual([]);
    expect(visibleLinks(state, geometry, camera, off)).toEqual([]);
    expect(geometry.equipment.get(sw)?.equipmentKind).toBe(SWITCH_EQUIPMENT);
    expect(drawnEquipment(state, geometry, camera, off)).toEqual([host, vmN, sw]);
    expect(
      faceIndicators(state, geometry, camera, off).find(
        (f) => f.entityKey === sw && f.face === "rear",
      ),
    ).toEqual({ entityKey: sw, face: "rear", statusLed: true, vmMarker: false });
  });
});
