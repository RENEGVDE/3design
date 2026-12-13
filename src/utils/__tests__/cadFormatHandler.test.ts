import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  exportToObjText,
  parseObjModel,
  parseB3DContent,
  buildAssemblyFromPanels,
  type B3DPanelSpec,
  type B3DProjectFile
} from '../cadFormatHandler';

describe('cadFormatHandler', () => {
  it('round-trips a Three.js mesh group through OBJ export and import', () => {
    const group = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.72, 0.56),
      new THREE.MeshStandardMaterial({ color: 0xffffff })
    );
    box.name = 'Corp_Baza_Test';
    group.add(box);

    const objText = exportToObjText([group]);
    expect(objText).toContain('v ');
    expect(objText).toContain('f ');

    const parsed = parseObjModel(objText);
    expect(parsed).toBeInstanceOf(THREE.Group);
    let meshCount = 0;
    parsed.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) meshCount++;
    });
    expect(meshCount).toBeGreaterThan(0);
  });

  it('builds 3D assembly from B3DPanelSpec array and parses B3D JSON content', async () => {
    const panels: B3DPanelSpec[] = [
      {
        id: 'p1',
        name: 'Laterala Stanga',
        cabinetName: 'Corp 60',
        lengthMm: 720,
        widthMm: 560,
        thicknessMm: 18,
        quantity: 1,
        materialName: 'PAL 18mm Alb',
        colorHex: '#f4f4f2',
        edgeBanding: { L1: '2mm', L2: '0mm', W1: '0mm', W2: '0mm' },
        positionMm: [9, 360, 280],
        rotationDeg: [0, 0, 0],
        mechanism: 'none'
      },
      {
        id: 'p2',
        name: 'Usa Frontala',
        cabinetName: 'Corp 60',
        lengthMm: 716,
        widthMm: 596,
        thicknessMm: 18,
        quantity: 1,
        materialName: 'MDF Vopsit',
        colorHex: '#e5e7eb',
        edgeBanding: { L1: '2mm', L2: '2mm', W1: '2mm', W2: '2mm' },
        positionMm: [300, 360, 569],
        rotationDeg: [0, 0, 0],
        mechanism: 'door_left'
      }
    ];

    const builtGroup = buildAssemblyFromPanels(panels);
    expect(builtGroup.children).toHaveLength(2);

    const projectPayload: B3DProjectFile = {
      format: 'B3D_CAD_FURNITURE_V1',
      software: '3design CAD',
      version: '1.0',
      units: 'mm',
      exportDate: '2026-01-01T00:00:00.000Z',
      metadata: {
        totalCabinets: 1,
        totalPanels: 2,
        totalBoardAreaM2: 0.83,
        clientProjectName: 'Test Bucatarie'
      },
      cuttingList: [],
      assemblies: []
    };

    const parsed = await parseB3DContent(JSON.stringify(projectPayload));
    expect(parsed.type).toBe('project_json');
    expect(parsed.projectData?.metadata.clientProjectName).toBe('Test Bucatarie');
    expect(parsed.projectData?.format).toBe('B3D_CAD_FURNITURE_V1');
  });
});
