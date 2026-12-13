import type { RoomConfig, ArchitecturalOpening } from './architecturalRoom';

export interface SceneBox3D {
  id: string;
  name: string;
  kind: 'cabinet' | 'appliance';
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export type CollisionSeverity = 'error' | 'warning';
export type CollisionType = 'overlap' | 'wall_out_of_bounds' | 'ceiling_overflow' | 'opening_blocked';

export interface SceneCollisionIssue {
  id: string;
  type: CollisionType;
  severity: CollisionSeverity;
  subjectId: string;
  subjectName: string;
  otherName?: string;
  overlapCm: number;
  messageRo: string;
  messageEn: string;
  messageRu: string;
}

const OVERLAP_TOLERANCE_M = 0.008; // 8 mm tolerance so flush-snapped cabinets never false-trigger
const WALL_TOLERANCE_M = 0.015; // 1.5 cm tolerance against walls
const DOOR_CLEARANCE_DEPTH_M = 0.6; // 60 cm clearance in front of doors
const WINDOW_CLEARANCE_DEPTH_M = 0.12; // 12 cm clearance in front of windows

function axisOverlap(minA: number, maxA: number, minB: number, maxB: number): number {
  return Math.min(maxA, maxB) - Math.max(minA, minB);
}

function getOpeningClearanceBox(
  opening: ArchitecturalOpening,
  room: RoomConfig
): { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } {
  const roomW = room.widthCm * 0.01;
  const roomL = room.lengthCm * 0.01;
  const dist = opening.distanceCm * 0.01;
  const width = opening.widthCm * 0.01;
  const elev = opening.elevationCm * 0.01;
  const height = opening.heightCm * 0.01;
  const depth = opening.type === 'window' ? WINDOW_CLEARANCE_DEPTH_M : DOOR_CLEARANCE_DEPTH_M;

  switch (opening.wallSide) {
    case 'back':
      return {
        minX: dist,
        maxX: dist + width,
        minY: elev,
        maxY: elev + height,
        minZ: 0,
        maxZ: depth
      };
    case 'front':
      return {
        minX: dist,
        maxX: dist + width,
        minY: elev,
        maxY: elev + height,
        minZ: roomL - depth,
        maxZ: roomL
      };
    case 'left':
      return {
        minX: 0,
        maxX: depth,
        minY: elev,
        maxY: elev + height,
        minZ: dist,
        maxZ: dist + width
      };
    case 'right':
      return {
        minX: roomW - depth,
        maxX: roomW,
        minY: elev,
        maxY: elev + height,
        minZ: dist,
        maxZ: dist + width
      };
  }
}

/**
 * Computes 3D collisions, room boundary overflows, and door/window clearance warnings
 * for all placed cabinets and appliances.
 */
export function detectSceneCollisions(
  boxes: SceneBox3D[],
  roomConfig?: RoomConfig | null
): SceneCollisionIssue[] {
  const issues: SceneCollisionIssue[] = [];

  // 1. Pairwise cabinet/appliance 3D overlap checks
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      const ox = axisOverlap(a.minX, a.maxX, b.minX, b.maxX);
      const oy = axisOverlap(a.minY, a.maxY, b.minY, b.maxY);
      const oz = axisOverlap(a.minZ, a.maxZ, b.minZ, b.maxZ);

      if (ox > OVERLAP_TOLERANCE_M && oy > OVERLAP_TOLERANCE_M && oz > OVERLAP_TOLERANCE_M) {
        const minOverlapCm = Math.max(1, Math.round(Math.min(ox, oy, oz) * 100));
        issues.push({
          id: `overlap_${a.id}_${b.id}`,
          type: 'overlap',
          severity: 'error',
          subjectId: a.id,
          subjectName: a.name,
          otherName: b.name,
          overlapCm: minOverlapCm,
          messageRo: `Coliziune: „${a.name}” se suprapune cu „${b.name}” (${minOverlapCm} cm)`,
          messageEn: `Collision: "${a.name}" overlaps "${b.name}" (${minOverlapCm} cm)`,
          messageRu: `Коллизия: «${a.name}» пересекается с «${b.name}» (${minOverlapCm} см)`
        });
      }
    }
  }

  // 2. Room wall, ceiling & opening clearance checks (active when walls are shown)
  if (roomConfig && roomConfig.showWalls) {
    const roomW = roomConfig.widthCm * 0.01;
    const roomL = roomConfig.lengthCm * 0.01;
    const roomH = roomConfig.heightCm * 0.01;

    for (const box of boxes) {
      // Wall boundaries
      const exceedLeft = -box.minX;
      const exceedRight = box.maxX - roomW;
      const exceedBack = -box.minZ;
      const exceedFront = box.maxZ - roomL;
      const maxWallExceed = Math.max(exceedLeft, exceedRight, exceedBack, exceedFront);

      if (maxWallExceed > WALL_TOLERANCE_M) {
        const cm = Math.max(1, Math.round(maxWallExceed * 100));
        issues.push({
          id: `wall_${box.id}`,
          type: 'wall_out_of_bounds',
          severity: 'error',
          subjectId: box.id,
          subjectName: box.name,
          overlapCm: cm,
          messageRo: `„${box.name}” depășește pereții camerei cu ${cm} cm`,
          messageEn: `"${box.name}" extends outside room walls by ${cm} cm`,
          messageRu: `«${box.name}» выходит за пределы стен на ${cm} см`
        });
      }

      // Ceiling height check
      const exceedCeiling = box.maxY - roomH;
      if (exceedCeiling > WALL_TOLERANCE_M) {
        const cm = Math.max(1, Math.round(exceedCeiling * 100));
        issues.push({
          id: `ceil_${box.id}`,
          type: 'ceiling_overflow',
          severity: 'error',
          subjectId: box.id,
          subjectName: box.name,
          overlapCm: cm,
          messageRo: `„${box.name}” depășește tavanul (${roomConfig.heightCm} cm) cu ${cm} cm`,
          messageEn: `"${box.name}" exceeds ceiling height (${roomConfig.heightCm} cm) by ${cm} cm`,
          messageRu: `«${box.name}» превышает высоту потолка (${roomConfig.heightCm} см) на ${cm} см`
        });
      }

      // Doors & windows clearance
      for (const opening of roomConfig.openings || []) {
        const clearBox = getOpeningClearanceBox(opening, roomConfig);
        const ox = axisOverlap(box.minX, box.maxX, clearBox.minX, clearBox.maxX);
        const oy = axisOverlap(box.minY, box.maxY, clearBox.minY, clearBox.maxY);
        const oz = axisOverlap(box.minZ, box.maxZ, clearBox.minZ, clearBox.maxZ);

        if (ox > OVERLAP_TOLERANCE_M && oy > OVERLAP_TOLERANCE_M && oz > OVERLAP_TOLERANCE_M) {
          const cm = Math.max(1, Math.round(Math.min(ox, oy, oz) * 100));
          const label =
            opening.name || (opening.type === 'window' ? 'Fereastră' : 'Ușă');
          issues.push({
            id: `opening_${box.id}_${opening.id}`,
            type: 'opening_blocked',
            severity: 'warning',
            subjectId: box.id,
            subjectName: box.name,
            otherName: label,
            overlapCm: cm,
            messageRo: `Gabarit: „${box.name}” blochează zona „${label}” (${cm} cm)`,
            messageEn: `Clearance: "${box.name}" obstructs "${label}" (${cm} cm)`,
            messageRu: `Зазор: «${box.name}» перекрывает «${label}» (${cm} см)`
          });
        }
      }
    }
  }

  return issues;
}
