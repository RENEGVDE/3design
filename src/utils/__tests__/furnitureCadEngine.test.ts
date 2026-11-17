import { describe, it, expect } from 'vitest';
import {
  createAssemblyFromTemplate,
  splitCompartmentNode,
  updateCompartmentNode,
  regenerateAssemblyParts,
  addManualPart,
  updateCadPart,
  duplicateCadPart,
  removeCadPart,
  computeAssemblyBom,
  createShapeGeometryMm,
  updateCompartmentRatios,
  mergeCompartmentNode,
  generateAssemblyCncHoles,
  buildAssemblyThreeGroup,
  assemblyToPanelCuttingList,
  detectAssemblyCollisions,
  detectPanelJoints,
  generatePanelDxf,
  generatePanelGCode,
  generatePanelBiesseCix,
  generatePanelHomagMpr,
  packPanelsIntoBoxes
} from '../furnitureCadEngine';

describe('furnitureCadEngine', () => {
  it('creates templates and preserves 18mm board thickness when resizing', () => {
    const asm = createAssemblyFromTemplate('base_cabinet', 'Corp Bază Test');
    expect(asm.parts.length).toBeGreaterThanOrEqual(6);

    const resized = regenerateAssemblyParts({ ...asm, widthMm: 900, heightMm: 860 });
    const leftSide = resized.parts.find((p) => p.name === 'Laterală Stânga');
    expect(leftSide?.dimensionsMm.thickness).toBe(18);
    expect(leftSide?.dimensionsMm.length).toBe(860 - 38 - 100);
  });

  it('supports recursive vertical & horizontal compartment splitting', () => {
    let asm = createAssemblyFromTemplate('wardrobe_hinged');
    const firstChildId = asm.rootNode.children![0].id;

    const nextRoot = splitCompartmentNode(asm.rootNode, firstChildId, 'horizontal', 2);
    const updatedRoot = updateCompartmentNode(nextRoot, nextRoot.children![0].children![0].id, {
      fill: 'drawers',
      drawersCount: 3
    });

    asm = regenerateAssemblyParts({ ...asm, rootNode: updatedRoot });
    const drawers = asm.parts.filter((p) => p.motion.type === 'drawer');
    expect(drawers).toHaveLength(3);
  });

  it('supports manual part add, resize, duplicate, and remove while preserving edits across regens', () => {
    let asm = createAssemblyFromTemplate('blank');
    expect(asm.parts).toHaveLength(0);

    const added = addManualPart(asm, 'horizontal');
    asm = added.assembly;
    expect(asm.parts).toHaveLength(1);

    asm = updateCadPart(asm, added.part.id, {
      name: 'Poliță Custom 950',
      dimensionsMm: { length: 950, width: 420, thickness: 22 }
    });
    expect(asm.parts[0].dimensionsMm.length).toBe(950);

    const dup = duplicateCadPart(asm, added.part.id);
    asm = dup.assembly;
    expect(asm.parts).toHaveLength(2);

    // Regenerating keeps manual parts intact
    asm = regenerateAssemblyParts({ ...asm, widthMm: 1200 });
    expect(asm.parts).toHaveLength(2);

    asm = removeCadPart(asm, dup.part!.id);
    expect(asm.parts).toHaveLength(1);
  });

  it('builds shaped 3D geometries (l_cut, chamfer, rounded, mansard_slope)', () => {
    const lDesk = createAssemblyFromTemplate('l_desk');
    const topPart = lDesk.parts.find((p) => p.shape === 'l_cut');
    expect(topPart).toBeDefined();

    const geo = createShapeGeometryMm(topPart!);
    expect(geo.boundingBox).not.toBeNull();
    expect(geo.attributes.position.count).toBeGreaterThan(12);
  });

  it('computes accurate BOM areas, edge banding meters, and hardware counts', () => {
    const chest = createAssemblyFromTemplate('chest_drawers');
    const bom = computeAssemblyBom(chest);
    expect(bom.totalParts).toBeGreaterThanOrEqual(8);
    expect(bom.carcassSqM).toBeGreaterThan(0);
    expect(bom.facadeSqM).toBeGreaterThan(0);
    expect(bom.edgeMeters).toBeGreaterThan(0);
    expect(bom.slidesCount).toBe(4);
    expect(bom.handlesCount).toBe(4);
  });

  it('supports asymmetric compartment ratios, merging splits, and joint-aware CNC drilling', () => {
    let asm = createAssemblyFromTemplate('wardrobe_hinged');
    asm = regenerateAssemblyParts({
      ...asm,
      rootNode: updateCompartmentRatios(asm.rootNode, asm.rootNode.id, [0.3, 0.7])
    });
    const cncRows = generateAssemblyCncHoles(asm);
    expect(cncRows.some((r) => r.diameterMm === 35)).toBe(true);
    expect(cncRows.some((r) => r.diameterMm === 5)).toBe(true);

    const mergedRoot = mergeCompartmentNode(asm.rootNode, asm.rootNode.id);
    expect(mergedRoot.splitAxis).toBeNull();
    expect(mergedRoot.children).toBeUndefined();
  });

  it('applies hinge-edge pivots, exploded view offsets, and preserves shape/edges in cutting list', () => {
    const asm = createAssemblyFromTemplate('base_cabinet');
    const normalGroup = buildAssemblyThreeGroup(asm, '#f4f4f2', 0);
    const explodedGroup = buildAssemblyThreeGroup(asm, '#f4f4f2', 1);

    const normalFront = normalGroup.children.find((c) => c.userData?.partRole === 'front') as any;
    const explodedFront = explodedGroup.children.find((c) => c.userData?.partRole === 'front') as any;
    expect(normalFront).toBeDefined();
    expect(explodedFront).toBeDefined();
    expect(explodedFront.position.z).toBeGreaterThan(normalFront.position.z);

    // Left-hinged door geometry should span [0, L] along X so pivot sits on left hinge edge
    const leftDoor = normalGroup.children.find((c) => {
      const p = asm.parts.find((pt) => pt.id === c.userData?.cadPartId);
      return p?.role === 'front' && p.motion.type === 'hinge_l';
    }) as any;
    if (leftDoor) {
      expect(leftDoor.geometry.boundingBox.min.x).toBeCloseTo(0, 3);
      expect(leftDoor.geometry.boundingBox.max.x).toBeGreaterThan(0.1);
    }

    const lDesk = createAssemblyFromTemplate('l_desk');
    const cutList = assemblyToPanelCuttingList(lDesk);
    const lPanel = cutList.find((row) => row.shape === 'l_cut');
    expect(lPanel).toBeDefined();
    expect(lPanel?.edges).toBeDefined();
  });

  it('computes raw cut sizes minus ABS edging, detects collisions, punches cutouts, and exports multi-layer DXF', () => {
    let asm = createAssemblyFromTemplate('base_cabinet');
    // Clean template should have 0 collisions
    expect(detectAssemblyCollisions(asm)).toHaveLength(0);

    // Raw cut size must deduct edge banding from finished dimensions
    const cutList = assemblyToPanelCuttingList(asm);
    const frontRow = cutList.find((r) => r.edges.left !== 'none' || r.edges.right !== 'none');
    expect(frontRow).toBeDefined();
    if (frontRow) {
      expect(frontRow.rawLengthMm).toBeLessThan(frontRow.lengthMm);
    }

    // Add a manual shelf with a circular cutout + back groove, then verify DXF & cutout geometry
    const added = addManualPart(asm, 'horizontal');
    asm = updateCadPart(added.assembly, added.part.id, {
      cutouts: [{ id: 'c1', shape: 'circle', xMm: 0, yMm: 0, widthMm: 60, heightMm: 60 }],
      groove: { edge: 'back', offsetMm: 18, widthMm: 4, depthMm: 8 }
    });
    const editedPart = asm.parts.find((p) => p.id === added.part.id)!;
    const geo = createShapeGeometryMm(editedPart);
    expect(geo.attributes.position.count).toBeGreaterThan(24);

    const holes = generateAssemblyCncHoles(asm);
    const dxf = generatePanelDxf(editedPart, holes);
    expect(dxf).toContain('SECTION');
    expect(dxf).toContain('CONTUR');
    expect(dxf).toContain('DECUPAJ');
    expect(dxf).toContain('CANAL_HDF');
    expect(dxf).toContain('EOF');

    // Duplicate manual part at identical position -> must trigger collision warning
    const dup = duplicateCadPart(asm, editedPart.id);
    const collisions = detectAssemblyCollisions(dup.assembly);
    expect(collisions.length).toBeGreaterThan(0);
  });

  it('generates 5-part drawer boxes, contact-detected dual face/edge joinery holes, and ISO G-Code', () => {
    const chest = createAssemblyFromTemplate('chest_drawers');
    expect(chest.parts.some((p) => p.name.startsWith('Lat. Stânga Sertar'))).toBe(true);
    expect(chest.parts.some((p) => p.name.startsWith('Spate Sertar'))).toBe(true);
    expect(chest.parts.some((p) => p.name.startsWith('Fund HDF Sertar'))).toBe(true);
    expect(detectAssemblyCollisions(chest)).toHaveLength(0);

    const joints = detectPanelJoints(chest);
    expect(joints.length).toBeGreaterThan(0);

    const minifixHoles = generateAssemblyCncHoles({ ...chest, joineryType: 'minifix_dowel' });
    expect(minifixHoles.some((h) => h.plane === 'edge' && h.diameterMm === 8)).toBe(true);
    expect(minifixHoles.some((h) => h.plane === 'face' && h.diameterMm === 15)).toBe(true);

    const confirmatHoles = generateAssemblyCncHoles({ ...chest, joineryType: 'confirmat' });
    expect(confirmatHoles.some((h) => h.plane === 'face' && h.diameterMm === 7)).toBe(true);
    expect(confirmatHoles.some((h) => h.plane === 'edge' && h.diameterMm === 5)).toBe(true);

    const leftSide = chest.parts.find((p) => p.name === 'Laterală Stânga')!;
    const gcode = generatePanelGCode(leftSide, minifixHoles);
    expect(gcode).toContain('G90 G21');
    expect(gcode).toContain('G81');
    expect(gcode).toContain('M30');
  });

  it('supports lockedSpanMm elasticity, overlapping sliding doors, curved panels, CIX/MPR CAM & flat-pack boxing', () => {
    let ward = createAssemblyFromTemplate('wardrobe_hinged');
    const children = [...ward.rootNode.children!];
    children[0] = { ...children[0], lockedSpanMm: 300, fill: 'door_left' };
    ward = regenerateAssemblyParts({
      ...ward,
      widthMm: 1400,
      rootNode: { ...ward.rootNode, children }
    });
    const leftDoor = ward.parts.find((p) => p.id.startsWith(children[0].id) && p.role === 'front');
    // Left door fits 300mm locked compartment regardless of overall width expansion
    expect(Math.round(leftDoor!.dimensionsMm.length)).toBeLessThan(340);

    // Overlapping sliding wardrobe
    const slideWard = createAssemblyFromTemplate('wardrobe_sliding');
    const slidingLeaves = slideWard.parts.filter((p) => p.motion.type === 'sliding');
    expect(slidingLeaves.length).toBeGreaterThanOrEqual(2);
    expect(slideWard.parts.some((p) => p.name.includes('Șină Superioară'))).toBe(true);

    // Curved panel geometry + pre-milling allowance
    const curvedAdded = addManualPart(ward, 'front');
    const curvedAsm = updateCadPart(curvedAdded.assembly, curvedAdded.part.id, {
      shape: 'curved_arc',
      shapeParams: { radiusMm: 350, arcAngleDeg: 90 },
      preMillMm: 0.5
    });
    const curvedPart = curvedAsm.parts.find((p) => p.id === curvedAdded.part.id)!;
    const curvedGeo = createShapeGeometryMm(curvedPart);
    expect(curvedGeo.attributes.position.count).toBeGreaterThan(24);

    // Biesse CIX & Homag MPR post-processors
    const holes = generateAssemblyCncHoles(ward);
    const leftSide = ward.parts.find((p) => p.name === 'Laterală Stânga')!;
    expect(generatePanelBiesseCix(leftSide, holes)).toContain('BEGIN MAINDATA');
    expect(generatePanelHomagMpr(leftSide, holes)).toContain('<100 \\WerkStck\\');

    // Flat-pack box packing under 25 kg limit
    const cutList = assemblyToPanelCuttingList(ward).map((c) => ({
      cabinet: ward.name,
      ...c
    }));
    const boxes = packPanelsIntoBoxes(cutList, 25);
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    expect(boxes.every((b) => b.weightKg <= 25 || b.items.length === 1)).toBe(true);
  });
});

