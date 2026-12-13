import { useState, useEffect, type MutableRefObject } from 'react';
import * as THREE from 'three';
import {
  detectSceneCollisions,
  type SceneBox3D,
  type SceneCollisionIssue
} from '../utils/sceneCollisionChecker';
import type { RoomConfig } from '../utils/architecturalRoom';

export function useSceneCollisions(
  sceneRef: MutableRefObject<any>,
  importedModels: any[],
  appliances: any[],
  roomConfig: RoomConfig
): SceneCollisionIssue[] {
  const [issues, setIssues] = useState<SceneCollisionIssue[]>([]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const ctx = sceneRef.current;
      if (!ctx) return;

      const boxes: SceneBox3D[] = [];
      const tmpBox = new THREE.Box3();

      for (const model of importedModels || []) {
        const entry = ctx.importedMap?.[model.id];
        if (!entry?.wrapperGroup) continue;
        entry.wrapperGroup.updateMatrixWorld(true);
        tmpBox.setFromObject(entry.wrapperGroup);
        if (!tmpBox.isEmpty()) {
          boxes.push({
            id: model.id,
            name: model.name || 'Corp 3D',
            kind: 'cabinet',
            minX: tmpBox.min.x,
            maxX: tmpBox.max.x,
            minY: tmpBox.min.y,
            maxY: tmpBox.max.y,
            minZ: tmpBox.min.z,
            maxZ: tmpBox.max.z
          });
        }
      }

      for (const app of appliances || []) {
        const mesh =
          ctx.appliancesRootGroup?.children?.find(
            (c: any) => c.userData?.applianceId === app.id
          ) || ctx.appliancesMap?.[app.id];
        if (mesh) {
          mesh.updateMatrixWorld(true);
          tmpBox.setFromObject(mesh);
          if (!tmpBox.isEmpty()) {
            boxes.push({
              id: app.id,
              name: app.name || 'Electrocasnic',
              kind: 'appliance',
              minX: tmpBox.min.x,
              maxX: tmpBox.max.x,
              minY: tmpBox.min.y,
              maxY: tmpBox.max.y,
              minZ: tmpBox.min.z,
              maxZ: tmpBox.max.z
            });
          }
        }
      }

      setIssues(detectSceneCollisions(boxes, roomConfig));
    }, 180);

    return () => clearTimeout(timer);
  }, [sceneRef, importedModels, appliances, roomConfig]);

  return issues;
}
