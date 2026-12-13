import { describe, it, expect } from 'vitest';
import { detectSceneCollisions, type SceneBox3D } from '../sceneCollisionChecker';
import { DEFAULT_ROOM_CONFIG, type RoomConfig } from '../architecturalRoom';

describe('detectSceneCollisions', () => {
  const baseRoom: RoomConfig = {
    ...DEFAULT_ROOM_CONFIG,
    widthCm: 400,
    lengthCm: 350,
    heightCm: 260,
    showWalls: true,
    openings: []
  };

  it('does not trigger false alarms for flush-snapped adjacent cabinets', () => {
    const boxes: SceneBox3D[] = [
      {
        id: 'cab_1',
        name: 'Corp Bază 60',
        kind: 'cabinet',
        minX: 0,
        maxX: 0.6,
        minY: 0,
        maxY: 0.85,
        minZ: 0,
        maxZ: 0.6
      },
      {
        id: 'cab_2',
        name: 'Corp Bază 80',
        kind: 'cabinet',
        minX: 0.598, // 2 mm snap overlap (within 8 mm tolerance)
        maxX: 1.4,
        minY: 0,
        maxY: 0.85,
        minZ: 0,
        maxZ: 0.6
      }
    ];

    const issues = detectSceneCollisions(boxes, baseRoom);
    expect(issues).toHaveLength(0);
  });

  it('detects pairwise 3D overlaps exceeding tolerance between cabinets/appliances', () => {
    const boxes: SceneBox3D[] = [
      {
        id: 'cab_1',
        name: 'Corp A',
        kind: 'cabinet',
        minX: 0.2,
        maxX: 0.8,
        minY: 0,
        maxY: 0.85,
        minZ: 0,
        maxZ: 0.6
      },
      {
        id: 'app_1',
        name: 'Frigider',
        kind: 'appliance',
        minX: 0.65, // 15 cm overlap on X
        maxX: 1.25,
        minY: 0,
        maxY: 2.0,
        minZ: 0,
        maxZ: 0.65
      }
    ];

    const issues = detectSceneCollisions(boxes, baseRoom);
    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('overlap');
    expect(issues[0].severity).toBe('error');
    expect(issues[0].overlapCm).toBe(15);
    expect(issues[0].messageRo).toContain('Corp A');
    expect(issues[0].messageEn).toContain('Frigider');
  });

  it('detects room wall out-of-bounds and ceiling overflow', () => {
    const boxes: SceneBox3D[] = [
      {
        id: 'tall_cab',
        name: 'Soldat Înalt',
        kind: 'cabinet',
        minX: 3.5,
        maxX: 4.12, // 12 cm outside right wall (4.0m)
        minY: 0,
        maxY: 2.75, // 15 cm above ceiling (2.6m)
        minZ: 0.1,
        maxZ: 0.7
      }
    ];

    const issues = detectSceneCollisions(boxes, baseRoom);
    expect(issues.map((i) => i.type)).toEqual(
      expect.arrayContaining(['wall_out_of_bounds', 'ceiling_overflow'])
    );
    const wallIssue = issues.find((i) => i.type === 'wall_out_of_bounds');
    const ceilIssue = issues.find((i) => i.type === 'ceiling_overflow');
    expect(wallIssue?.overlapCm).toBe(12);
    expect(ceilIssue?.overlapCm).toBe(15);
  });

  it('detects door 60 cm clearance obstruction and respects window sill height', () => {
    const roomWithOpenings: RoomConfig = {
      ...baseRoom,
      openings: [
        {
          id: 'door_1',
          type: 'door',
          name: 'Ușă Intrare',
          wallSide: 'left',
          distanceCm: 100,
          widthCm: 90,
          heightCm: 210,
          elevationCm: 0
        },
        {
          id: 'win_1',
          type: 'window',
          name: 'Fereastră Nord',
          wallSide: 'back',
          distanceCm: 100,
          widthCm: 120,
          heightCm: 120,
          elevationCm: 100
        }
      ]
    };

    const boxes: SceneBox3D[] = [
      // Base cabinet below window sill (0..85 cm < 100 cm elevation) -> should NOT trigger window warning
      {
        id: 'under_win',
        name: 'Corp Sub Fereastră',
        kind: 'cabinet',
        minX: 1.0,
        maxX: 1.8,
        minY: 0,
        maxY: 0.85,
        minZ: 0,
        maxZ: 0.6
      },
      // Cabinet placed 30 cm from left door (inside 60 cm door swing clearance) -> SHOULD trigger warning
      {
        id: 'blocking_door',
        name: 'Corp Lângă Ușă',
        kind: 'cabinet',
        minX: 0.3,
        maxX: 0.9,
        minY: 0,
        maxY: 0.85,
        minZ: 1.1,
        maxZ: 1.7
      }
    ];

    const issues = detectSceneCollisions(boxes, roomWithOpenings);
    expect(issues).toHaveLength(1);
    expect(issues[0].type).toBe('opening_blocked');
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].subjectId).toBe('blocking_door');
    expect(issues[0].otherName).toBe('Ușă Intrare');
  });
});
