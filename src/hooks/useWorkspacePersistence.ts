import { useCallback, type MutableRefObject } from 'react';
import { writePersistedData } from '../utils/storage';

export interface WorkspaceSerializationParams {
  lang: string;
  activeMatId: string;
  materials: any[];
  lightState: any;
  importedModels: any[];
  glbBinaryCache: Map<string, string>;
  sceneCtx: any;
}

export function serializeWorkspaceToStoragePayload({
  lang,
  activeMatId,
  materials,
  lightState,
  importedModels,
  glbBinaryCache,
  sceneCtx
}: WorkspaceSerializationParams) {
  const serializedMats = (materials || []).map((m) => ({
    id: m.id,
    name: m.name,
    type: m.type,
    colorHex: m.colorHex,
    dataUrl: m.dataUrl || null,
    thumbCss: m.thumbCss,
    scale: m.scale,
    rotate90: m.rotate90,
    finishIdx: m.finishIdx
  }));

  const serializedImported = (importedModels || []).map((im) => ({
    id: im.id,
    name: im.name,
    b64Data: im.b64Data || glbBinaryCache.get(im.id) || null,
    position: im.position,
    rotationYDeg: im.rotationYDeg,
    scale: im.scale,
    subParts: im.subParts,
    isParametric: Boolean(im.isParametric),
    parametricConfig: im.parametricConfig || null,
    isCadAssembly: Boolean(im.isCadAssembly),
    cadAssembly: im.cadAssembly || null,
    panelCuttingList: im.panelCuttingList || null
  }));

  const partAssignments: Record<string, string> = {};
  const openParts: Record<string, boolean> = {};
  if (sceneCtx?.payload?.specs && sceneCtx?.interactiveMap) {
    for (const spec of sceneCtx.payload.specs) {
      const item = sceneCtx.interactiveMap[spec.id];
      if (item) {
        if (item.assignedMatId) partAssignments[spec.id] = item.assignedMatId;
        if (item.isOpen) openParts[spec.id] = true;
      }
    }
  }

  return {
    version: 1,
    lang,
    activeCustomMatId: activeMatId,
    materials: serializedMats,
    partAssignments,
    staticZoneAssignments: { ...(sceneCtx?.staticZoneAssignments || {}) },
    openParts,
    lightState: { ...lightState },
    importedModels: serializedImported
  };
}

export function useWorkspacePersistence(
  sceneRef: MutableRefObject<any>,
  stateRef: MutableRefObject<any>,
  glbBinaryCacheRef: MutableRefObject<Map<string, string>>,
  onLocalPersisted?: () => void
) {
  const persistWorkspace = useCallback(
    (overrides: any = {}) => {
      const ctx = sceneRef.current;
      if (!ctx || ctx.isRestoring) return;

      const payload = serializeWorkspaceToStoragePayload({
        lang: overrides.lang ?? stateRef.current.lang,
        activeMatId: overrides.activeMatId ?? stateRef.current.activeMatId,
        materials: overrides.materials ?? stateRef.current.materials,
        lightState: overrides.lightState ?? stateRef.current.lightState,
        importedModels: overrides.importedModels ?? stateRef.current.importedModels,
        glbBinaryCache: glbBinaryCacheRef.current,
        sceneCtx: ctx
      });

      writePersistedData(payload);
      onLocalPersisted?.();
    },
    [sceneRef, stateRef, glbBinaryCacheRef, onLocalPersisted]
  );

  return { persistWorkspace };
}
