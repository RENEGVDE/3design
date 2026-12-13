'use client';

import React, { useEffect, useRef, useState, useCallback, lazy, Suspense } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { TooltipProvider } from './ui/tooltip';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';

import {
  I18N,
  fmtCm,
  getSpecTitle,
  formatPartDimsText
} from '../i18n/translations';
import { readPersistedData } from '../utils/storage';
import {
  DEFAULT_WHITE_HEX,
  FINISH_MODES,
  CAM_PRESETS,
  kelvinToColor,
  createTextureFromDataUrl
} from '../utils/textures';
import {
  addCadDimLine,
  buildStaticDimensions,
  renderDynamicSceneDimensions,
  renderPartDimensions3D,
  createPinMarker
} from '../utils/dimensions3d';
import {
  loadGlbModelFromBuffer,
  arrayBufferToBase64,
  base64ToArrayBuffer,
  updateGlbMechanismsIn3D,
  autoDetectGlbMechanisms,
  buildFollowerMap,
  disposeModelHierarchy
} from '../utils/glbImporter';
import {
  convertAndOptimizeCadModel,
  inspectModelMetrics,
  updateModelBoundingStructure
} from '../utils/cadModelOptimizer';

import TopBar from './TopBar';
import CameraPresetsBar from './CameraPresetsBar';
const FurnitureCadStudioSection = lazy(() => import('./FurnitureCadStudioSection'));
import {
  buildAssemblyThreeGroup,
  assemblyToPanelCuttingList,
  FurnitureAssembly,
  PlacedAssemblyUnit
} from '../utils/furnitureCadEngine';
import { useSceneHistory } from '../hooks/useSceneHistory';
import { useViewerShortcuts } from '../hooks/useViewerShortcuts';
import { useCloudSync } from '../hooks/useCloudSync';
import { useWorkspacePersistence } from '../hooks/useWorkspacePersistence';
import { useSceneCollisions } from '../hooks/useSceneCollisions';
import {
  applyDefaultWhiteToMesh,
  applyMatEntryToMesh
} from '../utils/meshMaterials';

const MaterialStudioSection = lazy(() => import('./MaterialStudioSection'));
const GlbImporterSection = lazy(() => import('./GlbImporterSection'));
const LightingStudioSection = lazy(() => import('./LightingStudioSection'));
const ModelTreePanel = lazy(() => import('./ModelTreePanel'));
const ArchitecturalRoomSection = lazy(() => import('./ArchitecturalRoomSection'));
const ApplianceCatalogSection = lazy(() => import('./ApplianceCatalogSection'));
import { createFastenerMeshes } from '../utils/furnitureEngineering';
import {
  buildArchitecturalRoom,
  drawArchitecturalFloorPlan,
  DEFAULT_ROOM_CONFIG,
  RoomConfig
} from '../utils/architecturalRoom';
import {
  buildAppliance3DModel,
  ApplianceDefinition,
  ApplianceInstance
} from '../utils/applianceCatalog';
import {
  resolveTapeSnapPoint,
  createTapeSnapIndicator,
  updateTapeSnapIndicator,
  applyTapeAxisLock,
  TapeSnapType,
  TapeLockedAxis,
  TapeMeasurement
} from '../utils/tapeMeasure3d';

const TechnicalReportModal = lazy(() => import('./TechnicalReportModal'));
const UserProfileModal = lazy(() => import('./UserProfileModal'));
const PhotorealRenderModal = lazy(() => import('./PhotorealRenderModal'));
const ShareProjectModal = lazy(() => import('./ShareProjectModal'));
import {
  CloudProjectSummary,
  loadPublicSharedProject
} from '../utils/firebaseCloud';
import { calculateMagneticSnap } from '../utils/magneticSnapping';
import {
  downloadGlbExport,
  downloadB3DExport,
  downloadObjExport,
  exportToGlbBuffer,
  parseObjModel,
  parseB3DContent
} from '../utils/cadFormatHandler';

const INITIAL_WHITE_MAT = {
  id: 'mat_default_white',
  name: 'Alb (Default)',
  type: 'color',
  colorHex: DEFAULT_WHITE_HEX,
  dataUrl: null,
  thumbCss: DEFAULT_WHITE_HEX,
  texture: null,
  scale: 1.0,
  rotate90: false,
  finishIdx: 0
};

const INITIAL_LIGHT_STATE = {
  kelvin: 4000,
  mainPct: 100,
  ambientPct: 100,
  angleDeg: 32,
  heightM: 4.8,
  distM: 4.5
};

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export default function FurnitureStudioViewer() {
  const canvasContainerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<any>(null);

  const [loading, setLoading] = useState(true);
  const [lang, setLang] = useState('ro');
  const [panelOpen, setPanelOpen] = useState(true);
  const [mobileSheetFull, setMobileSheetFull] = useState(false);
  const sheetTouchStartYRef = useRef<number | null>(null);

  const [materials, setMaterials] = useState([INITIAL_WHITE_MAT]);
  const [activeMatId, setActiveMatId] = useState('mat_default_white');
  const [paintModeActive, setPaintModeActive] = useState(false);

  // Imported .GLB Models State
  const [importedModels, setImportedModels] = useState([]);
  const [selectedGlbId, setSelectedGlbId] = useState(null);
  const [gizmoMode, setGizmoMode] = useState<string | null>(null);
  const [placeOnSurfaceMode, setPlaceOnSurfaceMode] = useState(false);

  const xrayActive = false;
  const [autoRotate, setAutoRotate] = useState(false);

  const [dimsEnabled, setDimsEnabled] = useState(false);
  const [dimMode, setDimMode] = useState('all');
  const [tapeHasPointA, setTapeHasPointA] = useState(false);
  const [tapeMeasurement, setTapeMeasurement] = useState<TapeMeasurement | null>(null);
  const [tapeSnapType, setTapeSnapType] = useState<TapeSnapType>('surface');
  const [tapeLockedAxis, setTapeLockedAxis] = useState<TapeLockedAxis>(null);
  const [tapeLiveDistCm, setTapeLiveDistCm] = useState<number | null>(null);

  // Architectural Space & Appliances State
  const [roomConfig, setRoomConfig] = useState<RoomConfig>(DEFAULT_ROOM_CONFIG);
  const [is2DPlanMode, setIs2DPlanMode] = useState(false);
  const [appliances, setAppliances] = useState<ApplianceInstance[]>([]);
  const [selectedApplianceId, setSelectedApplianceId] = useState<string | null>(null);
  const planCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Project & CAD Studio States
  const [magneticSnapEnabled, setMagneticSnapEnabled] = useState(true);
  const [technicalReportOpen, setTechnicalReportOpen] = useState(false);
  const [userProfileModalOpen, setUserProfileModalOpen] = useState(false);
  const [photorealRenderOpen, setPhotorealRenderOpen] = useState(false);
  const [collisionPanelOpen, setCollisionPanelOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [isSharedReadOnly, setIsSharedReadOnly] = useState(false);
  const [sharedMeta, setSharedMeta] = useState<{
    projectName?: string;
    authorName?: string;
    createdAt?: any;
  } | null>(null);
  const [sharedLoadingProgress, setSharedLoadingProgress] = useState<string | null>(null);

  const [lightState, setLightState] = useState(INITIAL_LIGHT_STATE);
  const [showLightOrb, setShowLightOrb] = useState(false);

  // Studio Tabs & Navigation State
  const [activeStudioTab, setActiveStudioTab] = useState('furniture'); // 'furniture' | 'appliances' | 'materials' | 'models' | 'architecture' | 'tree' | 'lighting'
  const [selectedCadPartId, setSelectedCadPartId] = useState<string | null>(null);
  const [editPartIn3D, setEditPartIn3D] = useState(false);

  // CAD Engineering & Model Tree States
  const [explodedProgress, setExplodedProgress] = useState(0);
  const [showFasteners3d, setShowFasteners3d] = useState(false);
  const [wireframeActive, setWireframeActive] = useState(false);
  const [hiddenPartIds, setHiddenPartIds] = useState<Set<string>>(new Set());
  const hiddenPartIdsRef = useRef<Set<string>>(new Set());
  const [selectedSubPart, setSelectedSubPart] = useState<{
    modelId: string;
    subIdx: number;
  } | null>(null);
  const [partContextMenu, setPartContextMenu] = useState<{
    x: number;
    y: number;
    modelId: string;
    subIdx: number;
  } | null>(null);

  // Undo & Redo History State
  const isRestoringHistoryRef = useRef(false);
  const glbBinaryCacheRef = useRef(new Map());
  const captureSnapshotRef = useRef(null);
  const pushHistoryRef = useRef(null);
  const resetHistoryRef = useRef(null);

  const [toastMsg, setToastMsg] = useState('');
  const tooltipRef = useRef(null);
  const ttTitleRef = useRef(null);
  const ttDimsRef = useRef(null);
  const ttSubRef = useRef(null);

  const updateTooltipDOM = useCallback(
    (visible, x = 0, y = 0, title = '', dims = '', sub = '') => {
      const el = tooltipRef.current;
      if (!el) return;
      if (!visible) {
        el.classList.remove('visible');
        return;
      }
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      if (ttTitleRef.current) ttTitleRef.current.textContent = title;
      if (ttDimsRef.current) {
        ttDimsRef.current.textContent = dims;
        ttDimsRef.current.style.display = dims ? 'block' : 'none';
      }
      if (ttSubRef.current) ttSubRef.current.textContent = sub;
      el.classList.add('visible');
    },
    []
  );

  const toastTimerRef = useRef(null);
  const showToast = useCallback((msg) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastMsg('');
    }, 2200);
  }, []);

  const stateRef = useRef<any>({
    lang,
    materials,
    activeMatId,
    paintModeActive,
    importedModels,
    selectedGlbId,
    gizmoMode,
    placeOnSurfaceMode,
    xrayActive,
    dimsEnabled,
    dimMode,
    magneticSnapEnabled,
    lightState,
    roomConfig,
    appliances,
    selectedApplianceId,
    is2DPlanMode,
    selectedCadPartId,
    editPartIn3D
  });
  useEffect(() => {
    stateRef.current = {
      lang,
      materials,
      activeMatId,
      paintModeActive,
      importedModels,
      selectedGlbId,
      gizmoMode,
      placeOnSurfaceMode,
      xrayActive,
      dimsEnabled,
      dimMode,
      magneticSnapEnabled,
      lightState,
      roomConfig,
      appliances,
      selectedApplianceId,
      is2DPlanMode,
      selectedCadPartId,
      editPartIn3D
    };
  }, [
    lang,
    materials,
    activeMatId,
    paintModeActive,
    importedModels,
    selectedGlbId,
    gizmoMode,
    placeOnSurfaceMode,
    xrayActive,
    dimsEnabled,
    dimMode,
    lightState,
    roomConfig,
    appliances,
    selectedApplianceId,
    is2DPlanMode,
    selectedCadPartId,
    editPartIn3D
  ]);

  const syncPartsMetaToReact = useCallback(() => {}, []);

  const handleGetWorkspacePayloadForCloud = useCallback(() => {
    const cleanMaterials = (stateRef.current.materials || materials || []).map((m: any) => ({
      ...m,
      texture: null
    }));
    const fullImportedModels = (stateRef.current.importedModels || []).map((im: any) => ({
      ...im,
      b64Data: im.b64Data || glbBinaryCacheRef.current.get(im.id) || null
    }));
    return {
      format: '3design_cad_project',
      version: '2.0',
      savedAt: new Date().toISOString(),
      lang: stateRef.current.lang || lang,
      roomConfig: stateRef.current.roomConfig,
      appliances: stateRef.current.appliances,
      activeMatId: stateRef.current.activeMatId || activeMatId,
      materials: cleanMaterials,
      lightState: stateRef.current.lightState || lightState,
      importedModels: fullImportedModels
    };
  }, [lang, activeMatId, materials, lightState]);

  const handleCaptureCloudThumbnail = useCallback((): string | null => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.renderer || !ctx.scene || !ctx.camera) return null;
    try {
      ctx.renderer.render(ctx.scene, ctx.camera);
      const srcCanvas = ctx.renderer.domElement;
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 360;
      thumbCanvas.height = 220;
      const c2d = thumbCanvas.getContext('2d');
      if (!c2d) return null;
      c2d.drawImage(srcCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
      return thumbCanvas.toDataURL('image/jpeg', 0.65);
    } catch {
      return null;
    }
  }, []);

  const {
    currentUser,
    activeCloudProject,
    setActiveCloudProject,
    hasUnsavedCloudChanges,
    cloudSyncStatus,
    lastCloudSavedAt,
    cloudAutosaveEnabled,
    setCloudAutosaveEnabled,
    markCloudDirty,
    markCloudSynced,
    triggerQuickCloudSave
  } = useCloudSync({
    isSharedReadOnly,
    onGetWorkspacePayload: handleGetWorkspacePayloadForCloud,
    onCaptureThumbnailDataUrl: handleCaptureCloudThumbnail,
    onShowToast: showToast,
    lang
  });

  const { persistWorkspace } = useWorkspacePersistence(
    sceneRef,
    stateRef,
    glbBinaryCacheRef,
    markCloudDirty
  );

  const collisionIssues = useSceneCollisions(
    sceneRef,
    importedModels,
    appliances,
    roomConfig
  );

  const captureSnapshot = useCallback((desc = '') => {
    const ctx = sceneRef.current;
    if (!ctx) return null;

    const materials = stateRef.current.materials.map((m) => ({
      id: m.id,
      name: m.name,
      type: m.type,
      colorHex: m.colorHex,
      dataUrl: m.dataUrl || null,
      thumbCss: m.thumbCss,
      texture: m.texture || null,
      scale: m.scale,
      rotate90: m.rotate90,
      finishIdx: m.finishIdx
    }));

    const partAssignments = {};
    const openParts = {};
    for (const spec of ctx.payload.specs) {
      const item = ctx.interactiveMap[spec.id];
      if (item) {
        if (item.assignedMatId) partAssignments[spec.id] = item.assignedMatId;
        if (item.isOpen) openParts[spec.id] = true;
      }
    }

    const staticZoneAssignments = { ...ctx.staticZoneAssignments };

    const importedModels = (stateRef.current.importedModels || []).map((im) => ({
      id: im.id,
      name: im.name,
      b64Data: im.b64Data,
      position: [...im.position],
      rotationYDeg: im.rotationYDeg,
      scale: [...im.scale],
      baseDimsCm: im.baseDimsCm ? { ...im.baseDimsCm } : undefined,
      hasNativeAnimations: im.hasNativeAnimations,
      subParts: im.subParts ? im.subParts.map((sp) => ({ ...sp })) : [],
      isParametric: Boolean(im.isParametric),
      parametricConfig: im.parametricConfig ? { ...im.parametricConfig } : null,
      isCadAssembly: Boolean(im.isCadAssembly),
      cadAssembly: im.cadAssembly ? JSON.parse(JSON.stringify(im.cadAssembly)) : null,
      panelCuttingList: im.panelCuttingList ? [...im.panelCuttingList] : null
    }));

    const roomConfigSnap = stateRef.current.roomConfig
      ? JSON.parse(JSON.stringify(stateRef.current.roomConfig))
      : JSON.parse(JSON.stringify(DEFAULT_ROOM_CONFIG));

    const appliancesSnap = (stateRef.current.appliances || []).map((a) => ({
      ...a,
      position: { ...a.position },
      rotation: { ...a.rotation },
      dimensions: { ...a.dimensions }
    }));

    const hiddenPartIdsSnap = Array.from(hiddenPartIdsRef.current);

    return {
      desc,
      activeMatId: stateRef.current.activeMatId,
      materials,
      partAssignments,
      staticZoneAssignments,
      openParts,
      lightState: { ...stateRef.current.lightState },
      importedModels,
      roomConfig: roomConfigSnap,
      appliances: appliancesSnap,
      hiddenPartIds: hiddenPartIdsSnap
    };
  }, []);
  captureSnapshotRef.current = captureSnapshot;

  const update3DDimensionsDisplay = useCallback((partId) => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    ctx.selectedPartId = partId;
    if (!stateRef.current.dimsEnabled || stateRef.current.dimMode === 'tape')
      return;

    renderPartDimensions3D({
      partId,
      interactiveMap: ctx.interactiveMap,
      partDimsGroup: ctx.partDimsGroup
    });
  }, []);

  // Helper to mount a parsed .GLB model into the 3D scene and register its meshes
  const mountParsedGlbIntoScene = useCallback(
    async (
      arrayBuffer,
      b64Data,
      modelId,
      modelName,
      initTransform = null,
      savedSubParts = null,
      availableMats = []
    ) => {
      const ctx = sceneRef.current;
      if (!ctx) return null;

      const parsed: any = await loadGlbModelFromBuffer(
        arrayBuffer,
        modelId,
        modelName
      );
      const pos =
        initTransform && initTransform.position
          ? initTransform.position
          : [1.85, 0.0, 2.15];
      const rotYDeg =
        initTransform && typeof initTransform.rotationYDeg === 'number'
          ? initTransform.rotationYDeg
          : 0;
      const scl =
        initTransform && initTransform.scale
          ? initTransform.scale
          : [1.0, 1.0, 1.0];

      parsed.wrapperGroup.position.set(pos[0], pos[1], pos[2]);
      parsed.wrapperGroup.rotation.set(
        0,
        THREE.MathUtils.degToRad(rotYDeg),
        0
      );
      parsed.wrapperGroup.scale.set(scl[0], scl[1], scl[2]);

      ctx.importedRootGroup.add(parsed.wrapperGroup);
      ctx.importedMap[modelId] = parsed;
      updateModelBoundingStructure(parsed.wrapperGroup);

      const finalSubParts = parsed.subPartsMeta.map((sp, idx) => {
        const savedSp =
          savedSubParts && savedSubParts[idx] ? savedSubParts[idx] : null;
        const mesh = parsed.meshes[idx];
        let nextSp = { ...sp };

        if (savedSp) {
          if (typeof savedSp.name === 'string' && savedSp.name.trim()) {
            nextSp.name = savedSp.name;
          }
          if (typeof savedSp.isOpen === 'boolean') {
            nextSp.isOpen = savedSp.isOpen;
          }
          if (savedSp.userOverriddenMech && typeof savedSp.mechType === 'string') {
            nextSp.mechType = savedSp.mechType;
            nextSp.userOverriddenMech = true;
          } else if (typeof savedSp.mechType === 'string' && savedSp.mechType !== 'none') {
            nextSp.mechType = savedSp.mechType;
          } else {
            nextSp.mechType = sp.mechType;
          }
          if (savedSp.deleted) nextSp.deleted = true;
          if (Array.isArray(savedSp.customScale)) nextSp.customScale = [...savedSp.customScale];
          if (Array.isArray(savedSp.customOffset)) nextSp.customOffset = [...savedSp.customOffset];
          if (Array.isArray(savedSp.customRotDeg)) nextSp.customRotDeg = [...savedSp.customRotDeg];
        }

        if (mesh) {
          mesh.userData.mechProgress = nextSp.isOpen ? 1 : 0;
          mesh.userData.mechTarget = nextSp.isOpen ? 1 : 0;

          if (savedSp) {
            if (savedSp.assignedMatId) {
              const matEntry = availableMats.find(
                (m) => m.id === savedSp.assignedMatId
              );
              if (matEntry) {
                applyMatEntryToMesh(
                  mesh,
                  matEntry,
                  stateRef.current.xrayActive
                );
                nextSp.assignedMatId = matEntry.id;
                nextSp.colorHex = matEntry.colorHex || sp.colorHex;
              }
            } else if (savedSp.colorHex) {
              mesh.material.map = null;
              mesh.material.color.set(savedSp.colorHex);
              mesh.material.needsUpdate = true;
              nextSp.colorHex = savedSp.colorHex;
              nextSp.assignedMatId = null;
            }
          }
        }
        return nextSp;
      });

      // Append any user-duplicated or custom-added sub-parts beyond original GLB mesh count
      if (Array.isArray(savedSubParts) && savedSubParts.length > parsed.subPartsMeta.length) {
        for (let i = parsed.subPartsMeta.length; i < savedSubParts.length; i++) {
          const extraSp = savedSubParts[i];
          if (extraSp && extraSp.isCustomAdded) {
            finalSubParts.push({
              ...extraSp,
              subIdx: finalSubParts.length
            });
          }
        }
      }

      for (const m of parsed.meshes) {
        if (!ctx.importedMeshes.includes(m)) ctx.importedMeshes.push(m);
        if (!ctx.paintableMeshes.includes(m)) ctx.paintableMeshes.push(m);
      }

      updateGlbMechanismsIn3D(parsed, finalSubParts, ctx);

      // Apply saved materials to any newly materialized custom sub-parts
      for (let i = parsed.subPartsMeta.length; i < finalSubParts.length; i++) {
        const sp = finalSubParts[i];
        const mesh = parsed.meshes[i];
        if (!sp || !mesh) continue;
        mesh.userData.mechProgress = sp.isOpen ? 1 : 0;
        mesh.userData.mechTarget = sp.isOpen ? 1 : 0;
        if (sp.assignedMatId) {
          const matEntry = availableMats.find((m) => m.id === sp.assignedMatId);
          if (matEntry) {
            applyMatEntryToMesh(mesh, matEntry, stateRef.current.xrayActive);
          }
        } else if (sp.colorHex && mesh.material?.color) {
          mesh.material.map = null;
          mesh.material.color.set(sp.colorHex);
          mesh.material.needsUpdate = true;
        }
      }

      if (b64Data) {
        glbBinaryCacheRef.current.set(modelId, b64Data);
      }
      return ({
        id: modelId,
        name: modelName,
        position: pos,
        rotationYDeg: rotYDeg,
        scale: scl,
        baseDimsCm: parsed.baseDimsCm,
        hasNativeAnimations: parsed.hasNativeAnimations,
        subParts: finalSubParts,
        metrics: parsed.metrics || inspectModelMetrics(parsed.wrapperGroup)
      }) as any;
    },
    [applyMatEntryToMesh]
  );

  // Helper to mount a live parametric FurnitureAssembly directly into the 3D scene
  const mountCadAssemblyIntoScene = useCallback(
    (
      assembly: FurnitureAssembly,
      initTransform: { position?: number[]; rotationYDeg?: number; scale?: number[] } | null = null,
      availableMats: any[] = [],
      savedSubParts: any[] | null = null
    ) => {
      const ctx = sceneRef.current;
      if (!ctx) return null;

      const wrapperGroup = new THREE.Group();
      wrapperGroup.name = assembly.name;
      wrapperGroup.userData.importedId = assembly.id;
      wrapperGroup.userData.isCadAssembly = true;

      const asmGroup = buildAssemblyThreeGroup(assembly);
      const meshes: THREE.Mesh[] = [];
      const subParts: any[] = [];

      asmGroup.traverse((child: any) => {
        if (child.isMesh) {
          const subIdx = meshes.length;
          const part = assembly.parts.find((p) => p.id === child.userData.cadPartId);
          child.userData.importedId = assembly.id;
          child.userData.importedModelId = assembly.id;
          child.userData.subMeshIdx = subIdx;
          child.userData.basePos = child.position.clone();
          child.userData.baseRot = child.rotation.clone();
          child.userData.baseScale = child.scale.clone();
          child.userData.originalGlbMaterial = child.material.clone();
          child.userData.mechProgress = 0;
          child.userData.mechTarget = 0;

          const savedSp = savedSubParts?.[subIdx];
          const matIdToApply = part?.materialId || savedSp?.assignedMatId;
          if (matIdToApply) {
            const matEntry = availableMats.find((m) => m.id === matIdToApply);
            if (matEntry) {
              applyMatEntryToMesh(child, matEntry, stateRef.current.xrayActive);
            }
          }

          meshes.push(child);
          if (!ctx.importedMeshes.includes(child)) ctx.importedMeshes.push(child);
          if (!ctx.paintableMeshes.includes(child)) ctx.paintableMeshes.push(child);

          const mechType =
            part?.motion.type === 'hinge_l'
              ? 'door_left'
              : part?.motion.type === 'hinge_r'
                ? 'door_right'
                : part?.motion.type === 'drawer'
                  ? 'drawer'
                  : part?.motion.type === 'lift'
                    ? 'flap_top'
                    : part?.motion.type === 'sliding'
                      ? 'sliding_x'
                      : 'none';

          subParts.push({
            subIdx,
            name: part?.name || child.name,
            cadPartId: part?.id,
            mechType,
            isOpen: Boolean(savedSp?.isOpen),
            assignedMatId: savedSp?.assignedMatId || part?.materialId || null,
            dimsCm: part
              ? {
                  w: Number((part.dimensionsMm.length / 10).toFixed(1)),
                  h: Number((part.dimensionsMm.width / 10).toFixed(1)),
                  d: Number((part.dimensionsMm.thickness / 10).toFixed(1))
                }
              : undefined
          });
        }
      });

      wrapperGroup.add(asmGroup);
      const pos = initTransform?.position || [0.8, 0, 1.8];
      const rotYDeg = typeof initTransform?.rotationYDeg === 'number' ? initTransform.rotationYDeg : 0;
      const scl = initTransform?.scale || [1, 1, 1];
      wrapperGroup.position.set(pos[0], pos[1], pos[2]);
      wrapperGroup.rotation.set(0, THREE.MathUtils.degToRad(rotYDeg), 0);
      wrapperGroup.scale.set(scl[0], scl[1], scl[2]);
      updateModelBoundingStructure(wrapperGroup);

      ctx.importedRootGroup.add(wrapperGroup);

      const baseDimsCm = {
        w: Number((assembly.widthMm / 10).toFixed(1)),
        h: Number((assembly.heightMm / 10).toFixed(1)),
        d: Number((assembly.depthMm / 10).toFixed(1))
      };

      const entryObj = {
        id: assembly.id,
        name: assembly.name,
        wrapperGroup,
        meshes,
        baseDimsCm,
        hasNativeAnimations: false
      };
      ctx.importedMap[assembly.id] = entryObj;
      updateGlbMechanismsIn3D(entryObj, subParts, ctx);

      return {
        id: assembly.id,
        name: assembly.name,
        position: pos,
        rotationYDeg: rotYDeg,
        scale: scl,
        baseDimsCm,
        hasNativeAnimations: false,
        subParts,
        isCadAssembly: true,
        cadAssembly: assembly,
        panelCuttingList: assemblyToPanelCuttingList(assembly),
        metrics: inspectModelMetrics(wrapperGroup)
      } as any;
    },
    [applyMatEntryToMesh]
  );

  const restoreSnapshot = useCallback(
    async (snapshot) => {
      const ctx = sceneRef.current;
      if (!ctx || !snapshot) return;

      isRestoringHistoryRef.current = true;

      // 1. Materials
      const curMats = stateRef.current.materials;
      const nextMaterials = [];
      for (const sm of snapshot.materials) {
        let tex = sm.texture;
        if (!tex) {
          const existing = curMats.find(
            (m) => m.id === sm.id && m.dataUrl === sm.dataUrl && m.texture
          );
          if (existing) {
            tex = existing.texture;
          } else if (sm.type === 'texture' && sm.dataUrl) {
            tex = await createTextureFromDataUrl(sm.dataUrl);
          }
        }
        if (tex) {
          const rep = 1.0 / Math.max(0.15, sm.scale);
          tex.repeat.set(rep, rep);
          tex.rotation = sm.rotate90 ? Math.PI / 2 : 0;
          tex.needsUpdate = true;
        }
        nextMaterials.push({
          ...sm,
          texture: tex
        });
      }
      setMaterials(nextMaterials);
      stateRef.current.materials = nextMaterials;
      setActiveMatId(snapshot.activeMatId);
      stateRef.current.activeMatId = snapshot.activeMatId;

      // 2. Kitchen interactive parts materials
      for (const spec of ctx.payload.specs) {
        const item = ctx.interactiveMap[spec.id];
        if (!item) continue;
        const assignedId = snapshot.partAssignments[spec.id] || null;
        item.assignedMatId = assignedId;
        const matEntry = assignedId
          ? nextMaterials.find((m) => m.id === assignedId)
          : null;
        const targets = item.facadeMeshes.length
          ? item.facadeMeshes
          : item.meshes;
        for (const m of targets) {
          if (matEntry) {
            applyMatEntryToMesh(m, matEntry, stateRef.current.xrayActive);
          } else {
            applyDefaultWhiteToMesh(m, stateRef.current.xrayActive);
          }
        }
      }

      // Static zones materials
      for (const zKey of Object.keys(ctx.staticTargets)) {
        const assignedId = snapshot.staticZoneAssignments[zKey] || null;
        ctx.staticZoneAssignments[zKey] = assignedId;
        const matEntry = assignedId
          ? nextMaterials.find((m) => m.id === assignedId)
          : null;
        for (const m of ctx.staticTargets[zKey] || []) {
          if (matEntry) {
            applyMatEntryToMesh(m, matEntry, stateRef.current.xrayActive);
          } else {
            applyDefaultWhiteToMesh(m, stateRef.current.xrayActive);
          }
        }
      }

      // 3. Open/Close state of doors & drawers
      for (const spec of ctx.payload.specs) {
        const item = ctx.interactiveMap[spec.id];
        if (!item) continue;
        const shouldBeOpen = Boolean(snapshot.openParts[spec.id]);
        item.isOpen = shouldBeOpen;
        item.target = shouldBeOpen ? 1 : 0;
      }

      // 4. Lighting state
      if (snapshot.lightState) {
        setLightState({ ...snapshot.lightState });
        stateRef.current.lightState = { ...snapshot.lightState };
      }

      // 5. Imported GLB models
      const currentGlbIds = new Set(Object.keys(ctx.importedMap));
      const targetGlbMap = new Map();
      for (const im of snapshot.importedModels || []) {
        targetGlbMap.set(im.id, im);
      }

      for (const curId of currentGlbIds) {
        if (!targetGlbMap.has(curId)) {
          const entry = ctx.importedMap[curId];
          if (entry) {
            if (
              ctx.transformControls &&
              ctx.transformControls.object === entry.wrapperGroup
            ) {
              ctx.transformControls.detach();
              ctx.transformControls.visible = false;
            }
            disposeModelHierarchy(entry.wrapperGroup);
            ctx.importedRootGroup.remove(entry.wrapperGroup);
            ctx.needsShadowUpdate = true;
            ctx.importedMeshes = ctx.importedMeshes.filter(
              (m) => m.userData.importedModelId !== curId
            );
            ctx.paintableMeshes = ctx.paintableMeshes.filter(
              (m) => m.userData.importedModelId !== curId
            );
            delete ctx.importedMap[curId];
          }
        }
      }

      const restoredGlbList = [];
      for (const im of snapshot.importedModels || []) {
        let entry = ctx.importedMap[im.id];
        if (im.isCadAssembly && im.cadAssembly) {
          if (entry) {
            if (ctx.transformControls?.object === entry.wrapperGroup) {
              ctx.transformControls.detach();
              ctx.transformControls.visible = false;
            }
            ctx.importedRootGroup.remove(entry.wrapperGroup);
            ctx.importedMeshes = ctx.importedMeshes.filter((m) => m.userData?.importedId !== im.id);
            ctx.paintableMeshes = ctx.paintableMeshes.filter((m) => m.userData?.importedId !== im.id);
            disposeModelHierarchy(entry.wrapperGroup);
            delete ctx.importedMap[im.id];
          }
          const mounted = mountCadAssemblyIntoScene(
            im.cadAssembly,
            { position: im.position, rotationYDeg: im.rotationYDeg, scale: im.scale },
            nextMaterials,
            im.subParts
          );
          if (mounted) restoredGlbList.push(mounted);
          continue;
        }
        if (!entry) {
          const b64 = im.b64Data || glbBinaryCacheRef.current.get(im.id);
          if (b64) {
            glbBinaryCacheRef.current.set(im.id, b64);
            const buf = base64ToArrayBuffer(b64);
            const mounted = await mountParsedGlbIntoScene(
              buf,
              b64,
              im.id,
              im.name,
              {
                position: im.position,
                rotationYDeg: im.rotationYDeg,
                scale: im.scale
              },
              im.subParts,
              nextMaterials
            );
            if (mounted) {
              mounted.isParametric = Boolean(im.isParametric);
              mounted.parametricConfig = im.parametricConfig || null;
              restoredGlbList.push(mounted);
              continue;
            }
          }
        } else {
          entry.wrapperGroup.position.set(
            im.position[0],
            im.position[1],
            im.position[2]
          );
          entry.wrapperGroup.rotation.set(
            0,
            THREE.MathUtils.degToRad(im.rotationYDeg),
            0
          );
          entry.wrapperGroup.scale.set(im.scale[0], im.scale[1], im.scale[2]);
          updateModelBoundingStructure(entry.wrapperGroup);

          if (im.subParts && entry.meshes) {
            updateGlbMechanismsIn3D(entry, im.subParts, ctx);
            for (let i = 0; i < entry.meshes.length; i++) {
              const sp = im.subParts[i];
              const mesh = entry.meshes[i];
              if (!mesh) continue;
              if (!sp) {
                mesh.visible = false;
                continue;
              }

              mesh.userData.mechTarget = sp.isOpen ? 1 : 0;
              if (sp.assignedMatId) {
                const matEntry = nextMaterials.find(
                  (m) => m.id === sp.assignedMatId
                );
                if (matEntry) {
                  applyMatEntryToMesh(mesh, matEntry, stateRef.current.xrayActive);
                }
              } else if (sp.colorHex) {
                mesh.material.map = null;
                mesh.material.color.set(sp.colorHex);
                mesh.material.userData.assignedMatId = null;
                mesh.material.needsUpdate = true;
              } else if (mesh.userData.originalGlbMaterial) {
                mesh.material = mesh.userData.originalGlbMaterial.clone();
                mesh.material.needsUpdate = true;
              }
            }
            updateGlbMechanismsIn3D(entry, im.subParts, ctx);
          }
          restoredGlbList.push(im);
        }
      }

      setImportedModels(restoredGlbList);
      stateRef.current.importedModels = restoredGlbList;
      if (!restoredGlbList.some((m) => m.id === stateRef.current.selectedGlbId)) {
        const nextSel = restoredGlbList[0] ? restoredGlbList[0].id : null;
        setSelectedGlbId(nextSel);
        stateRef.current.selectedGlbId = nextSel;
      }

      // 6. Architectural Room Config
      const nextRoomConfig = snapshot.roomConfig || DEFAULT_ROOM_CONFIG;
      setRoomConfig(nextRoomConfig);
      stateRef.current.roomConfig = nextRoomConfig;
      if (ctx.scene) {
        if (ctx.roomRoot) {
          ctx.scene.remove(ctx.roomRoot);
        }
        const rebuiltRoom = buildArchitecturalRoom(nextRoomConfig);
        ctx.scene.add(rebuiltRoom);
        ctx.roomRoot = rebuiltRoom;
        ctx.needsShadowUpdate = true;
      }

      // 7. Appliances
      const nextAppliances = (snapshot.appliances || []).map((a) => ({
        ...a,
        position: { ...a.position },
        rotation: { ...a.rotation },
        dimensions: { ...a.dimensions }
      }));
      if (ctx.appliancesRootGroup) {
        if (
          ctx.transformControls?.object &&
          ctx.transformControls.object.userData?.applianceId
        ) {
          ctx.transformControls.detach();
          ctx.transformControls.visible = false;
        }
        while (ctx.appliancesRootGroup.children.length > 0) {
          ctx.appliancesRootGroup.remove(ctx.appliancesRootGroup.children[0]);
        }
        for (const app of nextAppliances) {
          ctx.appliancesRootGroup.add(buildAppliance3DModel(app));
        }
      }
      setAppliances(nextAppliances);
      stateRef.current.appliances = nextAppliances;
      if (
        stateRef.current.selectedApplianceId &&
        !nextAppliances.some((a) => a.id === stateRef.current.selectedApplianceId)
      ) {
        setSelectedApplianceId(null);
        stateRef.current.selectedApplianceId = null;
      }

      // 8. Hidden Part IDs
      const nextHidden = new Set<string>(snapshot.hiddenPartIds || []);
      hiddenPartIdsRef.current = nextHidden;
      setHiddenPartIds(nextHidden);
      for (const [mId, entry] of Object.entries(ctx.importedMap) as [string, any][]) {
        if (entry?.wrapperGroup) {
          entry.wrapperGroup.visible = !nextHidden.has(mId);
        }
      }

      syncPartsMetaToReact();
      if (stateRef.current.dimsEnabled) {
        update3DDimensionsDisplay(ctx.selectedPartId);
      }

      persistWorkspace({
        materials: nextMaterials,
        activeMatId: snapshot.activeMatId,
        lightState: snapshot.lightState,
        importedModels: restoredGlbList,
        roomConfig: nextRoomConfig,
        appliances: nextAppliances
      });

      isRestoringHistoryRef.current = false;
    },
    [
      applyDefaultWhiteToMesh,
      applyMatEntryToMesh,
      mountParsedGlbIntoScene,
      persistWorkspace,
      syncPartsMetaToReact,
      update3DDimensionsDisplay
    ]
  );

  const isRestoringExternal = useCallback(
    () => isRestoringHistoryRef.current || Boolean(sceneRef.current?.isRestoring),
    []
  );

  const handleUndoToast = useCallback(
    (snapshot) => {
      const dict = I18N[stateRef.current.lang] || I18N.ro;
      const desc = snapshot.desc ? ` (${snapshot.desc})` : '';
      showToast(`↩️ ${dict.undoToast || 'Anulat'}${desc}`);
    },
    [showToast]
  );

  const handleRedoToast = useCallback(
    (snapshot) => {
      const dict = I18N[stateRef.current.lang] || I18N.ro;
      const desc = snapshot.desc ? ` (${snapshot.desc})` : '';
      showToast(`↪️ ${dict.redoToast || 'Refăcut'}${desc}`);
    },
    [showToast]
  );

  const { canUndo, canRedo, pushHistory, handleUndo, handleRedo, resetHistory } = useSceneHistory({
    captureSnapshot,
    restoreSnapshot,
    isRestoringExternal,
    onUndoSuccess: handleUndoToast,
    onRedoSuccess: handleRedoToast
  });
  pushHistoryRef.current = pushHistory;
  resetHistoryRef.current = resetHistory;

  // Sync TransformControls gizmo attachment & mode
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.transformControls) return;
    const tc = ctx.transformControls;

    if (!selectedGlbId || !gizmoMode || !ctx.importedMap[selectedGlbId]) {
      tc.detach();
      tc.visible = false;
      return;
    }

    const entry = ctx.importedMap[selectedGlbId];
    if (editPartIn3D && selectedCadPartId && entry.meshes) {
      const partMesh = entry.meshes.find((m: any) => m.userData?.cadPartId === selectedCadPartId);
      if (partMesh) {
        tc.setMode(gizmoMode === 'scale' ? 'translate' : gizmoMode);
        tc.attach(partMesh);
        tc.visible = true;
        return;
      }
    }

    tc.setMode(gizmoMode);
    tc.attach(entry.wrapperGroup);
    tc.visible = true;
  }, [selectedGlbId, gizmoMode, importedModels, loading, editPartIn3D, selectedCadPartId]);

  const hasSelectedModelForShortcuts = useCallback(
    () => Boolean(stateRef.current.selectedGlbId),
    []
  );
  const handleCancelPlacementShortcut = useCallback(
    () => setPlaceOnSurfaceMode(false),
    []
  );

  useViewerShortcuts({
    onUndo: handleUndo,
    onRedo: handleRedo,
    hasSelectedModel: hasSelectedModelForShortcuts,
    onSetGizmoMode: setGizmoMode,
    onCancelPlacement: handleCancelPlacementShortcut
  });

  // Subtle 3D emissive highlight for selected CAD part
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    for (const m of ctx.importedMeshes) {
      if (!m?.material || !('emissive' in m.material)) continue;
      const isSelectedCadPart =
        activeStudioTab === 'furniture' &&
        Boolean(selectedCadPartId) &&
        m.userData?.cadPartId === selectedCadPartId;
      (m.material as THREE.MeshStandardMaterial).emissive.setHex(
        isSelectedCadPart ? 0x0f5773 : 0x000000
      );
      (m.material as THREE.MeshStandardMaterial).emissiveIntensity = isSelectedCadPart ? 0.35 : 0;
    }
  }, [selectedCadPartId, activeStudioTab, importedModels]);

  // Initialize Three.js Scene
  useEffect(() => {
    let disposed = false;
    let animFrameId: any = null;
    let hoverRaf: any = null;

    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      setPanelOpen(false);
    }

    let onGlobalPointerUp: (() => void) | null = null;

    async function initScene() {
      const payload = { specs: [], batches: [] };
      if (disposed) return;

      const container = canvasContainerRef.current;
      if (!container) return;
      container.innerHTML = '';

      const isMobile =
        window.matchMedia('(pointer: coarse)').matches ||
        window.innerWidth <= 768;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x090a0c);

      const isPortrait = window.innerHeight > window.innerWidth;
      const camera = new THREE.PerspectiveCamera(
        isPortrait ? 52 : 42,
        window.innerWidth / window.innerHeight,
        0.05,
        50
      );

      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance'
      });
      renderer.setSize(window.innerWidth, window.innerHeight);
      renderer.setPixelRatio(
        Math.min(window.devicePixelRatio, isMobile ? 1.0 : 1.25)
      );
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      container.appendChild(renderer.domElement);

      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      const roomEnvTexture = pmremGenerator.fromScene(
        new RoomEnvironment(),
        0.04
      ).texture;
      scene.environment = roomEnvTexture;
      scene.environmentIntensity = 0.65;
      pmremGenerator.dispose();

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.maxPolarAngle = Math.PI / 2 + 0.03;
      controls.minDistance = 0.5;
      controls.maxDistance = 12;
      controls.rotateSpeed = isMobile ? 0.65 : 0.85;
      controls.panSpeed = isMobile ? 0.75 : 0.9;
      controls.touches = {
        ONE: THREE.TOUCH.ROTATE,
        TWO: THREE.TOUCH.DOLLY_PAN
      };

      // 3D TransformControls Gizmo for Imported .GLB Models
      const transformControls = new TransformControls(
        camera,
        renderer.domElement
      );
      (transformControls as any).setSize(isMobile ? 0.95 : 0.8);
      (transformControls as any).visible = false;
      scene.add(transformControls as any);

      transformControls.addEventListener('objectChange', () => {
        if (
          stateRef.current.magneticSnapEnabled &&
          stateRef.current.selectedGlbId &&
          (stateRef.current.gizmoMode === 'translate' || !stateRef.current.gizmoMode)
        ) {
          const gid = stateRef.current.selectedGlbId;
          const entry = sceneRef.current?.importedMap?.[gid];
          if (entry) {
            const snapResult = calculateMagneticSnap(
              gid,
              stateRef.current.importedModels,
              sceneRef.current.importedMap,
              0.045
            );
            if (snapResult) {
              entry.wrapperGroup.position.set(
                snapResult.position[0],
                snapResult.position[1],
                snapResult.position[2]
              );
            }
          }
        }
      });

      transformControls.addEventListener('dragging-changed', (event) => {
        controls.enabled = !event.value;
        if (!event.value && stateRef.current.selectedGlbId) {
          const gid = stateRef.current.selectedGlbId;
          const entry = sceneRef.current?.importedMap?.[gid];
          if (entry) {
            if (stateRef.current.editPartIn3D && stateRef.current.selectedCadPartId) {
              const partId = stateRef.current.selectedCadPartId;
              const partMesh = entry.meshes?.find((m: any) => m.userData?.cadPartId === partId);
              const targetModel = (stateRef.current.importedModels || []).find((im) => im.id === gid);
              if (partMesh && targetModel?.isCadAssembly && targetModel.cadAssembly) {
                const shiftMm = partMesh.userData?.pivotShiftMm || { x: 0, y: 0 };
                const nextPosMm = {
                  x: Math.round(partMesh.position.x * 1000 - shiftMm.x),
                  y: Math.round(partMesh.position.y * 1000 - shiftMm.y),
                  z: Math.round(partMesh.position.z * 1000)
                };
                const nextRotDeg = {
                  x: Math.round(THREE.MathUtils.radToDeg(partMesh.rotation.x)),
                  y: Math.round(THREE.MathUtils.radToDeg(partMesh.rotation.y)),
                  z: Math.round(THREE.MathUtils.radToDeg(partMesh.rotation.z))
                };
                const nextAsm: FurnitureAssembly = {
                  ...targetModel.cadAssembly,
                  parts: targetModel.cadAssembly.parts.map((pt: any) =>
                    pt.id === partId
                      ? { ...pt, localPosMm: nextPosMm, localRotDeg: nextRotDeg }
                      : pt
                  )
                };
                partMesh.userData.basePos = partMesh.position.clone();
                partMesh.userData.baseRot = partMesh.rotation.clone();
                const updatedModels = (stateRef.current.importedModels || []).map((im) =>
                  im.id === gid
                    ? {
                        ...im,
                        cadAssembly: nextAsm,
                        panelCuttingList: assemblyToPanelCuttingList(nextAsm)
                      }
                    : im
                );
                stateRef.current.importedModels = updatedModels;
                setImportedModels(updatedModels);
                persistWorkspace({ importedModels: updatedModels });
                pushHistoryRef.current?.('Editare Piesă 3D');
                return;
              }
            }

            const p = entry.wrapperGroup.position;
            const ry = THREE.MathUtils.radToDeg(entry.wrapperGroup.rotation.y);
            const s = entry.wrapperGroup.scale;
            let nextPos = [
              Math.round(p.x * 1000) / 1000,
              Math.round(Math.max(0, p.y) * 1000) / 1000,
              Math.round(p.z * 1000) / 1000
            ];
            if (stateRef.current.magneticSnapEnabled && (stateRef.current.gizmoMode === 'translate' || !stateRef.current.gizmoMode)) {
              const snapResult = calculateMagneticSnap(
                gid,
                stateRef.current.importedModels,
                sceneRef.current.importedMap,
                0.06
              );
              if (snapResult) {
                nextPos = snapResult.position;
                entry.wrapperGroup.position.set(nextPos[0], nextPos[1], nextPos[2]);
                if (snapResult.info) {
                  showToast('🧲 ' + snapResult.info);
                }
              }
            }
            const nextRot = Math.round(ry);
            const nextScale = [
              Math.max(0.05, Math.round(s.x * 1000) / 1000),
              Math.max(0.05, Math.round(s.y * 1000) / 1000),
              Math.max(0.05, Math.round(s.z * 1000) / 1000)
            ];
            updateModelBoundingStructure(entry.wrapperGroup);
            const updatedModels = (stateRef.current.importedModels || []).map((im) =>
              im.id === gid
                ? {
                  ...im,
                  position: nextPos,
                  rotationYDeg: nextRot,
                  scale: nextScale
                }
                : im
            );
            stateRef.current.importedModels = updatedModels;
            setImportedModels(updatedModels);
            persistWorkspace({ importedModels: updatedModels });
            pushHistoryRef.current?.('Transformare 3D ' + (stateRef.current.gizmoMode || 'Model'));
          }
        } else if (!event.value && stateRef.current.selectedApplianceId) {
          const appId = stateRef.current.selectedApplianceId;
          const appObj = sceneRef.current?.appliancesRootGroup?.children.find(
            (c: any) => c.userData?.applianceId === appId
          );
          if (appObj) {
            const p = appObj.position;
            const r = appObj.rotation;
            const updatedApps = (stateRef.current.appliances || []).map((a) =>
              a.id === appId
                ? {
                  ...a,
                  position: {
                    x: Math.round(p.x * 1000) / 1000,
                    y: Math.round(Math.max(0, p.y) * 1000) / 1000,
                    z: Math.round(p.z * 1000) / 1000
                  },
                  rotation: {
                    x: r.x,
                    y: r.y,
                    z: r.z
                  }
                }
                : a
            );
            stateRef.current.appliances = updatedApps;
            setAppliances(updatedApps);
            persistWorkspace({ appliances: updatedApps });
            pushHistoryRef.current?.('Transformare Electrocasnic');
          }
        }
      });

      // Studio Lighting
      const LIGHT_CENTER = new THREE.Vector3(1.85, 1.15, 1.05);
      const ambientLight = new THREE.AmbientLight(0xfff5e4, 0.85);
      scene.add(ambientLight);

      const mainLight = new THREE.DirectionalLight(0xfff5e4, 1.65);
      mainLight.position.set(2.5, 4.8, 4.2);
      mainLight.target.position.copy(LIGHT_CENTER);
      scene.add(mainLight.target);
      mainLight.castShadow = true;
      const shadowRes = 1024;
      mainLight.shadow.mapSize.width = shadowRes;
      mainLight.shadow.mapSize.height = shadowRes;
      mainLight.shadow.camera.near = 0.5;
      mainLight.shadow.camera.far = 16;
      const d = 4.2;
      mainLight.shadow.camera.left = -d;
      mainLight.shadow.camera.right = d;
      mainLight.shadow.camera.top = d;
      mainLight.shadow.camera.bottom = -d;
      mainLight.shadow.bias = -0.0005;
      scene.add(mainLight);

      const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.65);
      fillLight.position.set(-3.5, 3.0, 2.5);
      scene.add(fillLight);

      const warmWorktopLight = new THREE.PointLight(0xffdca8, 0.9, 3.5);
      warmWorktopLight.position.set(1.5, 1.42, 0.35);
      scene.add(warmWorktopLight);

      // 3D Light Orb Helper
      const lightOrbGroup = new THREE.Group();
      lightOrbGroup.visible = false;
      scene.add(lightOrbGroup);

      const orbMat = new THREE.MeshBasicMaterial({ color: 0xfff5e4 });
      const orbMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 20, 20),
        orbMat
      );
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffd89b,
        transparent: true,
        opacity: 0.32,
        depthWrite: false
      });
      const haloMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.2, 20, 20),
        haloMat
      );
      orbMesh.add(haloMesh);
      lightOrbGroup.add(orbMesh);

      const rayLineMat = new THREE.LineBasicMaterial({
        color: 0xffd89b,
        transparent: true,
        opacity: 0.6,
        depthTest: false
      });
      const rayLineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(),
        LIGHT_CENTER.clone()
      ]);
      const rayLine = new THREE.Line(rayLineGeo, rayLineMat);
      rayLine.renderOrder = 995;
      lightOrbGroup.add(rayLine);

      // Studio Floor & Architectural Grid
      const floorGeo = new THREE.PlaneGeometry(18, 18);
      const floorMat = new THREE.MeshStandardMaterial({
        color: 0x181b21,
        roughness: 0.82,
        metalness: 0.08
      });
      const floorMesh = new THREE.Mesh(floorGeo, floorMat);
      floorMesh.rotation.x = -Math.PI / 2;
      floorMesh.position.set(1.8, -0.002, 1.4);
      floorMesh.receiveShadow = true;
      scene.add(floorMesh);

      const gridHelper = new THREE.GridHelper(12, 24, 0x3b404c, 0x232730);
      gridHelper.position.set(1.8, -0.001, 1.4);
      scene.add(gridHelper);

      // Studio Room Reference Walls (Back & Left Corner)
      const roomWallsGroup = new THREE.Group();
      roomWallsGroup.name = 'studio_room_walls';
      roomWallsGroup.visible = false;

      const wallMat = new THREE.MeshStandardMaterial({
        color: 0x222732,
        roughness: 0.92,
        metalness: 0.04
      });
      const skirtingMat = new THREE.MeshStandardMaterial({
        color: 0x15181f,
        roughness: 0.65,
        metalness: 0.1
      });

      // Back Wall (Width 6.8m, Height 2.8m, Thickness 0.08m)
      const backWallGeo = new THREE.BoxGeometry(6.8, 2.8, 0.08);
      const backWallMesh = new THREE.Mesh(backWallGeo, wallMat);
      backWallMesh.position.set(2.2, 1.4, -0.06);
      backWallMesh.receiveShadow = true;
      roomWallsGroup.add(backWallMesh);

      // Back Skirting
      const backSkirtingGeo = new THREE.BoxGeometry(6.8, 0.09, 0.02);
      const backSkirtingMesh = new THREE.Mesh(backSkirtingGeo, skirtingMat);
      backSkirtingMesh.position.set(2.2, 0.045, -0.01);
      roomWallsGroup.add(backSkirtingMesh);

      // Left Wall (Depth 5.2m, Height 2.8m, Thickness 0.08m)
      const leftWallGeo = new THREE.BoxGeometry(0.08, 2.8, 5.2);
      const leftWallMesh = new THREE.Mesh(leftWallGeo, wallMat);
      leftWallMesh.position.set(-0.36, 1.4, 2.5);
      leftWallMesh.receiveShadow = true;
      roomWallsGroup.add(leftWallMesh);

      // Left Skirting
      const leftSkirtingGeo = new THREE.BoxGeometry(0.02, 0.09, 5.2);
      const leftSkirtingMesh = new THREE.Mesh(leftSkirtingGeo, skirtingMat);
      leftSkirtingMesh.position.set(-0.31, 0.045, 2.5);
      roomWallsGroup.add(leftSkirtingMesh);

      scene.add(roomWallsGroup);

      // 3D Parametric Architectural Room
      const roomRoot = buildArchitecturalRoom(stateRef.current.roomConfig || DEFAULT_ROOM_CONFIG);
      roomRoot.visible = false; // Clean CAD scene by default; enabled via Architectural Room button
      scene.add(roomRoot);

      // Container for Built-in Appliances
      const appliancesRootGroup = new THREE.Group();
      appliancesRootGroup.name = 'appliances_root';
      scene.add(appliancesRootGroup);

      // Container for Imported & Parametric Furniture Models
      const importedRootGroup = new THREE.Group();
      importedRootGroup.name = 'imported_glb_root';
      scene.add(importedRootGroup);

      // Container for 3D Fasteners & Hardware (System 32)
      const fastenersRootGroup = new THREE.Group();
      fastenersRootGroup.name = 'cad_fasteners_root';
      fastenersRootGroup.visible = false;
      scene.add(fastenersRootGroup);

      const importedMap: Record<string, any> = {};
      const importedMeshes: THREE.Mesh[] = [];
      const interactiveMap: Record<string, any> = {};
      const groupContainers: Record<string, THREE.Group> = {};
      const staticTargets: Record<string, any[]> = {};
      const staticZoneAssignments: Record<string, any> = {};
      const interactiveMeshes: THREE.Mesh[] = [];
      const paintableMeshes: THREE.Mesh[] = [];
      const allKitchenMeshes: THREE.Mesh[] = [];
      const edgeLines: THREE.LineSegments[] = [];

      const dimsRootGroup = new THREE.Group();
      dimsRootGroup.visible = false;
      scene.add(dimsRootGroup);

      const staticDimsGroup = new THREE.Group();
      dimsRootGroup.add(staticDimsGroup);
      buildStaticDimensions(staticDimsGroup);

      const partDimsGroup = new THREE.Group();
      dimsRootGroup.add(partDimsGroup);

      const tapeDimsGroup = new THREE.Group();
      dimsRootGroup.add(tapeDimsGroup);

      const tapeSnapIndicator = createTapeSnapIndicator();
      dimsRootGroup.add(tapeSnapIndicator);

      const ctx = {
        payload,
        scene,
        roomWallsGroup,
        camera,
        renderer,
        controls,
        transformControls,
        floorMesh,
        LIGHT_CENTER,
        ambientLight,
        mainLight,
        fillLight,
        warmWorktopLight,
        lightOrbGroup,
        orbMesh,
        orbMat,
        haloMat,
        rayLineGeo,
        rayLineMat,
        groupContainers,
        interactiveMap,
        interactiveMeshes,
        paintableMeshes,
        allKitchenMeshes,
        edgeLines,
        roomRoot,
        appliancesRootGroup,
        importedRootGroup,
        fastenersRootGroup,
        importedMap,
        importedMeshes,
        staticTargets,
        staticZoneAssignments,
        dimsRootGroup,
        staticDimsGroup,
        partDimsGroup,
        tapeDimsGroup,
        tapeSnapIndicator,
        tapePointA: null as THREE.Vector3 | null,
        tapePreviewLine: null as THREE.Line | null,
        hoveredGroupId: null,
        selectedPartId: null,
        camAnim: null,
        isRestoring: false,
        needsShadowUpdate: true
      };
      sceneRef.current = ctx;

      const initPreset = CAM_PRESETS.overview;
      const portraitScale = window.innerHeight > window.innerWidth ? 1.25 : 1.0;
      const tVec = new THREE.Vector3(...initPreset.target);
      const pVec = new THREE.Vector3(...initPreset.pos);
      if (portraitScale > 1.0) {
        const dir = pVec.clone().sub(tVec).multiplyScalar(portraitScale);
        pVec.copy(tVec).add(dir);
      }
      camera.position.copy(pVec);
      controls.target.copy(tVec);

      // Restore persisted workspace from IndexedDB / localStorage
      ctx.isRestoring = true;
      const saved = await readPersistedData();
      let restoredMats = [INITIAL_WHITE_MAT];
      if (saved && saved.version === 1) {
        if (saved.lang && I18N[saved.lang]) {
          setLang(saved.lang);
          stateRef.current.lang = saved.lang;
        }
        if (Array.isArray(saved.materials)) {
          restoredMats = [];
          for (const sm of saved.materials) {
            let tex = null;
            if (sm.type === 'texture' && sm.dataUrl) {
              tex = await createTextureFromDataUrl(sm.dataUrl);
            }
            restoredMats.push({
              id: sm.id,
              name: sm.name,
              type: sm.type || 'color',
              colorHex: sm.colorHex || '#ffffff',
              dataUrl: sm.dataUrl || null,
              thumbCss: sm.thumbCss || sm.colorHex || DEFAULT_WHITE_HEX,
              texture: tex,
              scale: typeof sm.scale === 'number' ? sm.scale : 1.0,
              rotate90: Boolean(sm.rotate90),
              finishIdx: typeof sm.finishIdx === 'number' ? sm.finishIdx : 0
            });
          }
        }
        setMaterials(restoredMats);
        stateRef.current.materials = restoredMats;

        const nextActiveId = restoredMats.some(
          (m) => m.id === saved.activeCustomMatId
        )
          ? saved.activeCustomMatId
          : restoredMats[0]
            ? restoredMats[0].id
            : null;
        setActiveMatId(nextActiveId);
        stateRef.current.activeMatId = nextActiveId;

        if (saved.partAssignments) {
          for (const [pid, matId] of Object.entries(saved.partAssignments)) {
            const matEntry = restoredMats.find((m) => m.id === matId);
            const item = interactiveMap[pid];
            if (item && matEntry) {
              item.assignedMatId = matEntry.id;
              const targets = item.facadeMeshes.length
                ? item.facadeMeshes
                : item.meshes;
              for (const m of targets) applyMatEntryToMesh(m, matEntry, false);
            }
          }
        }

        if (saved.staticZoneAssignments) {
          for (const [zKey, matId] of Object.entries(
            saved.staticZoneAssignments
          )) {
            const matEntry = restoredMats.find((m) => m.id === matId);
            if (matEntry && staticTargets[zKey]) {
              staticZoneAssignments[zKey] = matEntry.id;
              for (const m of staticTargets[zKey]) {
                applyMatEntryToMesh(m, matEntry, false);
              }
            }
          }
        }

        if (saved.openParts) {
          for (const [pid, isOpenVal] of Object.entries(saved.openParts)) {
            const item = interactiveMap[pid];
            if (item && isOpenVal) {
              item.isOpen = true;
              item.target = 1;
              item.progress = 1;
              const spec = item.spec;
              if (spec.type === 'slide') {
                item.outer.position.set(
                  spec.delta[0],
                  spec.delta[1],
                  spec.delta[2]
                );
              } else if (spec.type === 'rotate') {
                const rad = THREE.MathUtils.degToRad(spec.angle);
                item.outer.rotation.set(
                  spec.axis === 'x' ? rad : 0,
                  spec.axis === 'y' ? rad : 0,
                  spec.axis === 'z' ? rad : 0
                );
              }
            }
          }
        }

        if (saved.lightState) {
          const mergedLight = { ...INITIAL_LIGHT_STATE, ...saved.lightState };
          setLightState(mergedLight);
          stateRef.current.lightState = mergedLight;
        }

        if (saved.roomConfig) {
          setRoomConfig(saved.roomConfig);
          stateRef.current.roomConfig = saved.roomConfig;
          if (ctx.roomRoot) {
            scene.remove(ctx.roomRoot);
            const newRoom = buildArchitecturalRoom(saved.roomConfig);
            scene.add(newRoom);
            ctx.roomRoot = newRoom;
          }
        }

        if (Array.isArray(saved.appliances) && saved.appliances.length > 0) {
          setAppliances(saved.appliances);
          stateRef.current.appliances = saved.appliances;
          for (const app of saved.appliances) {
            const mesh = buildAppliance3DModel(app);
            ctx.appliancesRootGroup.add(mesh);
          }
        }

        // Restore Imported .GLB Models from IndexedDB
        if (Array.isArray(saved.importedModels) && saved.importedModels.length) {
          const restoredGlbs = [];
          for (const sim of saved.importedModels) {
            if (sim.isCadAssembly && sim.cadAssembly) {
              const mounted = mountCadAssemblyIntoScene(
                sim.cadAssembly,
                {
                  position: sim.position,
                  rotationYDeg: sim.rotationYDeg,
                  scale: sim.scale
                },
                restoredMats,
                sim.subParts
              );
              if (mounted) restoredGlbs.push(mounted);
              continue;
            }
            if (!sim.b64Data) continue;
            // Guard: Automatically purge legacy corrupt models created with broken parser
            const isCorruptedLegacy =
              sim.metrics?.polyCount === 42221 ||
              ((sim.metrics?.drawCalls || 0) === 10 && (sim.metrics?.polyCount || 0) > 40000) ||
              (Math.abs((sim.baseDimsCm?.w || 0) - 99.6) < 2.0 && Math.abs((sim.baseDimsCm?.h || 0) - 99.1) < 2.0) ||
              (Math.abs((sim.baseDimsCm?.w || 0) - 483.4) < 5.0 && ((sim.metrics?.polyCount || 0) > 40000 || (sim.metrics?.drawCalls || 0) <= 10)) ||
              ((sim.metrics?.drawCalls || 0) === 223 && Math.abs((sim.baseDimsCm?.d || 0) - 344.7) < 3.0);
            if (isCorruptedLegacy) {
              console.warn('Eliminat modelul vechi corupt din memoria IndexedDB:', sim.name);
              continue;
            }
            glbBinaryCacheRef.current.set(sim.id, sim.b64Data);
            try {
              const buf = base64ToArrayBuffer(sim.b64Data);
              const mounted = await mountParsedGlbIntoScene(
                buf,
                sim.b64Data,
                sim.id,
                sim.name,
                {
                  position: sim.position,
                  rotationYDeg: sim.rotationYDeg,
                  scale: sim.scale
                },
                sim.subParts,
                restoredMats
              );
              if (mounted) {
                mounted.isParametric = Boolean(sim.isParametric);
                mounted.parametricConfig = sim.parametricConfig || null;
                restoredGlbs.push(mounted);
              }
            } catch (e) {
              console.warn('Failed to restore imported GLB:', e);
            }
          }
          setImportedModels(restoredGlbs);
          stateRef.current.importedModels = restoredGlbs;
          if (restoredGlbs.length > 0) {
            setSelectedGlbId(restoredGlbs[0].id);
            stateRef.current.selectedGlbId = restoredGlbs[0].id;
          } else {
            setSelectedGlbId(null);
            stateRef.current.selectedGlbId = null;
          }
          if (restoredGlbs.length !== saved.importedModels.length) {
            persistWorkspace({ importedModels: restoredGlbs });
          }
        }
      }
      ctx.isRestoring = false;
      syncPartsMetaToReact();
      setLoading(false);

      // Register initial base state in undo/redo stack
      const baseSnap = captureSnapshotRef.current?.('Stare inițială');
      if (baseSnap) {
        resetHistoryRef.current?.(baseSnap);
      }

      // Raycasting & Pointer Events
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      const activePointers = new Set();
      let hadMultiTouch = false;
      let pointerDownPos = { x: 0, y: 0 };
      let pointerDownTime = 0;

      function setHoveredGroup3D(gid) {
        if (ctx.hoveredGroupId === gid) return;
        if (ctx.hoveredGroupId && interactiveMap[ctx.hoveredGroupId]) {
          for (const m of interactiveMap[ctx.hoveredGroupId].meshes) {
            if (m.material && m.material.emissive && m.userData.matIdx !== 9) {
              m.material.emissive.setHex(0x000000);
              m.material.emissiveIntensity = 0;
            }
          }
        }
        ctx.hoveredGroupId = gid;
        if (ctx.hoveredGroupId && interactiveMap[ctx.hoveredGroupId]) {
          for (const m of interactiveMap[ctx.hoveredGroupId].meshes) {
            if (m.material && m.material.emissive && m.userData.matIdx !== 9) {
              m.material.emissive.setHex(
                stateRef.current.paintModeActive ? 0xa855f7 : 0xd4a359
              );
              m.material.emissiveIntensity = 0.25;
            }
          }
        }
      }
      (ctx as any).setHoveredGroup3D = setHoveredGroup3D;

      // Fast Hierarchical Scene Raycaster
      const intersectAcceleratedTargets = (
        rc: THREE.Raycaster,
        rawTargets: THREE.Mesh[]
      ): THREE.Intersection[] => {
        const directMeshes: THREE.Mesh[] = [];
        const candidateGlbMeshes: THREE.Mesh[] = [];

        // 1. Fast Bounding Box Pre-Check for Imported GLB Models (< 0.001 ms)
        for (const impId in importedMap) {
          const entry = importedMap[impId];
          if (!entry || !entry.wrapperGroup || !entry.wrapperGroup.visible) continue;
          let worldBox = entry.wrapperGroup.userData.worldBox;
          if (!worldBox) {
            worldBox = updateModelBoundingStructure(entry.wrapperGroup);
          }

          // Expand model outer box by 2.0m so open doors, drawers, flaps, and all margins are captured
          const testOuterBox =
            entry.wrapperGroup.userData._expandedWorldBox ||
            (entry.wrapperGroup.userData._expandedWorldBox = worldBox
              .clone()
              .expandByScalar(2.0));

          if (rc.ray.intersectsBox(testOuterBox)) {
            // Include all visible meshes of this model for accurate Three.js raycasting
            for (let i = 0; i < entry.meshes.length; i++) {
              const m = entry.meshes[i];
              if (m.visible) {
                candidateGlbMeshes.push(m);
              }
            }
          }
        }

        // 2. Direct meshes (cabinets, doors, static zones)
        for (const m of rawTargets) {
          if (!m.userData.importedModelId && m.visible) {
            directMeshes.push(m);
          }
        }

        const activeCandidates = [...directMeshes, ...candidateGlbMeshes];
        if (activeCandidates.length === 0) return [];
        return rc.intersectObjects(activeCandidates, false);
      };

      hoverRaf = null;
      let lastPointerEvent = null;
      let lastHoverCheckTime = 0;

      const runHoverCheck = () => {
        hoverRaf = null;
        if (!lastPointerEvent || disposed) return;

        // Skip hover checks while orbiting camera, panning or dragging gizmo
        if (
          activePointers.size > 0 ||
          (controls && (controls as any).state !== -1) ||
          (transformControls && (transformControls as any).dragging)
        ) {
          updateTooltipDOM(false);
          return;
        }

        const now = performance.now();
        if (now - lastHoverCheckTime < 28) return; // Cap at ~35 Hz max
        lastHoverCheckTime = now;

        const e = lastPointerEvent;

        pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
        pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;

        const {
          dimsEnabled: curDims,
          dimMode: curDimMode,
          paintModeActive: curPaint,
          placeOnSurfaceMode: curPlaceSurface,
          lang: curLang,
          materials: curMats,
          activeMatId: curActiveMatId
        } = stateRef.current;

        if ((curDims && curDimMode === 'tape') || curPlaceSurface) {
          renderer.domElement.style.cursor = 'crosshair';
          updateTooltipDOM(false);

          if (curDims && curDimMode === 'tape') {
            raycaster.setFromCamera(pointer, camera);
            const allTargets: THREE.Mesh[] = [
              ...allKitchenMeshes,
              ...importedMeshes,
              ...(ctx.floorMesh ? [ctx.floorMesh] : []),
              ...(ctx.roomWallsGroup ? (ctx.roomWallsGroup.children.filter((c: any) => c.isMesh) as THREE.Mesh[]) : [])
            ];
            const hits = intersectAcceleratedTargets(raycaster, allTargets);
            if (hits.length > 0) {
              const snap = resolveTapeSnapPoint(hits[0]);
              let finalPoint = snap.point;
              let axisLock: TapeLockedAxis = null;

              if (ctx.tapePointA && lastPointerEvent?.shiftKey) {
                const locked = applyTapeAxisLock(ctx.tapePointA, snap.point);
                finalPoint = locked.point;
                axisLock = locked.axis;
              }
              setTapeLockedAxis(axisLock);
              updateTapeSnapIndicator(
                ctx.tapeSnapIndicator,
                { point: finalPoint, snapType: snap.snapType },
                camera
              );
              setTapeSnapType(snap.snapType);

              if (ctx.tapePointA) {
                const livePt = finalPoint;
                setTapeLiveDistCm(ctx.tapePointA.distanceTo(livePt) * 100.0);
                if (!ctx.tapePreviewLine) {
                  const geo = new THREE.BufferGeometry().setFromPoints([ctx.tapePointA, livePt]);
                  const mat = new THREE.LineDashedMaterial({
                    color: 0xf43f5e,
                    dashSize: 0.04,
                    gapSize: 0.02,
                    depthTest: false,
                    depthWrite: false,
                    transparent: true,
                    opacity: 0.9
                  });
                  const line = new THREE.Line(geo, mat);
                  line.computeLineDistances();
                  line.renderOrder = 998;
                  line.raycast = () => {};
                  ctx.tapePreviewLine = line;
                  tapeDimsGroup.add(line);
                } else {
                  ctx.tapePreviewLine.geometry.setFromPoints([ctx.tapePointA, livePt]);
                  ctx.tapePreviewLine.computeLineDistances();
                }
              } else {
                setTapeLiveDistCm(null);
              }
            } else {
              updateTapeSnapIndicator(ctx.tapeSnapIndicator, null);
              setTapeLiveDistCm(null);
            }
          }
          return;
        }
        updateTapeSnapIndicator(ctx.tapeSnapIndicator, null);

        raycaster.setFromCamera(pointer, camera);
        const targetList = curPaint
          ? paintableMeshes
          : [...importedMeshes, ...interactiveMeshes];
        const hits = intersectAcceleratedTargets(raycaster, targetList);

        if (hits.length > 0) {
          const hitMesh = hits[0].object;
          const gid = hitMesh.userData.groupId;
          const impId = hitMesh.userData.importedModelId;
          const dict = I18N[curLang] || I18N.ro;
          const activeMat =
            curMats.find((m) => m.id === curActiveMatId) || curMats[0] || null;
          const activeMatLabel = activeMat ? activeMat.name : 'Alb (Default)';

          if (impId && importedMap[impId]) {
            setHoveredGroup3D(null);
            renderer.domElement.style.cursor = 'pointer';
            const impEntry = stateRef.current.importedModels.find(
              (x) => x.id === impId
            );
            const impName = impEntry
              ? impEntry.name
              : importedMap[impId].name;
            const subIdx = hitMesh.userData.subMeshIdx;
            const sp =
              impEntry && impEntry.subParts ? impEntry.subParts[subIdx] : null;
            const hasMech = sp && sp.mechType && sp.mechType !== 'none';
            const mechLabel = hasMech ? dict[`mech_${sp.mechType}`] || '' : '';

            const boxSizeM = hitMesh.userData.boxM?.size;
            const customScl = Array.isArray(sp?.customScale) ? sp.customScale : [1, 1, 1];
            const partDimsStr = boxSizeM
              ? `${Math.round(boxSizeM.x * customScl[0] * 1000)} × ${Math.round(
                  boxSizeM.y * customScl[1] * 1000
                )} × ${Math.round(boxSizeM.z * customScl[2] * 1000)} mm`
              : impEntry
                ? `${fmtCm(impEntry.baseDimsCm.w * impEntry.scale[0])} × ${fmtCm(
                    impEntry.baseDimsCm.h * impEntry.scale[1]
                  )} × ${fmtCm(impEntry.baseDimsCm.d * impEntry.scale[2])} cm`
                : '';

            const dimsText = `📏 ${partDimsStr}${mechLabel ? ` • ${mechLabel}` : ''}`;

            const subText = curPaint
              ? `${dict.clickToPaint}${activeMatLabel}`
              : hasMech
                ? `${sp.isOpen ? dict.clickToClose : dict.clickToOpen} • Click Dreapta: Editează Piesa`
                : 'Click Dreapta: Setează Ușă/Sertar / Editează Piesa';

            updateTooltipDOM(
              true,
              e.clientX,
              e.clientY,
              sp ? `📦 ${impName} — #${subIdx + 1} ${sp.name}` : `📦 ${impName}`,
              dimsText,
              subText
            );
            return;
          } else if (interactiveMap[gid]) {
            setHoveredGroup3D(gid);
            if (curDims) update3DDimensionsDisplay(gid);
            const item = interactiveMap[gid];
            renderer.domElement.style.cursor = 'pointer';
            updateTooltipDOM(
              true,
              e.clientX,
              e.clientY,
              getSpecTitle(item.spec, curLang),
              `📏 ${formatPartDimsText(item.dimsCm, curLang)}`,
              curPaint
                ? `${dict.clickToPaint}${activeMatLabel}`
                : item.isOpen
                  ? dict.clickToClose
                  : dict.clickToOpen
            );
            return;
          } else if (curPaint && hitMesh.userData.staticZone) {
            setHoveredGroup3D(null);
            renderer.domElement.style.cursor = 'pointer';
            updateTooltipDOM(
              true,
              e.clientX,
              e.clientY,
              hitMesh.userData.staticZone.toUpperCase(),
              '',
              `${dict.clickToPaint}${activeMatLabel}`
            );
            return;
          }
        }

        setHoveredGroup3D(null);
        if (curDims) update3DDimensionsDisplay(ctx.selectedPartId);
        renderer.domElement.style.cursor = 'grab';
        updateTooltipDOM(false);
      };

      let longPressTimer: any = null;
      let longPressTriggered = false;
      const clearLongPress = () => {
        if (longPressTimer) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
        }
      };

      const onPointerMove = (e) => {
        if (e.pointerType === 'touch') {
          if (longPressTimer) {
            const dx = e.clientX - pointerDownPos.x;
            const dy = e.clientY - pointerDownPos.y;
            if (Math.hypot(dx, dy) > 12) {
              clearLongPress();
            }
          }
          return;
        }
        if (activePointers.size > 0) return;
        lastPointerEvent = e;
        if (tooltipRef.current && tooltipRef.current.classList.contains('visible')) {
          tooltipRef.current.style.left = `${e.clientX}px`;
          tooltipRef.current.style.top = `${e.clientY}px`;
        }
        if (!hoverRaf) {
          hoverRaf = requestAnimationFrame(runHoverCheck);
        }
      };

      const onPointerDown = (e) => {
        if (hoverRaf) {
          cancelAnimationFrame(hoverRaf);
          hoverRaf = null;
        }
        updateTooltipDOM(false);
        if (e.button === 0) {
          setPartContextMenu(null);
        }
        activePointers.add(e.pointerId);
        if (activePointers.size > 1) {
          hadMultiTouch = true;
          clearLongPress();
          return;
        }
        hadMultiTouch = false;
        longPressTriggered = false;
        pointerDownPos = { x: e.clientX, y: e.clientY };
        pointerDownTime = performance.now();

        // Smartphone / Tablet Touch Long-Press (480ms hold) -> Opens 3D CAD Part Editor
        if (e.pointerType === 'touch') {
          clearLongPress();
          const downX = e.clientX;
          const downY = e.clientY;
          longPressTimer = setTimeout(() => {
            longPressTimer = null;
            if (hadMultiTouch || transformControls.dragging) return;
            pointer.x = (downX / window.innerWidth) * 2 - 1;
            pointer.y = -(downY / window.innerHeight) * 2 + 1;
            raycaster.setFromCamera(pointer, camera);

            const lpHits = intersectAcceleratedTargets(
              raycaster,
              [...importedMeshes, ...interactiveMeshes]
            );
            if (lpHits.length > 0) {
              const hitObj = lpHits[0].object;
              if (
                hitObj.userData.importedModelId &&
                typeof hitObj.userData.subMeshIdx === 'number'
              ) {
                longPressTriggered = true;
                if (typeof navigator !== 'undefined' && navigator.vibrate) {
                  navigator.vibrate(25);
                }
                const impId = hitObj.userData.importedModelId;
                const clickedSubIdx = hitObj.userData.subMeshIdx;
                setSelectedGlbId(impId);
                setSelectedSubPart({ modelId: impId, subIdx: clickedSubIdx });
                setPartContextMenu({
                  x: downX,
                  y: downY,
                  modelId: impId,
                  subIdx: clickedSubIdx
                });
              }
            }
          }, 480);
        }
      };

      const onPointerCancel = (e) => {
        clearLongPress();
        activePointers.delete(e.pointerId);
      };

      const onContextMenu = (e) => {
        e.preventDefault();
      };

      const onPointerUp = (e) => {
        clearLongPress();
        activePointers.delete(e.pointerId);
        if (hadMultiTouch || longPressTriggered) return;
        if (transformControls.dragging) return;

        const dx = e.clientX - pointerDownPos.x;
        const dy = e.clientY - pointerDownPos.y;
        const dist = Math.hypot(dx, dy);
        const dt = performance.now() - pointerDownTime;
        const maxDist = e.pointerType === 'touch' ? 14 : 6;

        // Right-Click (Button 2): Open 3D CAD Part Context Menu on any clicked sub-mesh
        if (e.button === 2) {
          if (dist < maxDist && dt < 650) {
            pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
            pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
            raycaster.setFromCamera(pointer, camera);

            const rcHits = intersectAcceleratedTargets(
              raycaster,
              [...importedMeshes, ...interactiveMeshes]
            );
            if (rcHits.length > 0) {
              const hitObj = rcHits[0].object;
              if (
                hitObj.userData.importedModelId &&
                typeof hitObj.userData.subMeshIdx === 'number'
              ) {
                const impId = hitObj.userData.importedModelId;
                const clickedSubIdx = hitObj.userData.subMeshIdx;
                setSelectedGlbId(impId);
                setSelectedSubPart({ modelId: impId, subIdx: clickedSubIdx });
                setPartContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  modelId: impId,
                  subIdx: clickedSubIdx
                });
                return;
              }
            }
            setPartContextMenu(null);
          }
          return;
        }

        if (dist < maxDist && dt < 500) {
          pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
          pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
          raycaster.setFromCamera(pointer, camera);

          const {
            dimsEnabled: curDims,
            dimMode: curDimMode,
            paintModeActive: curPaint,
            placeOnSurfaceMode: curPlaceSurface,
            selectedGlbId: curSelGlbId,
            materials: curMats,
            activeMatId: curActiveMatId,
            xrayActive: curXray,
            lang: curLang
          } = stateRef.current;

          // 0. Click-on-Surface to Place Selected .GLB Model
          if (curPlaceSurface && curSelGlbId && importedMap[curSelGlbId]) {
            const surfaceHits = raycaster.intersectObjects(
              [floorMesh, ...allKitchenMeshes],
              false
            );
            if (surfaceHits.length > 0) {
              const pt = surfaceHits[0].point;
              const nextPos = [
                Math.round(pt.x * 1000) / 1000,
                Math.round(Math.max(0, pt.y) * 1000) / 1000,
                Math.round(pt.z * 1000) / 1000
              ];
              importedMap[curSelGlbId].wrapperGroup.position.set(
                nextPos[0],
                nextPos[1],
                nextPos[2]
              );
              updateModelBoundingStructure(importedMap[curSelGlbId].wrapperGroup);
              setImportedModels((prev) => {
                const updated = prev.map((im) =>
                  im.id === curSelGlbId ? { ...im, position: nextPos } : im
                );
                persistWorkspace({ importedModels: updated });
                return updated;
              });
              setPlaceOnSurfaceMode(false);
              showToast(
                `📍 Model plasat la X:${(nextPos[0] * 100).toFixed(
                  0
                )} Y:${(nextPos[1] * 100).toFixed(0)} Z:${(
                  nextPos[2] * 100
                ).toFixed(0)} cm`
              );
              pushHistoryRef.current?.('Plasare Model 3D');
            }
            return;
          }

          // 1. Tape Measure Mode (Measure between 2 points on any 3D furniture surface)
          if (curDims && curDimMode === 'tape') {
            const allTargets: THREE.Mesh[] = [
              ...allKitchenMeshes,
              ...importedMeshes,
              ...(ctx.floorMesh ? [ctx.floorMesh] : []),
              ...(ctx.roomWallsGroup ? (ctx.roomWallsGroup.children.filter((c: any) => c.isMesh) as THREE.Mesh[]) : [])
            ];
            const allHits = intersectAcceleratedTargets(
              raycaster,
              allTargets
            );
            if (allHits.length > 0) {
              const snap = resolveTapeSnapPoint(allHits[0]);
              const hitPoint = snap.point;
              if (!ctx.tapePointA) {
                ctx.tapePointA = hitPoint.clone();
                tapeDimsGroup.add(createPinMarker(ctx.tapePointA, snap.snapType === 'vertex' ? 0xf59e0b : snap.snapType === 'edge' ? 0x38bdf8 : 0xf43f5e));
                setTapeHasPointA(true);
                setTapeMeasurement(null);
                setTapeLiveDistCm(0);
                showToast(curLang === 'ro' ? '📍 Punctul 1 marcat! Dă click pe al 2-lea punct' : '📍 Point 1 set! Click 2nd point to measure');
              } else {
                const locked = e?.shiftKey
                  ? applyTapeAxisLock(ctx.tapePointA, hitPoint)
                  : null;
                const ptB = locked ? locked.point : hitPoint.clone();
                setTapeLockedAxis(null);
                if (ctx.tapePreviewLine) {
                  tapeDimsGroup.remove(ctx.tapePreviewLine);
                  ctx.tapePreviewLine = null;
                }
                tapeDimsGroup.add(createPinMarker(ptB, snap.snapType === 'vertex' ? 0xf59e0b : snap.snapType === 'edge' ? 0x38bdf8 : 0xf43f5e));
                const distCm = ctx.tapePointA.distanceTo(ptB) * 100.0;
                const dxCm = Math.abs(ptB.x - ctx.tapePointA.x) * 100.0;
                const dyCm = Math.abs(ptB.y - ctx.tapePointA.y) * 100.0;
                const dzCm = Math.abs(ptB.z - ctx.tapePointA.z) * 100.0;
                const distMm = Math.round(distCm * 10);
                const labelStr = `${fmtCm(distCm)} cm (${distMm} mm)`;

                addCadDimLine(
                  tapeDimsGroup,
                  ctx.tapePointA.clone(),
                  ptB.clone(),
                  labelStr,
                  'rose',
                  new THREE.Vector3(0, 1, 0),
                  0.035,
                  1.05
                );

                setTapeMeasurement({ labelStr, distCm, distMm, dxCm, dyCm, dzCm });
                setTapeLiveDistCm(null);
                showToast(`📏 ${curLang === 'ro' ? 'Distanță' : 'Distance'}: ${labelStr}`);
                setTapeHasPointA(false);
                ctx.tapePointA = null;
              }
            }
            return;
          }

          // 2. 3D Click-to-Paint Mode (Works on both Kitchen & Imported .GLB Models!)
          if (curPaint) {
            const paintHits = intersectAcceleratedTargets(raycaster, paintableMeshes);
            if (paintHits.length > 0) {
              const hitMesh = paintHits[0].object;
              const gid = hitMesh.userData.groupId;
              const impId = hitMesh.userData.importedModelId;
              const subIdx = hitMesh.userData.subMeshIdx;
              const activeMat =
                curMats.find((m) => m.id === curActiveMatId) ||
                curMats[0] ||
                null;
              const dict = I18N[curLang] || I18N.ro;

              if (impId && importedMap[impId] && activeMat) {
                applyMatEntryToMesh(hitMesh, activeMat, curXray);
                setSelectedGlbId(impId);
                setImportedModels((prev) => {
                  const updated = prev.map((im) => {
                    if (im.id !== impId) return im;
                    const nextSubs = (im.subParts || []).map((sp) =>
                      sp.subIdx === subIdx
                        ? {
                          ...sp,
                          assignedMatId: activeMat.id,
                          colorHex: activeMat.colorHex || sp.colorHex
                        }
                        : sp
                    );
                    return { ...im, subParts: nextSubs };
                  });
                  persistWorkspace({ importedModels: updated });
                  return updated;
                });
                showToast(`🎨 ${dict.appliedToast}${activeMat.name}`);
                pushHistoryRef.current?.('Vopsire Model GLB');
              } else if (interactiveMap[gid] && activeMat) {
                const item = interactiveMap[gid];
                item.assignedMatId = activeMat.id;
                const targets = item.facadeMeshes.length
                  ? item.facadeMeshes
                  : item.meshes;
                for (const m of targets) {
                  applyMatEntryToMesh(m, activeMat, curXray);
                }
                syncPartsMetaToReact();
                persistWorkspace();
                showToast(
                  `🎨 ${getSpecTitle(item.spec, curLang)} → ${activeMat.name}`
                );
                pushHistoryRef.current?.('Vopsire ' + getSpecTitle(item.spec, curLang));
              } else if (hitMesh.userData.staticZone && activeMat) {
                const zKey = hitMesh.userData.staticZone;
                staticZoneAssignments[zKey] = activeMat.id;
                for (const m of staticTargets[zKey] || []) {
                  applyMatEntryToMesh(m, activeMat, curXray);
                }
                persistWorkspace();
                showToast(`🎨 ${dict.appliedToast}${activeMat.name}`);
                pushHistoryRef.current?.('Vopsire Zonă ' + zKey);
              }
            }
            return;
          }

          // 3. Normal Click: Check Imported .GLB Models first (Open/Close Door/Drawer or Select & Show 3D Gizmo), then Kitchen Doors/Drawers
          const hits = intersectAcceleratedTargets(
            raycaster,
            [...importedMeshes, ...interactiveMeshes]
          );
          if (hits.length > 0) {
            const hitObj = hits[0].object;
            if (hitObj.userData.importedModelId) {
              const impId = hitObj.userData.importedModelId;
              const clickedSubIdx = hitObj.userData.subMeshIdx;
              setSelectedGlbId(impId);
              if (typeof clickedSubIdx === 'number') {
                setSelectedSubPart({ modelId: impId, subIdx: clickedSubIdx });
              }
              if (hitObj.userData?.cadPartId) {
                setSelectedCadPartId(hitObj.userData.cadPartId);
              }

              const parsedEntry = importedMap[impId];
              const impRecord = stateRef.current.importedModels.find(
                (x) => x.id === impId
              );
              if (parsedEntry && impRecord && Array.isArray(impRecord.subParts)) {
                const followers = buildFollowerMap(
                  parsedEntry.meshes,
                  impRecord.subParts
                );
                let targetSubIdx =
                  impRecord.subParts[clickedSubIdx]?.mechType &&
                    impRecord.subParts[clickedSubIdx].mechType !== 'none'
                    ? clickedSubIdx
                    : followers[clickedSubIdx] !== undefined
                      ? followers[clickedSubIdx]
                      : null;

                // Fallback: If clicked submesh belongs to a CAD anim block, find its leader
                if (targetSubIdx === null && hitObj.userData?.cadAnimBlockId) {
                  const bId = hitObj.userData.cadAnimBlockId;
                  const leaderIdx = parsedEntry.meshes.findIndex(
                    (m, idx) =>
                      (m.userData?.cadAnimBlockId === bId ||
                        m.userData?.cadAnim?.blockId === bId) &&
                      impRecord.subParts[idx]?.mechType &&
                      impRecord.subParts[idx].mechType !== 'none'
                  );
                  if (leaderIdx !== -1) {
                    targetSubIdx = leaderIdx;
                  }
                }

                if (targetSubIdx !== null && parsedEntry.meshes[targetSubIdx]) {
                  const curSp = impRecord.subParts[targetSubIdx];
                  const nextOpen = !curSp.isOpen;
                  parsedEntry.meshes[targetSubIdx].userData.mechTarget = nextOpen
                    ? 1
                    : 0;
                  setImportedModels((prev) => {
                    const updated = prev.map((im) => {
                      if (im.id !== impId) return im;
                      const nextSubs = (im.subParts || []).map((sp) =>
                        sp.subIdx === targetSubIdx
                          ? { ...sp, isOpen: nextOpen }
                          : sp
                      );
                      return { ...im, subParts: nextSubs };
                    });
                    persistWorkspace({ importedModels: updated });
                    return updated;
                  });
                  pushHistoryRef.current?.('Comutare Ușă/Sertar GLB');
                }
              }
              return;
            }
            const gid = hitObj.userData.groupId;
            if ((ctx as any).toggleInteractivePart) {
              (ctx as any).toggleInteractivePart(gid, null, true);
            }
          } else {
            setSelectedSubPart(null);
          }
        }
      };

      renderer.domElement.addEventListener('pointermove', onPointerMove);
      renderer.domElement.addEventListener('pointerdown', onPointerDown);
      renderer.domElement.addEventListener('pointercancel', onPointerCancel);
      renderer.domElement.addEventListener('pointerup', onPointerUp);
      renderer.domElement.addEventListener('contextmenu', onContextMenu);
      onGlobalPointerUp = () => activePointers.clear();
      window.addEventListener('pointerup', onGlobalPointerUp);

      const onResize = () => {
        const portrait = window.innerHeight > window.innerWidth;
        camera.fov = portrait ? 52 : 42;
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
      };
      window.addEventListener('resize', onResize);

      let lastTime = performance.now();
      const animate = (now) => {
        if (disposed) return;
        animFrameId = requestAnimationFrame(animate);
        const dt = Math.min((now - lastTime) / 1000, 0.1);
        lastTime = now;

        if (ctx.camAnim) {
          const u = Math.min(
            (now - ctx.camAnim.startTime) / ctx.camAnim.duration,
            1
          );
          const e = easeInOutCubic(u);
          camera.position.lerpVectors(
            ctx.camAnim.startPos,
            ctx.camAnim.endPos,
            e
          );
          controls.target.lerpVectors(
            ctx.camAnim.startTarget,
            ctx.camAnim.endTarget,
            e
          );
          if (u >= 1) ctx.camAnim = null;
        }

        const speed = 2.6;
        let activePartAnimating = false;
        for (const id in interactiveMap) {
          const item = interactiveMap[id];
          if (Math.abs(item.progress - item.target) > 0.0005) {
            if (item.progress < item.target) {
              item.progress = Math.min(1, item.progress + speed * dt);
            } else {
              item.progress = Math.max(0, item.progress - speed * dt);
            }
            const eased = easeInOutCubic(item.progress);
            const spec = item.spec;
            if (spec.type === 'slide') {
              item.outer.position.set(
                spec.delta[0] * eased,
                spec.delta[1] * eased,
                spec.delta[2] * eased
              );
            } else if (spec.type === 'rotate') {
              const rad = THREE.MathUtils.degToRad(spec.angle * eased);
              item.outer.rotation.set(
                spec.axis === 'x' ? rad : 0,
                spec.axis === 'y' ? rad : 0,
                spec.axis === 'z' ? rad : 0
              );
            }
            if (id === ctx.selectedPartId || id === ctx.hoveredGroupId) {
              activePartAnimating = true;
            }
          }
        }

        // Animate Imported .GLB Mechanisms & Native glTF Animations
        let anyGlbAnimating = false;
        for (const impId in importedMap) {
          const entry = importedMap[impId];
          if (entry.mixer && entry.animActions && entry.animActions.length > 0) {
            let isActionRunning = false;
            for (const act of entry.animActions) {
              if (act.isRunning()) {
                isActionRunning = true;
                break;
              }
            }
            if (isActionRunning) {
              entry.mixer.update(dt);
              anyGlbAnimating = true;
            }
          }
          let glbMechChanged = false;
          for (const m of entry.meshes) {
            const prog = m.userData.mechProgress || 0;
            const targ = m.userData.mechTarget || 0;
            if (Math.abs(prog - targ) > 0.0005) {
              if (prog < targ) {
                m.userData.mechProgress = Math.min(1, prog + speed * dt);
              } else {
                m.userData.mechProgress = Math.max(0, prog - speed * dt);
              }
              glbMechChanged = true;
              anyGlbAnimating = true;
            }
          }
          if (glbMechChanged) {
            const impRec = stateRef.current.importedModels.find(
              (x) => x.id === impId
            );
            if (impRec && impRec.subParts) {
              updateGlbMechanismsIn3D(entry, impRec.subParts);
            }
          }
        }

        if (
          activePartAnimating &&
          stateRef.current.dimsEnabled &&
          stateRef.current.dimMode !== 'tape'
        ) {
          update3DDimensionsDisplay(ctx.hoveredGroupId || ctx.selectedPartId);
        }

        if (
          activePartAnimating ||
          anyGlbAnimating ||
          transformControls.dragging ||
          ctx.needsShadowUpdate
        ) {
          renderer.shadowMap.needsUpdate = true;
          ctx.needsShadowUpdate = false;
        }

        controls.update();
        renderer.render(scene, camera);
      };
      animFrameId = requestAnimationFrame(animate);
    }

    initScene();

    return () => {
      disposed = true;
      if (onGlobalPointerUp) window.removeEventListener('pointerup', onGlobalPointerUp);
      if (hoverRaf) cancelAnimationFrame(hoverRaf);
      if (animFrameId) cancelAnimationFrame(animFrameId);
    };
  }, [
    applyMatEntryToMesh,
    mountParsedGlbIntoScene,
    persistWorkspace,
    showToast,
    syncPartsMetaToReact,
    update3DDimensionsDisplay
  ]);

  // Sync Lighting State to Three.js Lights
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    const rad = THREE.MathUtils.degToRad(lightState.angleDeg);
    const lx = ctx.LIGHT_CENTER.x + Math.sin(rad) * lightState.distM;
    const lz = ctx.LIGHT_CENTER.z + Math.cos(rad) * lightState.distM;
    const ly = lightState.heightM;

    ctx.mainLight.position.set(lx, ly, lz);
    ctx.mainLight.target.updateMatrixWorld();

    ctx.orbMesh.position.set(lx, ly, lz);
    ctx.rayLineGeo.setFromPoints([
      new THREE.Vector3(lx, ly, lz),
      ctx.LIGHT_CENTER.clone()
    ]);

    const toneColor = kelvinToColor(lightState.kelvin);
    ctx.mainLight.color.copy(toneColor);
    ctx.ambientLight.color.copy(toneColor);
    ctx.warmWorktopLight.color.copy(toneColor);
    ctx.orbMat.color.copy(toneColor);
    ctx.haloMat.color.copy(toneColor);
    ctx.rayLineMat.color.copy(toneColor);

    const mainScale = lightState.mainPct / 100.0;
    const ambScale = lightState.ambientPct / 100.0;
    ctx.mainLight.intensity = 1.65 * mainScale;
    ctx.warmWorktopLight.intensity = 0.9 * mainScale;
    ctx.ambientLight.intensity = 0.85 * ambScale;
    ctx.fillLight.intensity = 0.65 * ambScale;
    ctx.scene.environmentIntensity = 0.65 * ambScale;
  }, [lightState, loading]);

  // Sync Dimensions Group Visibility & Dynamic Scene Dimensions
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    ctx.dimsRootGroup.visible = dimsEnabled;
    ctx.staticDimsGroup.visible = dimsEnabled && dimMode === 'all';
    ctx.partDimsGroup.visible = dimsEnabled && dimMode !== 'tape';
    ctx.tapeDimsGroup.visible = dimsEnabled;

    if (dimsEnabled && dimMode === 'all') {
      renderDynamicSceneDimensions(
        ctx.staticDimsGroup,
        importedModels,
        selectedGlbId,
        ctx.importedMap,
        ctx.allKitchenMeshes
      );
    } else if (ctx.staticDimsGroup) {
      while (ctx.staticDimsGroup.children.length > 0) {
        ctx.staticDimsGroup.remove(ctx.staticDimsGroup.children[0]);
      }
    }

    if (dimsEnabled && dimMode !== 'tape') {
      update3DDimensionsDisplay(ctx.hoveredGroupId || ctx.selectedPartId);
    }
  }, [dimsEnabled, dimMode, importedModels, selectedGlbId, update3DDimensionsDisplay]);

  // Toggle Interactive Door / Drawer
  const toggleInteractivePart = useCallback(
    (id, forceState = null, withToast = false, skipHistory = false) => {
      const ctx = sceneRef.current;
      if (!ctx || !ctx.interactiveMap[id]) return;

      const item = ctx.interactiveMap[id];
      ctx.selectedPartId = id;
      const nextOpen = forceState !== null ? forceState : !item.isOpen;
      item.isOpen = nextOpen;
      item.target = nextOpen ? 1 : 0;

      if (
        id === 'drawer_b15' &&
        nextOpen &&
        ctx.interactiveMap['drawer_b14'] &&
        !ctx.interactiveMap['drawer_b14'].isOpen
      ) {
        ctx.interactiveMap['drawer_b14'].isOpen = true;
        ctx.interactiveMap['drawer_b14'].target = 1;
      }
      if (
        id === 'drawer_b14' &&
        !nextOpen &&
        ctx.interactiveMap['drawer_b15'] &&
        ctx.interactiveMap['drawer_b15'].isOpen
      ) {
        ctx.interactiveMap['drawer_b15'].isOpen = false;
        ctx.interactiveMap['drawer_b15'].target = 0;
      }

      if (stateRef.current.dimsEnabled) {
        update3DDimensionsDisplay(id);
      }

      if (withToast && window.innerWidth <= 768) {
        const dict = I18N[stateRef.current.lang] || I18N.ro;
        const dimInfo = ` (${fmtCm(item.dimsCm.w)}×${fmtCm(item.dimsCm.h)} cm)`;
        showToast(
          `${getSpecTitle(item.spec, stateRef.current.lang)}${dimInfo}: ${nextOpen ? dict.statusOpen : dict.statusClosed
          }`
        );
      }

      syncPartsMetaToReact();
      persistWorkspace();
      if (!skipHistory) {
        pushHistoryRef.current?.(`${nextOpen ? 'Deschide' : 'Închide'} ${getSpecTitle(item.spec, stateRef.current.lang)}`);
      }
    },
    [persistWorkspace, showToast, syncPartsMetaToReact, update3DDimensionsDisplay]
  );

  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.toggleInteractivePart = toggleInteractivePart;
    }
  }, [toggleInteractivePart, loading]);

  // ============================================================================
  // MULTI-FORMAT CAD & 3D IMPORTER (.GLB, .GLTF, .B3D, .OBJ)
  // ============================================================================
  const handleImportGlbFiles = async (files: File[]) => {
    for (const file of Array.from(files)) {
      try {
        const lowerName = file.name.toLowerCase();
        const cleanName =
          file.name.replace(/\.[^/.]+$/, '').slice(0, 26) || 'Model CAD';
        const newId =
          'cad_' + Date.now() + '_' + Math.floor(Math.random() * 1000);

        const count = stateRef.current.importedModels.length;
        const initPos = count === 0 ? [0.0, 0.0, 0.0] : [count * 1.5, 0.0, 0.0];

        let glbBuffer: ArrayBuffer | null = null;
        let formatLabel = 'GLB';

        if (lowerName.endsWith('.obj')) {
          formatLabel = 'OBJ';
          const text = await file.text();
          const objGroup = parseObjModel(text);
          glbBuffer = await exportToGlbBuffer([objGroup]);
        } else if (lowerName.endsWith('.b3d')) {
          formatLabel = 'B3D';
          const buf = await file.arrayBuffer();
          const parsed = await parseB3DContent(buf);
          if (parsed.glbBuffer) {
            glbBuffer = parsed.glbBuffer;
          } else {
            showToast(`⚠️ Fișierul ${file.name} nu conține date geometrice 3D`);
            continue;
          }
        } else {
          // Standard GLB / GLTF
          formatLabel = 'GLB';
          glbBuffer = await file.arrayBuffer();
        }

        if (!glbBuffer) continue;

        const b64Data = arrayBufferToBase64(glbBuffer);
        const mounted = await mountParsedGlbIntoScene(
          glbBuffer,
          b64Data,
          newId,
          cleanName,
          { position: initPos, rotationYDeg: 0, scale: [1.0, 1.0, 1.0] },
          null,
          stateRef.current.materials
        );
        if (!mounted) continue;

        glbBinaryCacheRef.current.set(newId, b64Data);
        setImportedModels((prev) => {
          const updated = [...prev, mounted];
          setSelectedGlbId(newId);
          setGizmoMode('translate');
          persistWorkspace({ importedModels: updated });
          return updated;
        });

        // Smoothly frame camera on newly imported CAD furniture model
        if (sceneRef.current && mounted.wrapperGroup) {
          const ctx = sceneRef.current;
          const box = new THREE.Box3().setFromObject(mounted.wrapperGroup);
          if (!box.isEmpty()) {
            const center = new THREE.Vector3();
            box.getCenter(center);
            const size = new THREE.Vector3();
            box.getSize(size);
            const maxDim = Math.max(size.x, size.y, size.z, 1.2);
            const dist = maxDim * 1.6;
            ctx.camAnim = {
              startPos: ctx.camera.position.clone(),
              endPos: new THREE.Vector3(center.x - dist * 0.7, center.y + dist * 0.55, center.z + dist * 0.9),
              startTarget: ctx.controls.target.clone(),
              endTarget: center,
              startTime: performance.now(),
              duration: 750
            };
          }
        }

        pushHistoryRef.current?.('Import ' + cleanName);
        showToast(
          lang === 'ro'
            ? `📦 Model CAD .${formatLabel} importat: ${cleanName}`
            : lang === 'ru'
              ? `📦 CAD модель .${formatLabel} загружена: ${cleanName}`
              : `📦 CAD model .${formatLabel} imported: ${cleanName}`
        );
      } catch (err) {
        console.error('Error importing CAD file:', err);
        showToast(`❌ Eroare la citirea fișierului ${file.name}`);
      }
    }
  };

  const handleMountCadAssembly = (
    assembly: FurnitureAssembly,
    position: [number, number, number] = [0.8, 0, 1.8],
    rotationYDeg = 0
  ) => {
    const mounted = mountCadAssemblyIntoScene(
      assembly,
      { position, rotationYDeg, scale: [1, 1, 1] },
      stateRef.current.materials
    );
    if (!mounted) return;
    setImportedModels((prev) => {
      const updated = [...prev, mounted];
      setSelectedGlbId(assembly.id);
      setGizmoMode('translate');
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.(`Adăugare ${assembly.name}`);
    showToast(`📐 "${assembly.name}" adăugat în scenă`);
  };

  const handleMountMultipleCadAssemblies = (
    units: PlacedAssemblyUnit[],
    title: string
  ) => {
    const newlyMounted: any[] = [];
    for (const u of units) {
      const m = mountCadAssemblyIntoScene(
        u.assembly,
        { position: u.position, rotationYDeg: u.rotationYDeg, scale: [1, 1, 1] },
        stateRef.current.materials
      );
      if (m) newlyMounted.push(m);
    }
    if (newlyMounted.length === 0) return;
    setImportedModels((prev) => {
      const updated = [...prev, ...newlyMounted];
      setSelectedGlbId(newlyMounted[0].id);
      setGizmoMode('translate');
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.(title);
    showToast(`🍳 ${title}`);
  };

  const handleUpdateCadAssembly = (
    assemblyId: string,
    nextAssembly: FurnitureAssembly
  ) => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const oldEntry = ctx.importedMap[assemblyId];
    const oldModel = stateRef.current.importedModels.find((m) => m.id === assemblyId);
    const pos = oldEntry
      ? [oldEntry.wrapperGroup.position.x, oldEntry.wrapperGroup.position.y, oldEntry.wrapperGroup.position.z]
      : oldModel?.position || [0.8, 0, 1.8];
    const rotYDeg = oldEntry
      ? Math.round(THREE.MathUtils.radToDeg(oldEntry.wrapperGroup.rotation.y))
      : oldModel?.rotationYDeg || 0;
    const scl = oldEntry
      ? [oldEntry.wrapperGroup.scale.x, oldEntry.wrapperGroup.scale.y, oldEntry.wrapperGroup.scale.z]
      : oldModel?.scale || [1, 1, 1];

    if (oldEntry) {
      if (ctx.transformControls?.object === oldEntry.wrapperGroup) {
        ctx.transformControls.detach();
      }
      ctx.importedRootGroup.remove(oldEntry.wrapperGroup);
      ctx.importedMeshes = ctx.importedMeshes.filter((m) => m.userData?.importedId !== assemblyId);
      ctx.paintableMeshes = ctx.paintableMeshes.filter((m) => m.userData?.importedId !== assemblyId);
      disposeModelHierarchy(oldEntry.wrapperGroup);
      delete ctx.importedMap[assemblyId];
    }

    const rebuilt = mountCadAssemblyIntoScene(
      nextAssembly,
      { position: pos, rotationYDeg: rotYDeg, scale: scl },
      stateRef.current.materials,
      oldModel?.subParts
    );
    if (!rebuilt) return;

    const newEntry = ctx.importedMap[assemblyId];
    if (newEntry && stateRef.current.selectedGlbId === assemblyId && stateRef.current.gizmoMode) {
      ctx.transformControls?.attach(newEntry.wrapperGroup);
      if (ctx.transformControls) ctx.transformControls.visible = true;
    }

    setImportedModels((prev) => {
      const updated = prev.map((m) => (m.id === assemblyId ? rebuilt : m));
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.(`Editare ${nextAssembly.name}`, true);
  };

  const handleMountGeneratedFurniture = async (
    glbBuffer,
    b64Data,
    furnId,
    furnName,
    initTransform,
    furnitureConfig
  ) => {
    try {
      const mounted = await mountParsedGlbIntoScene(
        glbBuffer,
        b64Data,
        furnId,
        furnName,
        initTransform,
        null,
        stateRef.current.materials
      );
      if (!mounted) return;

      glbBinaryCacheRef.current.set(furnId, b64Data);
      mounted.isUniversalFurniture = true;
      mounted.furnitureConfig = furnitureConfig;

      setImportedModels((prev) => {
        const updated = [...prev, mounted];
        setSelectedGlbId(furnId);
        setGizmoMode('translate');
        persistWorkspace({ importedModels: updated });
        return updated;
      });

      pushHistoryRef.current?.('Generare mobilier ' + furnName);
      showToast(
        lang === 'ro'
          ? `🛋️ Piesa "${furnName}" adăugată în scenă!`
          : lang === 'ru'
            ? `🛋️ Изделие "${furnName}" создано в 3D!`
            : `🛋️ Item "${furnName}" created in 3D!`
      );
    } catch (err) {
      console.error('Error mounting generated universal furniture:', err);
      showToast('❌ Eroare la generarea mobilierului');
    }
  };

  const handleMountGeneratedKitchen = async (
    glbBuffer,
    b64Data,
    kitchenId,
    kitchenName,
    initTransform,
    kitchenConfig
  ) => {
    try {
      const mounted = await mountParsedGlbIntoScene(
        glbBuffer,
        b64Data,
        kitchenId,
        kitchenName,
        initTransform,
        null,
        stateRef.current.materials
      );
      if (!mounted) return;

      glbBinaryCacheRef.current.set(kitchenId, b64Data);
      mounted.isModularKitchen = true;
      mounted.kitchenConfig = kitchenConfig;

      setImportedModels((prev) => {
        const filtered = prev.filter((m) => !m.isModularKitchen);
        const updated = [...filtered, mounted];
        setSelectedGlbId(kitchenId);
        setGizmoMode('translate');
        persistWorkspace({ importedModels: updated });
        return updated;
      });

      pushHistoryRef.current?.('Generare bucătărie ' + kitchenName);
      showToast(
        lang === 'ro'
          ? `🏛️ Bucătărie Modulară CAD generată cu succes!`
          : lang === 'ru'
            ? `🏛️ Модульная кухня CAD успешно сгенерирована!`
            : `🏛️ Modular Kitchen CAD generated successfully!`
      );
    } catch (err) {
      console.error('Error mounting generated modular kitchen:', err);
      showToast('❌ Eroare la generarea bucătăriei');
    }
  };

  const handleMountGeneratedCabinet = async (
    glbBuffer,
    b64Data,
    modelId,
    modelName,
    initTransform,
    parametricConfig
  ) => {
    try {
      const mounted = await mountParsedGlbIntoScene(
        glbBuffer,
        b64Data,
        modelId,
        modelName,
        initTransform,
        null,
        stateRef.current.materials
      );
      if (!mounted) return;

      glbBinaryCacheRef.current.set(modelId, b64Data);
      mounted.isParametric = true;
      mounted.parametricConfig = parametricConfig;

      const updatedModels = [...(stateRef.current.importedModels || []), mounted];
      stateRef.current.importedModels = updatedModels;
      setImportedModels(updatedModels);
      setSelectedGlbId(modelId);
      setGizmoMode('translate');
      persistWorkspace({ importedModels: updatedModels });

      pushHistoryRef.current?.('Adăugare corp ' + modelName);
      showToast(
        lang === 'ro'
          ? `📐 Corp generat: ${modelName}`
          : lang === 'ru'
            ? `📐 Шкаф создан: ${modelName}`
            : `📐 Cabinet created: ${modelName}`
      );
    } catch (err) {
      console.error('Error mounting generated cabinet:', err);
      showToast('❌ Eroare la generarea corpului');
    }
  };

  const handleCaptureScreenshot = (onlyReturnData = false) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.renderer) return null;

    if (ctx.transformControls) ctx.transformControls.visible = false;
    ctx.renderer.render(ctx.scene, ctx.camera);
    const dataUrl = ctx.renderer.domElement.toDataURL('image/png');
    if (ctx.transformControls) ctx.transformControls.visible = true;

    if (onlyReturnData) {
      return dataUrl;
    }

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `3design_randare_${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast(
      lang === 'ro'
        ? '📸 Poză HD salvată!'
        : lang === 'ru'
          ? '📸 HD рендер сохранен!'
          : '📸 HD Render downloaded!'
    );
    return dataUrl;
  };

  const handleDeleteGlb = (modelId) => {
    const ctx = sceneRef.current;
    if (ctx && ctx.importedMap[modelId]) {
      const entry = ctx.importedMap[modelId];
      if (ctx.transformControls.object === entry.wrapperGroup) {
        ctx.transformControls.detach();
        ctx.transformControls.visible = false;
      }
      disposeModelHierarchy(entry.wrapperGroup);
      ctx.importedRootGroup.remove(entry.wrapperGroup);
      ctx.needsShadowUpdate = true;
      ctx.importedMeshes = ctx.importedMeshes.filter(
        (m) => m.userData.importedModelId !== modelId
      );
      ctx.paintableMeshes = ctx.paintableMeshes.filter(
        (m) => m.userData.importedModelId !== modelId
      );
      delete ctx.importedMap[modelId];
    }

    setImportedModels((prev) => {
      const updated = prev.filter((im) => im.id !== modelId);
      if (selectedGlbId === modelId) {
        setSelectedGlbId(updated[0] ? updated[0].id : null);
      }
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Ștergere Model GLB');
  };

  const handleDuplicateGlb = async (modelId) => {
    const src = importedModels.find((im) => im.id === modelId);
    if (!src) return;
    const b64 = src.b64Data || glbBinaryCacheRef.current.get(modelId);
    if (!b64) return;
    const buf = base64ToArrayBuffer(b64);
    const newId = 'glb_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    const nextPos = [
      src.position[0] + 0.35,
      src.position[1],
      src.position[2]
    ];
    const mounted = await mountParsedGlbIntoScene(
      buf,
      b64,
      newId,
      `${src.name} (Copie)`,
      {
        position: nextPos,
        rotationYDeg: src.rotationYDeg,
        scale: [...src.scale]
      },
      src.subParts,
      materials
    );
    if (!mounted) return;
    glbBinaryCacheRef.current.set(newId, b64);
    setImportedModels((prev) => {
      const updated = [...prev, mounted];
      setSelectedGlbId(newId);
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Duplicare ' + src.name);
    showToast(`📋 Duplicat: ${src.name}`);
  };

  const handleOptimizeGlb = (modelId) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];
    const imRec = stateRef.current.importedModels.find((m) => m.id === modelId);
    if (!imRec) return;

    const result = convertAndOptimizeCadModel(
      entry.wrapperGroup,
      entry.meshes,
      imRec.subParts || [],
      { mergeGeometries: true, maxTextureDim: 2048, minShadowDimM: 0.08 }
    );

    entry.meshes = result.meshes;
    entry.subPartsMeta = result.subPartsMeta;
    entry.metrics = result.metrics;

    // Refresh meshes in scene raycast lists
    ctx.importedMeshes = ctx.importedMeshes.filter(
      (m) => m.userData.importedModelId !== modelId
    );
    ctx.paintableMeshes = ctx.paintableMeshes.filter(
      (m) => m.userData.importedModelId !== modelId
    );
    for (const m of result.meshes) {
      ctx.importedMeshes.push(m);
      ctx.paintableMeshes.push(m);
    }

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        return {
          ...im,
          subParts: result.subPartsMeta,
          metrics: result.metrics
        };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });

    ctx.needsShadowUpdate = true;
    showToast(
      lang === 'ro'
        ? `⚡ Model Three.js optimizat: ${result.drawCallsSaved} draw calls economisite, 60 FPS!`
        : lang === 'ru'
          ? `⚡ Three.js модель оптимизирована: сэкономлено ${result.drawCallsSaved} вызовов отрисовки, 60 FPS!`
          : `⚡ Three.js model optimized: ${result.drawCallsSaved} draw calls saved, 60 FPS!`
    );
    pushHistoryRef.current?.('Optimizare CAD Three.js');
  };

  const handleUpdateGlbTransform = (modelId, changes) => {
    const ctx = sceneRef.current;
    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextPos = changes.position ?? im.position;
        const nextRot = changes.rotationYDeg ?? im.rotationYDeg;
        const nextScale = changes.scale ?? im.scale;

        if (ctx && ctx.importedMap[modelId]) {
          const wg = ctx.importedMap[modelId].wrapperGroup;
          wg.position.set(nextPos[0], nextPos[1], nextPos[2]);
          wg.rotation.set(0, THREE.MathUtils.degToRad(nextRot), 0);
          wg.scale.set(nextScale[0], nextScale[1], nextScale[2]);
        }

        return {
          ...im,
          position: nextPos,
          rotationYDeg: nextRot,
          scale: nextScale
        };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Transformare GLB', true);
  };

  const handlePaintWholeGlbWithActiveMat = (modelId) => {
    const ctx = sceneRef.current;
    const activeMat =
      materials.find((m) => m.id === activeMatId) || materials[0] || null;
    if (!ctx || !activeMat || !ctx.importedMap[modelId]) return;

    const entry = ctx.importedMap[modelId];
    for (const m of entry.meshes) {
      applyMatEntryToMesh(m, activeMat, xrayActive);
    }

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => ({
          ...sp,
          assignedMatId: activeMat.id,
          colorHex: activeMat.colorHex || sp.colorHex
        }));
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Vopsire Model GLB');
    showToast(`🎨 ${entry.name} → ${activeMat.name}`);
  };

  const handleColorWholeGlb = (modelId, hexColor) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];
    for (const m of entry.meshes) {
      m.material.map = null;
      m.material.color.set(hexColor);
      m.material.userData.assignedMatId = null;
      m.material.needsUpdate = true;
    }

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => ({
          ...sp,
          assignedMatId: null,
          colorHex: hexColor
        }));
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Culoare Model GLB');
  };

  const handleResetGlbMaterials = (modelId) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];
    for (const m of entry.meshes) {
      if (m.userData.originalGlbMaterial) {
        m.material = m.userData.originalGlbMaterial.clone();
        m.material.needsUpdate = true;
      }
    }

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp, idx) => {
          const mesh = entry.meshes[idx];
          const origHex =
            mesh && mesh.material && mesh.material.color
              ? '#' + mesh.material.color.getHexString()
              : '#e5e7eb';
          return {
            ...sp,
            assignedMatId: null,
            colorHex: origHex
          };
        });
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Reset Materiale GLB');
    showToast('🔄 Materialele originale .GLB au fost restaurate');
  };

  const handlePaintGlbSubMeshWithActiveMat = (modelId, subIdx) => {
    const ctx = sceneRef.current;
    const activeMat =
      materials.find((m) => m.id === activeMatId) || materials[0] || null;
    if (!ctx || !activeMat || !ctx.importedMap[modelId]) return;

    const entry = ctx.importedMap[modelId];
    const mesh = entry.meshes[subIdx];
    if (mesh) {
      applyMatEntryToMesh(mesh, activeMat, xrayActive);
    }

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) =>
          sp.subIdx === subIdx
            ? {
              ...sp,
              assignedMatId: activeMat.id,
              colorHex: activeMat.colorHex || sp.colorHex
            }
            : sp
        );
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Vopsire Sub-piesă GLB');
    showToast(`🎨 Sub-piesă → ${activeMat.name}`);
  };

  const handleColorGlbSubMesh = (modelId, subIdx, hexColor) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];
    const mesh = entry.meshes[subIdx];
    if (mesh) {
      mesh.material.map = null;
      mesh.material.color.set(hexColor);
      mesh.material.userData.assignedMatId = null;
      mesh.material.needsUpdate = true;
    }

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) =>
          sp.subIdx === subIdx
            ? { ...sp, assignedMatId: null, colorHex: hexColor }
            : sp
        );
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Culoare Sub-piesă GLB');
  };

  // Furniture Mechanism & CAD Sub-Part Editing Handlers for Imported .GLB / .B3D Models
  const handleSetGlbSubMeshMechanism = (modelId, subIdx, mechType) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];
    const mesh = entry.meshes[subIdx];

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => {
          if (sp.subIdx !== subIdx) return sp;
          const nextOpen = mechType === 'none' ? false : sp.isOpen;
          if (mesh) {
            mesh.userData.mechTarget = nextOpen ? 1 : 0;
            if (mechType === 'none') mesh.userData.mechProgress = 0;
          }
          return {
            ...sp,
            mechType,
            userOverriddenMech: true,
            isOpen: nextOpen
          };
        });
        updateGlbMechanismsIn3D(entry, nextSubs, ctx);
        ctx.needsShadowUpdate = true;
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Mecanism Piesă ' + mechType);
  };

  const handleUpdateGlbSubPartTransform = (
    modelId,
    subIdx,
    changes: {
      name?: string;
      customScale?: [number, number, number];
      customOffset?: [number, number, number];
      customRotDeg?: [number, number, number];
    },
    isContinuous = true
  ) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => {
          if (sp.subIdx !== subIdx) return sp;
          return {
            ...sp,
            ...(changes.name !== undefined ? { name: changes.name } : {}),
            ...(changes.customScale !== undefined
              ? { customScale: changes.customScale }
              : {}),
            ...(changes.customOffset !== undefined
              ? { customOffset: changes.customOffset }
              : {}),
            ...(changes.customRotDeg !== undefined
              ? { customRotDeg: changes.customRotDeg }
              : {})
          };
        });
        updateGlbMechanismsIn3D(entry, nextSubs, ctx);
        ctx.needsShadowUpdate = true;
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Editare Piesă CAD', isContinuous);
  };

  const handleDeleteGlbSubPart = (modelId, subIdx) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => {
          if (sp.subIdx !== subIdx) return sp;
          if (entry.meshes[subIdx]) {
            entry.meshes[subIdx].userData.mechTarget = 0;
            entry.meshes[subIdx].userData.mechProgress = 0;
          }
          return { ...sp, deleted: true, isOpen: false };
        });
        updateGlbMechanismsIn3D(entry, nextSubs, ctx);
        ctx.needsShadowUpdate = true;
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    setPartContextMenu((cur) =>
      cur && cur.modelId === modelId && cur.subIdx === subIdx ? null : cur
    );
    showToast('🗑️ Piesa a fost ștearsă din model (Ctrl+Z pentru anulare)');
    pushHistoryRef.current?.('Ștergere Piesă CAD');
  };

  const handleRestoreGlbSubPart = (modelId, subIdx) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => {
          if (sp.subIdx !== subIdx) return sp;
          return { ...sp, deleted: false };
        });
        updateGlbMechanismsIn3D(entry, nextSubs, ctx);
        ctx.needsShadowUpdate = true;
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    showToast('♻️ Piesa a fost restaurată în model');
    pushHistoryRef.current?.('Restaurare Piesă CAD');
  };

  const handleDuplicateGlbSubPart = (modelId, subIdx) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    let createdSubIdx = -1;
    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const curSubs = im.subParts || [];
        const srcSp = curSubs[subIdx];
        if (!srcSp) return im;

        const newSubIdx = curSubs.length;
        createdSubIdx = newSubIdx;
        const baseSourceIdx =
          srcSp.isCustomAdded && typeof srcSp.sourceSubIdx === 'number'
            ? srcSp.sourceSubIdx
            : !srcSp.isCustomAdded
              ? subIdx
              : undefined;

        const prevOff = Array.isArray(srcSp.customOffset)
          ? srcSp.customOffset
          : [0, 0, 0];
        const newSp: any = {
          ...srcSp,
          subIdx: newSubIdx,
          name: `${srcSp.name} (Copie)`,
          isOpen: false,
          deleted: false,
          isCustomAdded: true,
          sourceSubIdx: baseSourceIdx,
          customDimsM: srcSp.customDimsM ? [...srcSp.customDimsM] : undefined,
          initialCenterM: srcSp.initialCenterM
            ? [...srcSp.initialCenterM]
            : undefined,
          customScale: Array.isArray(srcSp.customScale)
            ? [...srcSp.customScale]
            : [1, 1, 1],
          customOffset: [prevOff[0] + 0.06, prevOff[1], prevOff[2] + 0.04],
          customRotDeg: Array.isArray(srcSp.customRotDeg)
            ? [...srcSp.customRotDeg]
            : [0, 0, 0]
        };

        const nextSubs = [...curSubs, newSp];
        updateGlbMechanismsIn3D(entry, nextSubs, ctx);
        const newMesh = entry.meshes[newSubIdx];
        if (newMesh && newSp.assignedMatId) {
          const matEntry = stateRef.current.materials.find(
            (m) => m.id === newSp.assignedMatId
          );
          if (matEntry) {
            applyMatEntryToMesh(newMesh, matEntry, stateRef.current.xrayActive);
          }
        }
        ctx.needsShadowUpdate = true;
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });

    if (createdSubIdx !== -1) {
      setPartContextMenu((cur) =>
        cur && cur.modelId === modelId
          ? { ...cur, subIdx: createdSubIdx }
          : cur
      );
      showToast('📋 Piesa a fost duplicată (+6 cm X, +4 cm Z)');
      pushHistoryRef.current?.('Duplicare Piesă CAD');
    }
  };

  const handleAddPartToGlbModel = (
    modelId,
    partConfig: {
      name?: string;
      wMm?: number;
      hMm?: number;
      dMm?: number;
      mechType?: string;
      colorHex?: string;
    } = {},
    nearSubIdx: number | null = null
  ) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    const wM = Math.max(0.004, (partConfig.wMm || 600) / 1000);
    const hM = Math.max(0.004, (partConfig.hMm || 720) / 1000);
    const dM = Math.max(0.004, (partConfig.dMm || 18) / 1000);
    const partName = partConfig.name || 'Panou Nou CAD';
    const mechType = partConfig.mechType || 'none';

    let initCenter: [number, number, number] = [0, hM / 2, 0];
    if (
      nearSubIdx !== null &&
      entry.meshes[nearSubIdx] &&
      entry.meshes[nearSubIdx].userData.boxM?.center
    ) {
      const refMesh = entry.meshes[nearSubIdx];
      const c = refMesh.userData.boxM.center;
      const refSp = stateRef.current.importedModels
        .find((m) => m.id === modelId)
        ?.subParts?.[nearSubIdx];
      const off = Array.isArray(refSp?.customOffset)
        ? refSp.customOffset
        : [0, 0, 0];
      initCenter = [c.x + off[0] + 0.08, c.y + off[1], c.z + off[2] + 0.05];
    } else if (entry.meshes.length > 0 && entry.meshes[0]?.userData?.boxM?.center) {
      const c = entry.meshes[0].userData.boxM.center;
      initCenter = [c.x, Math.max(hM / 2, c.y), c.z + 0.1];
    }

    let createdSubIdx = -1;
    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const curSubs = im.subParts || [];
        const newSubIdx = curSubs.length;
        createdSubIdx = newSubIdx;

        const newSp: any = {
          subIdx: newSubIdx,
          name: partName,
          mechType,
          userOverriddenMech: true,
          isOpen: false,
          deleted: false,
          isCustomAdded: true,
          customDimsM: [wM, hM, dM],
          initialCenterM: initCenter,
          customScale: [1, 1, 1],
          customOffset: [0, 0, 0],
          customRotDeg: [0, 0, 0],
          colorHex: partConfig.colorHex || '#f4f4f2',
          assignedMatId: null
        };

        const nextSubs = [...curSubs, newSp];
        updateGlbMechanismsIn3D(entry, nextSubs, ctx);
        ctx.needsShadowUpdate = true;
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });

    if (createdSubIdx !== -1) {
      setPartContextMenu((cur) =>
        cur && cur.modelId === modelId
          ? { ...cur, subIdx: createdSubIdx }
          : cur
      );
      showToast(
        `➕ Piesă adăugată: ${partName} (${Math.round(wM * 1000)}×${Math.round(
          hM * 1000
        )}×${Math.round(dM * 1000)} mm)`
      );
      pushHistoryRef.current?.('Adăugare Piesă CAD: ' + partName);
    }
  };

  const handleToggleGlbSubMeshOpen = (modelId, subIdx, forceState = null) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => {
          if (sp.subIdx !== subIdx) return sp;
          const nextOpen =
            typeof forceState === 'boolean' ? forceState : !sp.isOpen;
          if (entry.meshes[subIdx]) {
            entry.meshes[subIdx].userData.mechTarget = nextOpen ? 1 : 0;
          }
          return { ...sp, isOpen: nextOpen };
        });
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Comutare Ușă/Sertar GLB');
  };

  const handleToggleAllGlbParts = (modelId, openState) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const nextSubs = (im.subParts || []).map((sp) => {
          const hasMech = sp.mechType && sp.mechType !== 'none';
          const nextOpen = hasMech ? Boolean(openState) : false;
          if (entry.meshes[sp.subIdx]) {
            entry.meshes[sp.subIdx].userData.mechTarget = nextOpen ? 1 : 0;
          }
          return { ...sp, isOpen: nextOpen };
        });
        return { ...im, subParts: nextSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.(openState ? 'Deschide Tot GLB' : 'Închide Tot GLB');
  };

  const handleAutoDetectGlbMechanisms = (modelId) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];
    setImportedModels((prev) => {
      let detectedCount = 0;
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const autoSubs = autoDetectGlbMechanisms(
          entry.meshes,
          im.subParts || entry.subPartsMeta,
          entry.baseDimsCm
        );
        autoSubs.forEach((sp, idx) => {
          if (sp.mechType && sp.mechType !== 'none') detectedCount++;
          if (entry.meshes[idx]) {
            entry.meshes[idx].userData.mechTarget = 0;
            entry.meshes[idx].userData.mechProgress = 0;
          }
        });
        updateGlbMechanismsIn3D(entry, autoSubs, ctx);
        return { ...im, subParts: autoSubs };
      });
      persistWorkspace({ importedModels: updated });
      showToast(`${dict.mechDetectedToast}${detectedCount}`);
      return updated;
    });
    pushHistoryRef.current?.('Auto-detectare Mecanisme GLB');
  };

  const handleClearGlbMechanisms = (modelId) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];

    setImportedModels((prev) => {
      const updated = prev.map((im) => {
        if (im.id !== modelId) return im;
        const clearedSubs = (im.subParts || []).map((sp, idx) => {
          if (entry.meshes[idx]) {
            entry.meshes[idx].userData.mechTarget = 0;
            entry.meshes[idx].userData.mechProgress = 0;
          }
          return {
            ...sp,
            mechType: 'none',
            userOverriddenMech: true,
            isOpen: false
          };
        });
        updateGlbMechanismsIn3D(entry, clearedSubs, ctx);
        return { ...im, subParts: clearedSubs };
      });
      persistWorkspace({ importedModels: updated });
      return updated;
    });
    pushHistoryRef.current?.('Blocare Mecanisme GLB');
  };

  const handleToggleNativeGlbAnimation = (modelId) => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.importedMap[modelId]) return;
    const entry = ctx.importedMap[modelId];
    if (!entry.animActions || entry.animActions.length === 0) return;

    entry.nativeAnimOpen = !entry.nativeAnimOpen;
    for (const action of entry.animActions) {
      action.paused = false;
      action.timeScale = entry.nativeAnimOpen ? 1 : -1;
      if (!action.isRunning()) {
        action.play();
      }
    }
  };



  const handleClearTape = () => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    ctx.tapePointA = null;
    ctx.tapePreviewLine = null;
    updateTapeSnapIndicator(ctx.tapeSnapIndicator, null);
    while (ctx.tapeDimsGroup.children.length > 0) {
      ctx.tapeDimsGroup.remove(ctx.tapeDimsGroup.children[0]);
    }
    setTapeHasPointA(false);
    setTapeMeasurement(null);
    setTapeLiveDistCm(null);
  };

  // Camera Presets & AutoRotate
  const handleSelectCamera = (camKey: string) => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    if (camKey === 'focus') {
      const box = new THREE.Box3();
      let hasObjects = false;
      if (selectedGlbId && ctx.importedMap[selectedGlbId]?.wrapperGroup) {
        box.setFromObject(ctx.importedMap[selectedGlbId].wrapperGroup);
        hasObjects = true;
      } else {
        if (ctx.importedRootGroup && ctx.importedRootGroup.children.length > 0) {
          box.expandByObject(ctx.importedRootGroup);
          hasObjects = true;
        }
        if (ctx.appliancesRootGroup && ctx.appliancesRootGroup.children.length > 0) {
          box.expandByObject(ctx.appliancesRootGroup);
          hasObjects = true;
        }
      }
      if (!hasObjects) {
        box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(3.6, 2.4, 3.6));
      }
      const center = new THREE.Vector3();
      box.getCenter(center);
      const size = new THREE.Vector3();
      box.getSize(size);
      const maxDim = Math.max(size.x, size.y, size.z, 1.2);
      const dist = maxDim * 1.6;

      const pVec = new THREE.Vector3(center.x - dist * 0.7, center.y + dist * 0.55, center.z + dist * 0.9);
      const tVec = center;

      ctx.camAnim = {
        startPos: ctx.camera.position.clone(),
        endPos: pVec,
        startTarget: ctx.controls.target.clone(),
        endTarget: tVec,
        startTime: performance.now(),
        duration: 650
      };
      if (window.innerWidth <= 768) {
        setPanelOpen(false);
      }
      return;
    }

    const preset = (CAM_PRESETS as any)[camKey];
    if (!preset) return;
    const portraitScale = window.innerHeight > window.innerWidth ? 1.25 : 1.0;
    const tVec = new THREE.Vector3(...preset.target);
    const pVec = new THREE.Vector3(...preset.pos);
    if (portraitScale > 1.0) {
      const dir = pVec.clone().sub(tVec).multiplyScalar(portraitScale);
      pVec.copy(tVec).add(dir);
    }
    ctx.camAnim = {
      startPos: ctx.camera.position.clone(),
      endPos: pVec,
      startTarget: ctx.controls.target.clone(),
      endTarget: tVec,
      startTime: performance.now(),
      duration: 650
    };
    if (window.innerWidth <= 768) {
      setPanelOpen(false);
    }
  };

  const handleToggleAutoRotate = () => {
    const ctx = sceneRef.current;
    const next = !autoRotate;
    setAutoRotate(next);
    if (ctx) {
      ctx.controls.autoRotate = next;
      ctx.controls.autoRotateSpeed = 1.2;
    }
  };

  // Material Studio Handlers
  const handleUploadTextures = (files) => {
    files.forEach((file) => {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = 512;
          c.height = 512;
          const ctx2d = c.getContext('2d');
          ctx2d.drawImage(img, 0, 0, 512, 512);
          const compressedDataUrl = c.toDataURL('image/jpeg', 0.84);

          const tex = new THREE.CanvasTexture(c);
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.center.set(0.5, 0.5);
          tex.anisotropy = 4;

          const cleanName =
            file.name.replace(/\.[^/.]+$/, '').slice(0, 22) || 'Textură Custom';
          const newId =
            'custom_tex_' +
            Date.now() +
            '_' +
            Math.floor(Math.random() * 1000);
          const newMat = {
            id: newId,
            name: cleanName,
            type: 'texture',
            colorHex: '#ffffff',
            dataUrl: compressedDataUrl,
            thumbCss: `url(${compressedDataUrl}) center/cover`,
            texture: tex,
            scale: 1.0,
            rotate90: false,
            finishIdx: 1
          };

          setMaterials((prev) => {
            const next = [...prev, newMat];
            setActiveMatId(newId);
            persistWorkspace({ materials: next, activeMatId: newId });
            return next;
          });
          pushHistoryRef.current?.('Upload Textură: ' + cleanName);
          showToast(`📸 Textură încărcată: ${cleanName}`);
        };
        img.src = (ev.target?.result as string) || '';
      };
      reader.readAsDataURL(file);
    });
  };

  const handleAddColorMaterial = (hex) => {
    const newId = 'custom_col_' + Date.now();
    const newMat = {
      id: newId,
      name: `Culoare ${hex.toUpperCase()}`,
      type: 'color',
      colorHex: hex,
      dataUrl: null,
      thumbCss: hex,
      texture: null,
      scale: 1.0,
      rotate90: false,
      finishIdx: 0
    };
    setMaterials((prev) => {
      const next = [...prev, newMat];
      setActiveMatId(newId);
      persistWorkspace({ materials: next, activeMatId: newId });
      return next;
    });
    pushHistoryRef.current?.('Adăugare Culoare ' + hex.toUpperCase());
    showToast(`🎨 Culoare adăugată: ${hex.toUpperCase()}`);
  };

  const handleDeleteMaterial = (matId) => {
    const ctx = sceneRef.current;
    setMaterials((prev) => {
      const target = prev.find((m) => m.id === matId);
      if (target && target.texture) target.texture.dispose();
      const next = prev.filter((m) => m.id !== matId);

      if (ctx) {
        for (const spec of ctx.payload.specs) {
          const item = ctx.interactiveMap[spec.id];
          if (item && item.assignedMatId === matId) {
            item.assignedMatId = null;
            const targets = item.facadeMeshes.length
              ? item.facadeMeshes
              : item.meshes;
            for (const m of targets) applyDefaultWhiteToMesh(m, xrayActive);
          }
        }
        for (const zKey of Object.keys(ctx.staticZoneAssignments)) {
          if (ctx.staticZoneAssignments[zKey] === matId) {
            ctx.staticZoneAssignments[zKey] = null;
            for (const m of ctx.staticTargets[zKey] || []) {
              applyDefaultWhiteToMesh(m, xrayActive);
            }
          }
        }
        for (const m of ctx.importedMeshes) {
          if (m.material.userData.assignedMatId === matId) {
            applyDefaultWhiteToMesh(m, xrayActive);
          }
        }
      }

      const nextActive =
        activeMatId === matId ? (next[0] ? next[0].id : null) : activeMatId;
      setActiveMatId(nextActive);
      syncPartsMetaToReact();
      persistWorkspace({ materials: next, activeMatId: nextActive });
      return next;
    });
    pushHistoryRef.current?.('Ștergere Material');
  };

  const handleResetFurnitureToWhite = () => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    for (const spec of ctx.payload.specs) {
      const item = ctx.interactiveMap[spec.id];
      if (!item) continue;
      item.assignedMatId = null;
      const targets = item.facadeMeshes.length ? item.facadeMeshes : item.meshes;
      for (const m of targets) applyDefaultWhiteToMesh(m, xrayActive);
    }
    for (const zKey of Object.keys(ctx.staticTargets)) {
      ctx.staticZoneAssignments[zKey] = null;
      for (const m of ctx.staticTargets[zKey]) {
        applyDefaultWhiteToMesh(m, xrayActive);
      }
    }
    syncPartsMetaToReact();
    persistWorkspace();
    pushHistoryRef.current?.('Reset Mobilier la Alb');
    showToast('🔄 Mobilier resetat la Alb Default');
  };

  const handleDeleteAllMaterials = () => {
    materials.forEach((m) => {
      if (m.texture) m.texture.dispose();
    });
    setMaterials([]);
    setActiveMatId(null);
    handleResetFurnitureToWhite();
    persistWorkspace({ materials: [], activeMatId: null });
    pushHistoryRef.current?.('Șterge Toate Materialele');
    showToast('🗑️ Toate materialele au fost șterse');
  };

  const handleUpdateActiveMaterialProp = (prop, value) => {
    const ctx = sceneRef.current;
    setMaterials((prev) => {
      const next = prev.map((m) =>
        m.id === activeMatId ? { ...m, [prop]: value } : m
      );
      const updatedMat = next.find((m) => m.id === activeMatId);
      if (updatedMat && ctx) {
        for (const m of ctx.paintableMeshes) {
          if (m.material.userData.assignedMatId === updatedMat.id) {
            applyMatEntryToMesh(m, updatedMat, xrayActive);
          }
        }
      }
      persistWorkspace({ materials: next });
      return next;
    });
    pushHistoryRef.current?.('Proprietate Material', prop === 'scale');
  };

  const handleApplyMatToSelectedModel = useCallback(() => {
    const activeMat = materials.find((m) => m.id === activeMatId) || materials[0];
    if (!activeMat || !selectedGlbId) {
      showToast(
        lang === 'ro'
          ? '⚠️ Selectează mai întâi un corp din scenă sau din panou'
          : lang === 'ru'
            ? '⚠️ Выберите изделие в сцене'
            : '⚠️ Select a model in the scene first'
      );
      return;
    }
    handlePaintWholeGlbWithActiveMat(selectedGlbId);
    showToast(
      lang === 'ro'
        ? `🎨 Finisajul "${activeMat.name}" a fost aplicat pe corpul selectat!`
        : `🎨 Applied "${activeMat.name}" to selected model!`
    );
  }, [activeMatId, materials, selectedGlbId, handlePaintWholeGlbWithActiveMat, lang, showToast]);

  const handleApplyMatToAllModels = useCallback(() => {
    const activeMat = materials.find((m) => m.id === activeMatId) || materials[0];
    if (!activeMat) return;
    const allModels = stateRef.current.importedModels || [];
    if (allModels.length === 0) {
      showToast(lang === 'ro' ? '⚠️ Nu există corpuri în scenă' : '⚠️ No models in scene');
      return;
    }
    for (const m of allModels) {
      handlePaintWholeGlbWithActiveMat(m.id);
    }
    showToast(
      lang === 'ro'
        ? `🎨 Finisajul "${activeMat.name}" a fost aplicat pe toate cele ${allModels.length} corpuri!`
        : `🎨 Applied "${activeMat.name}" to all ${allModels.length} models!`
    );
  }, [activeMatId, materials, handlePaintWholeGlbWithActiveMat, lang, showToast]);

  // Lighting Studio Handlers
  const handleChangeLightState = (partial, isContinuous = true) => {
    const next = { ...stateRef.current.lightState, ...partial };
    stateRef.current.lightState = next;
    setLightState(next);
    persistWorkspace({ lightState: next });
    pushHistoryRef.current?.('Iluminare', isContinuous);
  };

  const handleToggleLightOrb = () => {
    const ctx = sceneRef.current;
    const next = !showLightOrb;
    setShowLightOrb(next);
    if (ctx) {
      ctx.lightOrbGroup.visible = next;
    }
  };

  const handleChangeLang = (nextLang) => {
    setLang(nextLang);
    persistWorkspace({ lang: nextLang });
  };

  const dict = I18N[lang] || I18N.ro;

  const handleNewProject = useCallback(() => {
    const confirmMsg =
      lang === 'ro'
        ? 'Dorești să creezi un proiect nou? Scena curentă va fi curățată.'
        : lang === 'ru'
          ? 'Создать новый проект? Текущая сцена будет очищена.'
          : 'Create a new project? The current scene will be cleared.';

    if (!window.confirm(confirmMsg)) return;

    if (sceneRef.current) {
      for (const m of stateRef.current.importedModels) {
        disposeModelHierarchy(m.id, sceneRef.current);
      }
      if (sceneRef.current.appliancesRootGroup) {
        while (sceneRef.current.appliancesRootGroup.children.length > 0) {
          sceneRef.current.appliancesRootGroup.remove(sceneRef.current.appliancesRootGroup.children[0]);
        }
      }
      if (sceneRef.current.roomRoot) {
        sceneRef.current.scene.remove(sceneRef.current.roomRoot);
        const cleanRoom = buildArchitecturalRoom(DEFAULT_ROOM_CONFIG);
        sceneRef.current.scene.add(cleanRoom);
        sceneRef.current.roomRoot = cleanRoom;
        sceneRef.current.needsShadowUpdate = true;
      }
    }

    setImportedModels([]);
    stateRef.current.importedModels = [];
    setSelectedGlbId(null);
    stateRef.current.selectedGlbId = null;
    setAppliances([]);
    stateRef.current.appliances = [];
    setSelectedApplianceId(null);
    stateRef.current.selectedApplianceId = null;
    setRoomConfig(DEFAULT_ROOM_CONFIG);
    stateRef.current.roomConfig = DEFAULT_ROOM_CONFIG;
    setActiveCloudProject(null);

    persistWorkspace({
      importedModels: [],
      selectedGlbId: null,
      appliances: [],
      roomConfig: DEFAULT_ROOM_CONFIG
    });
    pushHistoryRef.current?.('Proiect Nou');

    showToast(
      lang === 'ro'
        ? '🆕 Proiect nou creat! Spațiul arhitectural este pregătit.'
        : lang === 'ru'
          ? '🆕 Новый проект создан! Пространство готово.'
          : '🆕 New project created! Architectural space is ready.'
    );
  }, [lang, persistWorkspace, setActiveCloudProject, showToast]);

  const handleApplyCloudProject = useCallback(
    async (proj: any, summary: CloudProjectSummary) => {
      if (!proj) return;

      if (sceneRef.current) {
        for (const m of stateRef.current.importedModels) {
          disposeModelHierarchy(m.id, sceneRef.current);
        }
      }

      if (proj.roomConfig) {
        setRoomConfig(proj.roomConfig);
        stateRef.current.roomConfig = proj.roomConfig;
        const ctx = sceneRef.current;
        if (ctx && ctx.scene) {
          if (ctx.roomRoot) ctx.scene.remove(ctx.roomRoot);
          const newRoomRoot = buildArchitecturalRoom(proj.roomConfig);
          ctx.scene.add(newRoomRoot);
          ctx.roomRoot = newRoomRoot;
          ctx.needsShadowUpdate = true;
        }
      }
      if (Array.isArray(proj.appliances)) {
        setAppliances(proj.appliances);
        stateRef.current.appliances = proj.appliances;
        if (sceneRef.current?.appliancesRootGroup) {
          while (sceneRef.current.appliancesRootGroup.children.length > 0) {
            sceneRef.current.appliancesRootGroup.remove(
              sceneRef.current.appliancesRootGroup.children[0]
            );
          }
          for (const app of proj.appliances) {
            const mesh = buildAppliance3DModel(app);
            sceneRef.current.appliancesRootGroup.add(mesh);
          }
        }
      }

      let hydratedMats = stateRef.current.materials;
      if (Array.isArray(proj.materials) && proj.materials.length > 0) {
        hydratedMats = await Promise.all(
          proj.materials.map(async (m: any) => {
            if (m.type === 'texture' && m.dataUrl) {
              try {
                const tex = await createTextureFromDataUrl(m.dataUrl);
                return { ...m, texture: tex };
              } catch {
                return { ...m, texture: null };
              }
            }
            return { ...m, texture: null };
          })
        );
        setMaterials(hydratedMats);
        stateRef.current.materials = hydratedMats;
      }

      if (proj.activeMatId) {
        setActiveMatId(proj.activeMatId);
        stateRef.current.activeMatId = proj.activeMatId;
      }
      if (proj.lightState) {
        setLightState(proj.lightState);
        stateRef.current.lightState = proj.lightState;
      }

      const restoredModels: any[] = [];
      if (Array.isArray(proj.importedModels)) {
        for (const m of proj.importedModels) {
          if (m.isCadAssembly && m.cadAssembly && sceneRef.current) {
            const mounted = mountCadAssemblyIntoScene(
              m.cadAssembly,
              {
                position: m.position,
                rotationYDeg: m.rotationYDeg,
                scale: m.scale
              },
              stateRef.current.materials,
              m.subParts || null
            );
            if (mounted) restoredModels.push(mounted);
            continue;
          }
          const b64 = m.b64Data || glbBinaryCacheRef.current.get(m.id);
          if (b64) {
            glbBinaryCacheRef.current.set(m.id, b64);
          }
          if (b64 && sceneRef.current) {
            const buf = base64ToArrayBuffer(b64);
            const mounted = await mountParsedGlbIntoScene(
              buf,
              b64,
              m.id,
              m.name,
              { position: m.position, rotationYDeg: m.rotationYDeg, scale: m.scale },
              m.subParts,
              hydratedMats
            );
            if (mounted) {
              restoredModels.push({
                ...m,
                ...mounted,
                b64Data: b64
              });
            }
          }
        }
        setImportedModels(restoredModels);
        stateRef.current.importedModels = restoredModels;
      }

      persistWorkspace({
        importedModels: restoredModels,
        roomConfig: proj.roomConfig || DEFAULT_ROOM_CONFIG,
        appliances: proj.appliances || [],
        materials: hydratedMats
      });
      markCloudSynced({ id: summary.id, name: summary.name });
    },
    [markCloudSynced, mountParsedGlbIntoScene, persistWorkspace]
  );

  // Auto-detect and load client 3D presentation link from URL query params (?share=... or ?p=...)
  useEffect(() => {
    if (loading) return;
    if (typeof window === 'undefined') return;

    const urlParams = new URLSearchParams(window.location.search);
    const shareId = urlParams.get('share') || urlParams.get('p');
    if (!shareId) return;

    let cancelled = false;

    (async () => {
      try {
        setSharedLoadingProgress(
          lang === 'ro'
            ? 'Se descarcă prezentarea 3D pentru client...'
            : 'Downloading 3D presentation for client...'
        );

        const sharedResult = await loadPublicSharedProject(shareId, (pct, status) => {
          if (!cancelled) {
            setSharedLoadingProgress(`${status} (${pct}%)`);
          }
        });

        if (sharedResult && sharedResult.payload && !cancelled) {
          const { summary: sMeta, payload: sPayload } = sharedResult;
          const fullSummary: CloudProjectSummary = {
            id: shareId,
            uid: 'public',
            name: sMeta?.name || 'Prezentare 3D Client',
            createdAt: sMeta?.createdAt || Date.now(),
            updatedAt: sMeta?.createdAt || Date.now(),
            modelsCount: Array.isArray(sPayload?.importedModels) ? sPayload.importedModels.length : 0,
            appliancesCount: Array.isArray(sPayload?.appliances) ? sPayload.appliances.length : 0,
            roomSummary: sMeta?.roomSummary || 'Scenă 3D CAD',
            thumbnailDataUrl: sMeta?.thumbnailDataUrl || null,
            chunkCount: sMeta?.chunkCount || 1,
            totalBytes: sMeta?.totalBytes || 0
          };

          await handleApplyCloudProject(sPayload, fullSummary);

          setIsSharedReadOnly(true);
          setSharedMeta({
            projectName: sMeta?.name || 'Proiect Bucătărie & Mobilier CAD',
            authorName: sMeta?.authorName || 'Studio Design & Producție',
            createdAt: sMeta?.createdAt
          });

          showToast(
            lang === 'ro'
              ? `👁️ Prezentare 3D încărcată: "${sMeta?.name || 'Proiect 3D'}"`
              : `👁️ 3D presentation loaded: "${sMeta?.name || '3D Project'}"`
          );
        }
      } catch (err: any) {
        console.error('Failed to auto-load shared project:', err);
        showToast(
          lang === 'ro'
            ? '⚠️ Link-ul de prezentare nu a putut fi deschis sau a expirat.'
            : '⚠️ Failed to open shared 3D project link.'
        );
      } finally {
        if (!cancelled) {
          setSharedLoadingProgress(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loading, handleApplyCloudProject, lang, showToast]);

  const handleSaveProject = useCallback(() => {
    const projectData = handleGetWorkspacePayloadForCloud();

    const jsonStr = JSON.stringify(projectData, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'proiect-cad-mobilier-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    URL.revokeObjectURL(url);

    showToast(
      lang === 'ro'
        ? '💾 Proiectul CAD a fost salvat și descărcat (.json)!'
        : lang === 'ru'
          ? '💾 Проект CAD сохранен и скачан (.json)!'
          : '💾 CAD Project saved and downloaded (.json)!'
    );
  }, [lang, activeMatId, materials, lightState, showToast]);

  const handleLoadProject = useCallback(async (file: File) => {
    try {
      const lowerName = file.name.toLowerCase();
      // If user selected any CAD or 3D model directly from Project menu
      if (
        lowerName.endsWith('.glb') ||
        lowerName.endsWith('.gltf') ||
        lowerName.endsWith('.b3d') ||
        lowerName.endsWith('.obj')
      ) {
        await handleImportGlbFiles([file]);
        return;
      }

      const text = await file.text();
      let proj: any = null;
      try {
        proj = JSON.parse(text);
      } catch {
        // If not JSON, check if it's an OBJ file or raw CAD
        if (lowerName.endsWith('.obj')) {
          await handleImportGlbFiles([file]);
          return;
        }
        alert('Fișier invalid. Alege un fișier de tip .json, .cadproj, .glb, .b3d sau .obj');
        return;
      }

      if (proj && (proj.format === 'B3D_CAD_FURNITURE_V1' || proj.format === 'D3D_CAD_FURNITURE_V1')) {
        await handleImportGlbFiles([file]);
        return;
      }

      if (!proj || (!proj.format && !proj.importedModels)) {
        alert('Fișier invalid. Alege un fișier de tip .json, .cadproj sau .glb');
        return;
      }

      if (sceneRef.current) {
        for (const m of stateRef.current.importedModels) {
          disposeModelHierarchy(m.id, sceneRef.current);
        }
      }

      if (proj.roomConfig) {
        handleChangeRoomConfig(proj.roomConfig);
      }
      if (Array.isArray(proj.appliances)) {
        setAppliances(proj.appliances);
        if (sceneRef.current?.appliancesRootGroup) {
          while (sceneRef.current.appliancesRootGroup.children.length > 0) {
            sceneRef.current.appliancesRootGroup.remove(sceneRef.current.appliancesRootGroup.children[0]);
          }
          for (const app of proj.appliances) {
            const mesh = buildAppliance3DModel(app);
            sceneRef.current.appliancesRootGroup.add(mesh);
          }
        }
      }

      if (Array.isArray(proj.materials)) {
        setMaterials(proj.materials);
      }
      if (proj.activeMatId) {
        setActiveMatId(proj.activeMatId);
      }
      if (proj.lightState) {
        setLightState(proj.lightState);
      }

      if (Array.isArray(proj.importedModels)) {
        setImportedModels(proj.importedModels);
        for (const m of proj.importedModels) {
          const b64 = m.b64Data || glbBinaryCacheRef.current.get(m.id);
          if (b64 && sceneRef.current) {
            const buf = base64ToArrayBuffer(b64);
            await mountParsedGlbIntoScene(
              buf,
              b64,
              m.id,
              m.name,
              { position: m.position, rotationYDeg: m.rotationYDeg, scale: m.scale },
              m.subParts,
              proj.materials || stateRef.current.materials
            );
          }
        }
      }

      persistWorkspace({
        importedModels: proj.importedModels || [],
        roomConfig: proj.roomConfig || DEFAULT_ROOM_CONFIG, appliances: proj.appliances || []
      });
      pushHistoryRef.current?.('Încărcare Proiect');

      showToast('📥 Proiect încărcat cu succes!');
    } catch (err) {
      console.error('Error loading project:', err);
      alert('Eroare la încărcarea fișierului: ' + err.message);
    }
  }, [persistWorkspace, showToast]);

  const handleExportFullSceneGlb = useCallback(async () => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    try {
      showToast(
        lang === 'ro'
          ? '⏳ Se exportă scena 3D în format .GLB...'
          : lang === 'ru'
            ? '⏳ Экспорт 3D сцены в .GLB...'
            : '⏳ Exporting 3D scene to .GLB...'
      );

      const toExport: THREE.Object3D[] = [];
      if (ctx.roomRoot && ctx.roomRoot.visible) {
        toExport.push(ctx.roomRoot);
      }
      if (ctx.importedRootGroup && ctx.importedRootGroup.children.length > 0) {
        toExport.push(ctx.importedRootGroup);
      }
      if (ctx.appliancesRootGroup && ctx.appliancesRootGroup.children.length > 0) {
        toExport.push(ctx.appliancesRootGroup);
      }

      if (toExport.length === 0) {
        showToast(
          lang === 'ro'
            ? '⚠️ Scena este goală, nu există mobilier de exportat'
            : lang === 'ru'
              ? '⚠️ Сцена пуста'
              : '⚠️ Scene is empty'
        );
        return;
      }

      const filename = `mobilier_scena_${new Date().toISOString().slice(0, 10)}.glb`;
      await downloadGlbExport(toExport, filename);

      showToast(
        lang === 'ro'
          ? '📦 Scena completă a fost exportată (.glb)!'
          : lang === 'ru'
            ? '📦 Сцена успешно экспортирована (.glb)!'
            : '📦 Full scene exported to .GLB!'
      );
    } catch (err) {
      console.error('Error exporting scene GLB:', err);
      showToast(
        lang === 'ro'
          ? '❌ Eroare la exportarea scenei GLB'
          : lang === 'ru'
            ? '❌ Ошибка экспорта сцены в GLB'
            : '❌ Error exporting scene to GLB'
      );
    }
  }, [lang, showToast]);

  const handleExportSceneB3D = useCallback(async () => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    try {
      showToast(
        lang === 'ro'
          ? '⏳ Se generează exportul tehnic CAD .B3D...'
          : lang === 'ru'
            ? '⏳ Экспорт технической модели .B3D...'
            : '⏳ Exporting technical CAD production file .B3D...'
      );

      const toExport: THREE.Object3D[] = [];
      if (ctx.importedRootGroup && ctx.importedRootGroup.children.length > 0) {
        toExport.push(ctx.importedRootGroup);
      }
      if (ctx.appliancesRootGroup && ctx.appliancesRootGroup.children.length > 0) {
        toExport.push(ctx.appliancesRootGroup);
      }

      const projectName = `proiect_cad_${new Date().toISOString().slice(0, 10)}`;
      await downloadB3DExport(
        toExport,
        stateRef.current.placedCabinets || [],
        stateRef.current.importedModels || [],
        stateRef.current.materials || [],
        'b3d',
        projectName
      );

      showToast(
        lang === 'ro'
          ? '🧱 Fișierul tehnic CAD .B3D a fost descărcat cu succes!'
          : lang === 'ru'
            ? '🧱 CAD файл .B3D успешно экспортирован!'
            : '🧱 Technical CAD .B3D file exported successfully!'
      );
    } catch (err) {
      console.error('Error exporting B3D:', err);
      showToast(
        lang === 'ro'
          ? '❌ Eroare la exportarea fișierului B3D'
          : '❌ Error exporting B3D file'
      );
    }
  }, [lang, showToast]);

  const handleExportSceneObj = useCallback(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    try {
      const toExport: THREE.Object3D[] = [];
      if (ctx.roomRoot && ctx.roomRoot.visible) {
        toExport.push(ctx.roomRoot);
      }
      if (ctx.importedRootGroup && ctx.importedRootGroup.children.length > 0) {
        toExport.push(ctx.importedRootGroup);
      }
      if (ctx.appliancesRootGroup && ctx.appliancesRootGroup.children.length > 0) {
        toExport.push(ctx.appliancesRootGroup);
      }

      if (toExport.length === 0) {
        showToast(lang === 'ro' ? '⚠️ Scena este goală' : '⚠️ Scene is empty');
        return;
      }

      const projectName = `mobilier_cad_${new Date().toISOString().slice(0, 10)}`;
      downloadObjExport(toExport, projectName);

      showToast(
        lang === 'ro'
          ? '📐 Geometria CAD (.obj + .mtl) a fost descărcată!'
          : '📐 CAD geometry (.obj + .mtl) exported!'
      );
    } catch (err) {
      console.error('Error exporting OBJ:', err);
      showToast('❌ Eroare la exportarea geometriei .OBJ');
    }
  }, [lang, showToast]);

  const handleExportModelGlb = useCallback(async (modelId: string) => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const parsed = ctx.importedMap[modelId];
    if (!parsed || !parsed.wrapperGroup) {
      showToast(lang === 'ro' ? '⚠️ Modelul nu a fost găsit' : '⚠️ Model not found');
      return;
    }
    const model = stateRef.current.importedModels.find((m) => m.id === modelId);
    const filename = `${model?.name || 'corp_3d'}.glb`;
    await downloadGlbExport([parsed.wrapperGroup], filename);
    showToast(
      lang === 'ro'
        ? `📦 Modelul "${model?.name || '3D'}" exportat în .GLB!`
        : `📦 Model "${model?.name || '3D'}" exported to .GLB!`
    );
  }, [lang, showToast]);

  const handleExportModelB3D = useCallback(async (modelId: string) => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const parsed = ctx.importedMap[modelId];
    if (!parsed || !parsed.wrapperGroup) {
      showToast(lang === 'ro' ? '⚠️ Modelul nu a fost găsit' : '⚠️ Model not found');
      return;
    }
    const model = stateRef.current.importedModels.find((m) => m.id === modelId);
    const filename = `${model?.name || 'corp_cad'}`;
    await downloadB3DExport(
      [parsed.wrapperGroup],
      [],
      model ? [model] : [],
      stateRef.current.materials || [],
      'b3d',
      filename
    );
    showToast(
      lang === 'ro'
        ? `🧱 Modelul "${model?.name || 'CAD'}" exportat în format .B3D!`
        : `🧱 Model "${model?.name || 'CAD'}" exported to .B3D!`
    );
  }, [lang, showToast]);

  const handleExportModelObj = useCallback((modelId: string) => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const parsed = ctx.importedMap[modelId];
    if (!parsed || !parsed.wrapperGroup) {
      showToast(lang === 'ro' ? '⚠️ Modelul nu a fost găsit' : '⚠️ Model not found');
      return;
    }
    const model = stateRef.current.importedModels.find((m) => m.id === modelId);
    const filename = `${model?.name || 'corp_cad'}`;
    downloadObjExport([parsed.wrapperGroup], filename);
    showToast(
      lang === 'ro'
        ? `📐 Modelul "${model?.name || 'CAD'}" exportat în .OBJ + .MTL!`
        : `📐 Model "${model?.name || 'CAD'}" exported to .OBJ + .MTL!`
    );
  }, [lang, showToast]);

  const handleChangeRoomConfig = useCallback((newConfig: RoomConfig) => {
    setRoomConfig(newConfig);
    stateRef.current.roomConfig = newConfig;

    const ctx = sceneRef.current;
    if (ctx && ctx.scene) {
      if (ctx.roomRoot) {
        ctx.scene.remove(ctx.roomRoot);
      }
      const newRoomRoot = buildArchitecturalRoom(newConfig);
      ctx.scene.add(newRoomRoot);
      ctx.roomRoot = newRoomRoot;
      ctx.needsShadowUpdate = true;
    }

    persistWorkspace({ roomConfig: newConfig });
    pushHistoryRef.current?.('Arhitectură Cameră', true);
  }, [persistWorkspace]);

  const handleAddAppliance = useCallback((def: ApplianceDefinition, finish: string) => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    const id = `app_${Date.now()}`;
    let pos = { x: (roomConfig.widthCm / 100) / 2, y: 0.85, z: (roomConfig.lengthCm / 100) / 2 };
    if (stateRef.current.selectedGlbId) {
      const selectedModel = stateRef.current.importedModels.find((m: any) => m.id === stateRef.current.selectedGlbId);
      if (selectedModel && selectedModel.position) {
        pos = {
          x: selectedModel.position[0],
          y: selectedModel.position[1] + (def.mountingType === 'countertop_cutout' ? 0.85 : 0.4),
          z: selectedModel.position[2]
        };
      }
    }

    const instance: ApplianceInstance = {
      id,
      type: def.type,
      name: lang === 'ro' ? def.nameRo : lang === 'ru' ? def.nameRu : def.nameEn,
      position: pos,
      rotation: { x: 0, y: 0, z: 0 },
      dimensions: { ...def.defaultDimensions },
      finish,
      powerKw: def.powerKw
    };

    const meshGroup = buildAppliance3DModel(instance);
    ctx.appliancesRootGroup.add(meshGroup);

    const updatedApps = [...(stateRef.current.appliances || []), instance];
    stateRef.current.appliances = updatedApps;
    setAppliances(updatedApps);
    persistWorkspace({ appliances: updatedApps });

    setSelectedApplianceId(id);
    setSelectedGlbId(null);
    ctx.transformControls.attach(meshGroup);
    ctx.transformControls.visible = true;
    pushHistoryRef.current?.('Adăugare Electrocasnic: ' + instance.name);

    showToast(
      lang === 'ro'
        ? `🍳 ${instance.name} adăugat în proiect!`
        : `🍳 ${instance.name} added to scene!`
    );
  }, [lang, roomConfig, persistWorkspace, showToast]);

  const handleDeleteAppliance = useCallback((id: string) => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    const meshGroup = ctx.appliancesRootGroup.children.find((c: any) => c.userData?.applianceId === id);
    if (meshGroup) {
      if (ctx.transformControls.object === meshGroup) {
        ctx.transformControls.detach();
        ctx.transformControls.visible = false;
      }
      ctx.appliancesRootGroup.remove(meshGroup);
    }

    const updatedApps = (stateRef.current.appliances || []).filter((a) => a.id !== id);
    stateRef.current.appliances = updatedApps;
    setAppliances(updatedApps);
    persistWorkspace({ appliances: updatedApps });
    if (selectedApplianceId === id) {
      setSelectedApplianceId(null);
    }
    pushHistoryRef.current?.('Ștergere Electrocasnic');
  }, [selectedApplianceId, persistWorkspace]);

  const handleSelectAppliance = useCallback((id: string | null) => {
    setSelectedApplianceId(id);
    const ctx = sceneRef.current;
    if (!ctx) return;

    if (!id) {
      if (selectedApplianceId) {
        ctx.transformControls.detach();
        ctx.transformControls.visible = false;
      }
      return;
    }

    setSelectedGlbId(null);
    const meshGroup = ctx.appliancesRootGroup.children.find((c: any) => c.userData?.applianceId === id);
    if (meshGroup) {
      ctx.transformControls.attach(meshGroup);
      ctx.transformControls.visible = true;
    }
  }, [selectedApplianceId]);

  useEffect(() => {
    if (is2DPlanMode && planCanvasRef.current) {
      drawArchitecturalFloorPlan(
        planCanvasRef.current,
        roomConfig,
        importedModels,
        appliances
      );
    }
  }, [is2DPlanMode, roomConfig, importedModels, appliances]);

  const handleDownload2DPlanPng = useCallback(() => {
    if (!planCanvasRef.current) return;
    const dataUrl = planCanvasRef.current.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `schita_2d_plan_${Date.now()}.png`;
    a.click();
  }, []);

  const handleToggleFasteners3d = useCallback(() => {
    setShowFasteners3d((prev) => {
      const next = !prev;
      const ctx = sceneRef.current;
      if (!ctx || !ctx.fastenersRootGroup) return next;

      while (ctx.fastenersRootGroup.children.length > 0) {
        const c = ctx.fastenersRootGroup.children[0];
        ctx.fastenersRootGroup.remove(c);
      }

      if (next) {
        stateRef.current.importedModels.forEach((m) => {
          const entry = ctx.importedMap[m.id];
          if (!entry || !entry.wrapperGroup) return;

          const config = m.furnitureConfig || m.cabinetConfig || {
            widthMm: 600,
            heightMm: 720,
            depthMm: 560,
            boardThicknessMm: 18,
            shelvesCount: 1,
            plinthHeightMm: 100,
            hasDoors: true
          };

          const { group } = createFastenerMeshes(config);
          group.scale.set(0.001, 0.001, 0.001);
          group.position.copy(entry.wrapperGroup.position);
          group.rotation.copy(entry.wrapperGroup.rotation);
          ctx.fastenersRootGroup.add(group);
        });

        ctx.fastenersRootGroup.visible = true;
      } else {
        ctx.fastenersRootGroup.visible = false;
      }

      ctx.needsShadowUpdate = true;
      showToast(
        next
          ? (lang === 'ro' ? '🔩 Feronerie & Îmbinări 3D: ACTIVAT' : lang === 'ru' ? '🔩 Крепеж 3D: ВКЛ' : '🔩 3D Fasteners: ON')
          : (lang === 'ro' ? '🔩 Feronerie & Îmbinări 3D: DEZACTIVAT' : lang === 'ru' ? '🔩 Крепеж 3D: ВЫКЛ' : '🔩 3D Fasteners: OFF')
      );
      return next;
    });
  }, [lang, showToast]);

  const handleExplodedProgressChange = useCallback((val) => {
    setExplodedProgress(val);
    const ctx = sceneRef.current;
    if (!ctx) return;

    const offsetM = (val / 100) * 0.25;

    stateRef.current.importedModels.forEach((m) => {
      const entry = ctx.importedMap[m.id];
      if (!entry || !entry.wrapperGroup) return;

      if (m.isCadAssembly && m.cadAssembly) {
        const cy = (m.cadAssembly.heightMm * 0.001) / 2;
        const explodeScale = (val / 100) * 0.65;
        entry.wrapperGroup.traverse((child: any) => {
          if (child.isMesh && child !== entry.wrapperGroup && child.userData?.cadPartId) {
            if (!child.userData.cadOrigPos) {
              child.userData.cadOrigPos = child.position.clone();
            }
            const orig = child.userData.cadOrigPos;
            const role = child.userData.partRole;
            const dx = orig.x;
            const dy = orig.y - cy;
            const dz = orig.z + (role === 'front' ? 0.12 : role === 'back' ? -0.12 : 0);
            child.position.set(
              orig.x + dx * explodeScale,
              orig.y + dy * explodeScale,
              orig.z + dz * explodeScale
            );
          }
        });
        return;
      }

      entry.wrapperGroup.traverse((child) => {
        if (child.isMesh && child !== entry.wrapperGroup) {
          if (!child.userData.cadOrigPos) {
            child.userData.cadOrigPos = child.position.clone();
          }
          const orig = child.userData.cadOrigPos;
          const name = (child.name || '').toLowerCase();

          if (name.includes('stang') || name.includes('left')) {
            child.position.x = orig.x - offsetM;
          } else if (name.includes('dreapt') || name.includes('right')) {
            child.position.x = orig.x + offsetM;
          } else if (name.includes('capac') || name.includes('top') || name.includes('blat')) {
            child.position.y = orig.y + offsetM;
          } else if (name.includes('fund') || name.includes('bottom') || name.includes('soclu')) {
            child.position.y = orig.y - offsetM;
          } else if (name.includes('spate') || name.includes('back') || name.includes('pfl')) {
            child.position.z = orig.z - offsetM;
          } else if (name.includes('front') || name.includes('door') || name.includes('usa') || name.includes('sertar')) {
            child.position.z = orig.z + offsetM * 1.5;
          } else {
            const dirX = orig.x >= 0 ? 1 : -1;
            child.position.x = orig.x + dirX * (offsetM * 0.5);
          }
        }
      });
    });

    ctx.needsShadowUpdate = true;
  }, []);

  const handleToggleWireframe = useCallback(() => {
    setWireframeActive((prev) => {
      const next = !prev;
      const ctx = sceneRef.current;
      if (!ctx) return next;

      ctx.scene.traverse((child) => {
        if (child.isMesh && child.material) {
          if (Array.isArray(child.material)) {
            child.material.forEach((mat) => {
              if (mat.name !== 'Mat_Gizmo') mat.wireframe = next;
            });
          } else {
            if (child.material.name !== 'Mat_Gizmo') child.material.wireframe = next;
          }
        }
      });

      showToast(
        next
          ? (lang === 'ro' ? '📐 Wireframe CAD: ACTIVAT' : lang === 'ru' ? '📐 Каркасный режим: ВКЛ' : '📐 Wireframe CAD: ON')
          : (lang === 'ro' ? '📐 Wireframe CAD: DEZACTIVAT' : lang === 'ru' ? '📐 Каркасный режим: ВЫКЛ' : '📐 Wireframe CAD: OFF')
      );
      return next;
    });
  }, [lang, showToast]);

  const handleTogglePartVisibility = useCallback((partId) => {
    const next = new Set(hiddenPartIdsRef.current);
    const isCurrentlyHidden = next.has(partId);
    if (isCurrentlyHidden) {
      next.delete(partId);
    } else {
      next.add(partId);
    }
    hiddenPartIdsRef.current = next;
    setHiddenPartIds(next);

    const ctx = sceneRef.current;
    if (ctx && ctx.importedMap[partId]) {
      ctx.importedMap[partId].wrapperGroup.visible = isCurrentlyHidden;
      ctx.needsShadowUpdate = true;
    }
    pushHistoryRef.current?.('Vizibilitate Piesă');
  }, []);

  const handleAddCustomPanel = useCallback(async (config) => {
    try {
      const {
        name = 'Panou Personalizat',
        orientation = 'horizontal',
        lengthMm = 600,
        widthMm = 400,
        thicknessMm = 18,
        edgeBanding = 'Cant ABS 1mm',
        material = 'PAL Melaminat Alb 18mm'
      } = config;

      let dimX = lengthMm / 1000;
      let dimY = thicknessMm / 1000;
      let dimZ = widthMm / 1000;

      if (orientation === 'vertical') {
        dimX = thicknessMm / 1000;
        dimY = lengthMm / 1000;
        dimZ = widthMm / 1000;
      } else if (orientation === 'frontal') {
        dimX = lengthMm / 1000;
        dimY = widthMm / 1000;
        dimZ = thicknessMm / 1000;
      }

      const panelGeo = new THREE.BoxGeometry(dimX, dimY, dimZ);
      const panelMat = new THREE.MeshStandardMaterial({
        color: 0xf4f4f2,
        roughness: 0.45,
        metalness: 0.02
      });
      const panelMesh = new THREE.Mesh(panelGeo, panelMat);
      panelMesh.name = name;
      panelMesh.position.set(0, dimY / 2, 0);

      const panelGroup = new THREE.Group();
      panelGroup.name = name;
      panelGroup.add(panelMesh);

      const { exportToGlbArrayBuffer } = await import('../utils/parametricCabinet');
      const buffer = await exportToGlbArrayBuffer(panelGroup);
      const b64 = arrayBufferToBase64(buffer);
      const modelId = `panel_custom_${Date.now()}`;

      const mounted = await mountParsedGlbIntoScene(
        buffer,
        b64,
        modelId,
        name,
        { pos: [1.8, 0.7, 1.4], rot: [0, 0, 0], scale: [1, 1, 1] },
        null,
        stateRef.current.materials
      );
      if (!mounted) return;

      mounted.panelCuttingList = [
        {
          cabinet: 'Panouri Libere',
          partName: name,
          lengthMm,
          widthMm,
          thicknessMm,
          qty: 1,
          material,
          grain: orientation === 'vertical' ? 'Vertical' : 'Orizontal',
          edgeBanding
        }
      ];

      const updatedModels = [...(stateRef.current.importedModels || []), mounted];
      stateRef.current.importedModels = updatedModels;
      setImportedModels(updatedModels);
      setSelectedGlbId(modelId);
      setGizmoMode('translate');
      persistWorkspace({ importedModels: updatedModels });
      pushHistoryRef.current?.('Adăugare Panou: ' + name);

      showToast(
        lang === 'ro'
          ? `📐 Panou generat: ${name} (${lengthMm}×${widthMm} mm)`
          : lang === 'ru'
            ? `📐 Деталь создана: ${name}`
            : `📐 Panel created: ${name}`
      );
    } catch (err) {
      console.error('Error adding custom panel:', err);
      showToast('❌ Eroare la adăugarea panoului');
    }
  }, [lang, mountParsedGlbIntoScene, persistWorkspace, showToast]);


  return (
    <TooltipProvider delayDuration={250}>
      <div
        id="loader"
        className={`fixed inset-0 bg-[#090A0C] z-[100] flex flex-col items-center justify-center gap-3.5 transition-opacity duration-300 print:hidden ${
          loading ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="w-[40px] h-[40px] rounded-full border-[3px] border-[#262B34] border-t-[#0F5773] animate-spin" />
        <div className="text-sm font-medium tracking-wide text-[#F5F7FA]">
          Se încarcă modelul 3D al bucătăriei...
        </div>
      </div>

      <div
        id="canvas-container"
        ref={canvasContainerRef}
        className="fixed inset-0 w-full h-full z-[1] touch-none print:hidden"
      />

      <div
        id="tooltip"
        ref={tooltipRef}
        className="fixed pointer-events-none z-30 bg-[#0F1115]/95 border border-[#17789E] text-[#F5F7FA] px-[11px] py-[7px] rounded-lg text-[0.75rem] font-medium shadow-[0_8px_20px_rgba(0,0,0,0.55)] opacity-0 [&.visible]:opacity-100 -translate-x-1/2 -translate-y-[130%] transition-opacity duration-100 whitespace-nowrap print:hidden"
      >
        <div ref={ttTitleRef} />
        <div className="text-[0.71rem] text-[#C9D1D9] font-mono mt-0.5" ref={ttDimsRef} style={{ display: 'none' }} />
        <div className="text-[0.66rem] text-[#8B949E] block mt-0.5" ref={ttSubRef} />
      </div>

      <div
        id="mobile-toast"
        className={`fixed top-[calc(74px+var(--safe-top))] left-1/2 -translate-x-1/2 bg-[#0F1115]/95 border border-[#17789E] text-[#F5F7FA] px-3.5 py-[7px] rounded-lg text-[0.78rem] font-medium z-[28] pointer-events-none transition-all duration-200 shadow-[0_8px_24px_rgba(0,0,0,0.5)] whitespace-nowrap print:hidden ${
          toastMsg ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2.5'
        }`}
      >
        {toastMsg}
      </div>

      <TopBar
        lang={lang}
        onChangeLang={handleChangeLang}
        dimsEnabled={dimsEnabled}
        onToggleDims={() => {
          if (dimMode === 'tape') {
            setDimMode('all');
            setDimsEnabled(true);
          } else {
            setDimsEnabled((v) => !v);
          }
        }}
        isTapeActive={dimsEnabled && dimMode === 'tape'}
        onToggleTapeMeasure={() => {
          if (dimsEnabled && dimMode === 'tape') {
            setDimMode('all');
            setDimsEnabled(false);
            handleClearTape();
          } else {
            setDimsEnabled(true);
            setDimMode('tape');
            handleClearTape();
            showToast(lang === 'ro' ? '🎯 Mod Ruletă 3D: Dă click pe 2 puncte pe orice suprafață' : '🎯 3D Tape Measure: Click 2 points on any surface');
          }
        }}
        panelOpen={panelOpen}
        onTogglePanel={() => setPanelOpen((v) => !v)}
        canUndo={canUndo}
        onUndo={handleUndo}
        canRedo={canRedo}
        onRedo={handleRedo}
        is2DPlanMode={is2DPlanMode}
        onToggle2DPlanMode={() => setIs2DPlanMode((v) => !v)}
        onNewProject={handleNewProject}
        onSaveProject={handleSaveProject}
        onLoadProject={handleLoadProject}
        onOpenTechnicalReport={() => setTechnicalReportOpen(true)}
        magneticSnapEnabled={magneticSnapEnabled}
        onToggleMagneticSnap={() => setMagneticSnapEnabled((v) => !v)}
        onCaptureScreenshot={handleCaptureScreenshot}
        onExportSceneGlb={handleExportFullSceneGlb}
        onExportSceneB3D={handleExportSceneB3D}
        onExportSceneObj={handleExportSceneObj}
        currentUser={currentUser}
        activeCloudProjectName={activeCloudProject?.name || null}
        hasUnsavedCloudChanges={hasUnsavedCloudChanges}
        cloudSyncStatus={cloudSyncStatus}
        cloudAutosaveEnabled={cloudAutosaveEnabled}
        onQuickCloudSave={triggerQuickCloudSave}
        collisionCount={collisionIssues.length}
        onToggleCollisionPanel={() => setCollisionPanelOpen((v) => !v)}
        onOpenUserProfile={() => setUserProfileModalOpen(true)}
        onOpenPhotorealRender={() => setPhotorealRenderOpen(true)}
        onOpenShareModal={() => setShareModalOpen(true)}
        isSharedReadOnly={isSharedReadOnly}
        sharedMeta={sharedMeta}
      />

      {/* Live 3D Collision & Clearance Diagnostics Panel */}
      {collisionPanelOpen && collisionIssues.length > 0 && (
        <div className="fixed top-[60px] right-4 z-[95] w-[340px] max-w-[92vw] rounded-xl border border-amber-500/40 bg-[#0F1115]/95 p-3 text-[#F5F7FA] shadow-[0_12px_36px_rgba(0,0,0,0.65)] backdrop-blur-md print:hidden">
          <div className="mb-2 flex items-center justify-between border-b border-white/[0.08] pb-2">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-amber-300">
              <span>⚠️</span>
              <span>
                {lang === 'ro'
                  ? `Verificare Coliziuni & Gabarit (${collisionIssues.length})`
                  : lang === 'ru'
                  ? `Проверка коллизий и зазоров (${collisionIssues.length})`
                  : `Collision & Clearance Check (${collisionIssues.length})`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCollisionPanelOpen(false)}
              className="rounded px-1.5 py-0.5 text-[11px] text-[#9BA3AE] transition hover:bg-white/10 hover:text-white"
            >
              ✕
            </button>
          </div>
          <div className="flex max-h-[260px] flex-col gap-1.5 overflow-y-auto pr-0.5">
            {collisionIssues.map((issue) => {
              const msg =
                lang === 'ro'
                  ? issue.messageRo
                  : lang === 'ru'
                  ? issue.messageRu
                  : issue.messageEn;
              const isError = issue.severity === 'error';
              return (
                <button
                  key={issue.id}
                  type="button"
                  onClick={() => {
                    const isGlb = importedModels.some((m: any) => m.id === issue.subjectId);
                    if (isGlb) {
                      setSelectedGlbId(issue.subjectId);
                      setSelectedApplianceId(null);
                    } else {
                      setSelectedApplianceId(issue.subjectId);
                      setSelectedGlbId(null);
                    }
                  }}
                  className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-[11.5px] leading-snug transition ${
                    isError
                      ? 'border-red-500/30 bg-red-950/35 text-red-100 hover:bg-red-950/55'
                      : 'border-amber-500/30 bg-amber-950/30 text-amber-100 hover:bg-amber-950/50'
                  }`}
                >
                  <span className="mt-0.5 shrink-0 text-[11px]">
                    {isError ? '🔴' : '🟡'}
                  </span>
                  <span className="flex-1">{msg}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 3D Tape Measure Floating HUD */}
      {dimsEnabled && dimMode === 'tape' && (
        <div className="fixed top-[58px] left-1/2 z-[100] flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-lg border border-[#355E43] bg-[#0F1115]/95 px-4 py-2 text-[#F5F7FA] shadow-[0_8px_28px_rgba(0,0,0,0.65)] backdrop-blur-md">
          <div className="flex items-center gap-2">
            <span className="text-base">🎯</span>
            <div>
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-white">
                <span>{lang === 'ro' ? 'Ruletă 3D' : lang === 'ru' ? 'Рулетка 3D' : '3D Tape Measure'}</span>
                <span
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    tapeHasPointA
                      ? 'border-[#355E43] bg-[#1F3627] text-white'
                      : 'border-white/[0.12] bg-[#14171C] text-[#C9D1D9]'
                  }`}
                >
                  {tapeHasPointA
                    ? (lang === 'ro' ? 'PAS 2: CLICK PE AL 2-LEA PUNCT' : 'STEP 2: CLICK 2ND POINT')
                    : (lang === 'ro' ? 'PAS 1: CLICK PE PRIMUL PUNCT' : 'STEP 1: CLICK 1ST POINT')}
                </span>
                <span
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                    tapeSnapType === 'vertex'
                      ? 'border-[#17789E] bg-[#0F5773] text-white'
                      : tapeSnapType === 'edge'
                        ? 'border-[#355E43] bg-[#1F3627] text-white'
                        : 'border-white/[0.08] bg-[#14171C] text-[#8B949E]'
                  }`}
                >
                  {tapeSnapType === 'vertex'
                    ? (lang === 'ro' ? '🧲 Colț' : '🧲 Corner')
                    : tapeSnapType === 'edge'
                      ? (lang === 'ro' ? '📐 Muchie' : '📐 Edge')
                      : (lang === 'ro' ? '● Suprafață' : '● Surface')}
                </span>
                {tapeLockedAxis && (
                  <span className="rounded-md border border-[#17789E] bg-[#0F5773] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    🔒 Axă {tapeLockedAxis}
                  </span>
                )}
                {tapeLiveDistCm !== null && (
                  <span className="rounded-md border border-[#355E43] bg-[#1F3627] px-1.5 py-0.5 text-[11px] font-mono font-semibold text-white">
                    {fmtCm(tapeLiveDistCm)} cm
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[#8B949E]">
                {tapeHasPointA
                  ? (lang === 'ro' ? 'Apasă pe suprafața țintă pentru a calcula distanța' : 'Click destination surface to compute distance')
                  : (lang === 'ro' ? 'Apasă pe orice colț, cant sau punct de pe mobilă/perete/podea' : 'Click on any edge, point or surface on furniture/wall/floor')}
              </div>
            </div>
          </div>

          {tapeMeasurement && (
            <div className="flex flex-col rounded-md border border-[#355E43] bg-[#1F3627]/70 px-2.5 py-1 leading-tight">
              <div className="text-[13px] font-bold text-white">
                📏 {tapeMeasurement.labelStr}
              </div>
              <div className="text-[10.5px] font-medium text-[#C9D1D9]">
                ΔX: {fmtCm(tapeMeasurement.dxCm)} · ΔY: {fmtCm(tapeMeasurement.dyCm)} · ΔZ: {fmtCm(tapeMeasurement.dzCm)} cm
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleClearTape}
              className="rounded-md border border-white/[0.1] bg-[#14171C] px-2 py-1 text-[11px] text-[#C9D1D9] hover:bg-[#1C2027] hover:text-white transition-colors cursor-pointer"
              title="Resetează măsurătorile de pe scenă"
            >
              🔄 {lang === 'ro' ? 'Reset' : 'Clear'}
            </button>
            <button
              type="button"
              onClick={() => {
                setDimMode('all');
                setDimsEnabled(false);
                handleClearTape();
              }}
              className="rounded-md border border-white/[0.12] bg-[#1C2027] px-2 py-1 text-[11px] font-semibold text-[#F5F7FA] hover:bg-[#262B34] transition-colors cursor-pointer"
              title="Ieși din modul ruletă"
            >
              ✕ {lang === 'ro' ? 'Închide' : 'Close'}
            </button>
          </div>
        </div>
      )}

      {/* Shared Client Presentation Top Notification Bar */}
      {isSharedReadOnly && (
        <div className="fixed top-[56px] left-1/2 z-[100] flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-lg border border-white/[0.08] bg-[#0F1115]/95 px-4 py-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.6)] backdrop-blur-md">
          <div className="flex items-center gap-2">
            <span className="text-base">👁️</span>
            <div>
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#F5F7FA]">
                <span>{sharedMeta?.projectName || 'Prezentare 3D Interactivă'}</span>
                <span className="rounded-md border border-[#355E43] bg-[#1F3627] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  MOD CLIENT (DOAR VIZUALIZARE)
                </span>
              </div>
              <div className="text-[11px] text-[#8B949E]">
                {sharedMeta?.authorName ? `Pregătit de: ${sharedMeta.authorName} • ` : ''}
                {lang === 'ro'
                  ? 'Apasă pe uși sau sertare pentru deschidere • Rotește și mărește liber'
                  : 'Click on doors or drawers to open/close • Orbit & zoom freely'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShareModalOpen(true)}
            className="whitespace-nowrap rounded-md border border-[#17789E] bg-[#0F5773] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#146E91] transition-colors cursor-pointer"
          >
            🔗 {lang === 'ro' ? 'Trimite mai departe' : 'Share link'}
          </button>
        </div>
      )}

      {/* Loading overlay during remote share sync */}
      {sharedLoadingProgress && (
        <div className="fixed inset-0 z-[10000] flex flex-col items-center justify-center gap-3 bg-[#090A0C]/92 backdrop-blur-md">
          <div className="w-10 h-10 rounded-full border-[3px] border-[#262B34] border-t-[#0F5773] animate-spin" />
          <div className="text-[14px] font-semibold text-[#F5F7FA]">
            {sharedLoadingProgress}
          </div>
        </div>
      )}

      <aside
        id="side-panel"
        className={`fixed top-[calc(64px+var(--safe-top))] right-[calc(12px+var(--safe-right))] bottom-[calc(64px+var(--safe-bottom))] w-[420px] max-w-[calc(100vw-24px)] bg-[#0F1115]/95 backdrop-blur-xl border border-white/[0.08] rounded-xl flex flex-col z-[25] shadow-[0_20px_50px_rgba(0,0,0,0.65)] transition-all duration-300 overflow-y-auto overflow-x-hidden [&::-webkit-scrollbar]:w-[5px] [&::-webkit-scrollbar-thumb]:bg-white/15 [&::-webkit-scrollbar-thumb]:rounded print:hidden max-md:top-auto max-md:left-0 max-md:right-0 max-md:bottom-0 max-md:w-full max-md:max-w-full max-md:max-h-[84vh] max-md:rounded-t-2xl max-md:rounded-b-none max-md:pb-[calc(10px+var(--safe-bottom))] ${
          mobileSheetFull ? 'max-md:h-[82vh]' : 'max-md:h-[48vh]'
        } ${
          panelOpen
            ? 'opacity-100 translate-x-0 max-md:translate-y-0'
            : 'translate-x-[405px] opacity-0 pointer-events-none max-md:translate-x-0 max-md:translate-y-[105%] max-md:opacity-100'
        }`}
      >
        <div
          className="hidden max-md:flex flex-col items-center px-3.5 pt-2 pb-1.5 border-b border-white/[0.08] cursor-pointer shrink-0 sticky top-0 z-[15] bg-[#0F1115]/95 backdrop-blur-md"
          onClick={() => setMobileSheetFull((v) => !v)}
          onTouchStart={(e) => {
            if (e.touches && e.touches.length === 1) {
              sheetTouchStartYRef.current = e.touches[0].clientY;
            }
          }}
          onTouchEnd={(e) => {
            if (
              sheetTouchStartYRef.current !== null &&
              e.changedTouches &&
              e.changedTouches.length > 0
            ) {
              const dy = e.changedTouches[0].clientY - sheetTouchStartYRef.current;
              sheetTouchStartYRef.current = null;
              if (dy < -30) {
                setMobileSheetFull(true);
              } else if (dy > 30) {
                if (mobileSheetFull) {
                  setMobileSheetFull(false);
                } else {
                  setPanelOpen(false);
                }
              }
            }
          }}
        >
          <div className="w-10 h-1 rounded-sm bg-white/25 mb-1.5" />
          <div className="w-full flex items-center justify-between text-[0.8rem] font-semibold text-[#8B949E]">
            <span>{dict.controlsToggle}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="bg-[#1C2027] border border-white/[0.08] text-[#F5F7FA] h-[26px] rounded-md px-2 text-[0.7rem] cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  setMobileSheetFull((v) => !v);
                }}
              >
                {mobileSheetFull ? '⬇️ 50%' : '⬆️ 85%'}
              </button>
              <button
                type="button"
                className="bg-[#1C2027] border border-white/[0.08] text-[#F5F7FA] w-[26px] h-[26px] rounded-full text-[0.85rem] cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  setPanelOpen(false);
                }}
              >
                ✕
              </button>
            </div>
          </div>
        </div>

        {/* Studio Top Navigation Tab Bar (Radix UI Tabs) */}
        <Tabs value={activeStudioTab} onValueChange={(v) => setActiveStudioTab(v as any)}>
          <TabsList className="flex items-stretch w-full rounded-none border-x-0 border-t-0 border-b border-white/[0.08] bg-[#090A0C]/95 p-1.5 gap-1 sticky top-0 max-md:top-[45px] z-10 backdrop-blur-md max-md:overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {[
              { value: 'furniture', icon: '🛋️', label: dict.tabFurniture, title: dict.tabFurniture },
              {
                value: 'appliances',
                icon: '🍳',
                label: lang === 'ro' ? 'Tehnică' : lang === 'ru' ? 'Техника' : 'Appliances',
                title: lang === 'ro' ? 'Electrocasnice' : lang === 'ru' ? 'Техника' : 'Appliances'
              },
              { value: 'materials', icon: '🎨', label: dict.tabMaterials, title: dict.tabMaterials },
              { value: 'models', icon: '📦', label: dict.tab3DModels, title: dict.tab3DModels },
              {
                value: 'architecture',
                icon: '🏛️',
                label: lang === 'ro' ? 'Cameră' : lang === 'ru' ? 'Комната' : 'Room',
                title: lang === 'ro' ? 'Arhitectură Cameră' : lang === 'ru' ? 'Архитектура комнаты' : 'Room Architecture'
              },
              { value: 'tree', icon: '🌲', label: dict.tabModelTree || 'Arbore CAD', title: dict.tabModelTree || 'Arbore CAD' },
              { value: 'lighting', icon: '💡', label: dict.tabLighting, title: dict.tabLighting }
            ].map((t) => (
              <TabsTrigger
                key={t.value}
                value={t.value}
                title={t.title}
                className="group flex-1 min-w-0 max-md:min-w-[50px] flex flex-col items-center justify-center gap-[3px] px-1 py-2 max-md:py-[7px] max-md:px-[3px] bg-transparent border border-transparent rounded-md text-[#8B949E] cursor-pointer transition-all duration-150 hover:bg-[#1C2027] hover:text-[#F5F7FA] data-[state=active]:bg-[#0F5773] data-[state=active]:border-[#17789E] data-[state=active]:text-white"
              >
                <span className="text-[1.1rem] leading-none transition-transform group-data-[state=active]:scale-105">
                  {t.icon}
                </span>
                <span className="text-[0.65rem] font-semibold tracking-tight whitespace-nowrap overflow-hidden text-ellipsis max-w-full">
                  {t.label}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {/* Studio Content Area */}
        <div className="flex-1">
          <Suspense fallback={<div className="p-4 text-xs text-[#8B949E]">Se încarcă...</div>}>
          {activeStudioTab === 'architecture' && (
            <ArchitecturalRoomSection
              lang={lang}
              roomConfig={roomConfig}
              onChangeRoomConfig={handleChangeRoomConfig}
              onOpen2DPlanView={() => setIs2DPlanMode(true)}
            />
          )}

          {activeStudioTab === 'appliances' && (
            <ApplianceCatalogSection
              lang={lang}
              appliances={appliances}
              selectedApplianceId={selectedApplianceId}
              onAddAppliance={handleAddAppliance}
              onSelectAppliance={handleSelectAppliance}
              onDeleteAppliance={handleDeleteAppliance}
            />
          )}

          {activeStudioTab === 'furniture' && (
            <FurnitureCadStudioSection
              lang={lang}
              materials={materials}
              activeMatId={activeMatId}
              placedAssemblies={importedModels
                .filter((im) => im.isCadAssembly && im.cadAssembly)
                .map((im) => ({
                  id: im.id,
                  name: im.name,
                  position: im.position,
                  cadAssembly: im.cadAssembly
                }))}
              selectedModelId={selectedGlbId}
              selectedPartId={selectedCadPartId}
              editPartIn3D={editPartIn3D}
              onToggleEditPartIn3D={setEditPartIn3D}
              explodedProgress={explodedProgress}
              onChangeExplodedProgress={handleExplodedProgressChange}
              onSelectModel={(id) => {
                setSelectedGlbId(id);
                setGizmoMode('translate');
              }}
              onSelectPartId={setSelectedCadPartId}
              onMountAssembly={handleMountCadAssembly}
              onMountMultipleAssemblies={handleMountMultipleCadAssemblies}
              onUpdateAssembly={handleUpdateCadAssembly}
              onDeleteAssembly={handleDeleteGlb}
              onOpenTechnicalReport={() => setTechnicalReportOpen(true)}
            />
          )}

          {activeStudioTab === 'materials' && (
            <MaterialStudioSection
              lang={lang}
              materials={materials}
              activeMatId={activeMatId}
              onSelectMaterial={(id) => {
                setActiveMatId(id);
                persistWorkspace({ activeMatId: id });
              }}
              onUploadTextures={handleUploadTextures}
              onAddColorMaterial={handleAddColorMaterial}
              onDeleteMaterial={handleDeleteMaterial}
              onDeleteAllMaterials={handleDeleteAllMaterials}
              onResetFurnitureToWhite={handleResetFurnitureToWhite}
              onUpdateActiveMaterialProp={handleUpdateActiveMaterialProp}
              paintModeActive={paintModeActive}
              onTogglePaintMode={() => setPaintModeActive((v) => !v)}
              onApplyToSelectedModel={handleApplyMatToSelectedModel}
              onApplyToAllModels={handleApplyMatToAllModels}
            />
          )}

          {activeStudioTab === 'models' && (
            <GlbImporterSection
              lang={lang}
              importedModels={importedModels}
              selectedGlbId={selectedGlbId}
              onSelectGlb={(id) => {
                setSelectedGlbId(id);
                if (!gizmoMode) setGizmoMode('translate');
              }}
              onImportGlbFiles={handleImportGlbFiles}
              onDeleteGlb={handleDeleteGlb}
              onDuplicateGlb={handleDuplicateGlb}
              gizmoMode={gizmoMode}
              onSetGizmoMode={setGizmoMode}
              placeOnSurfaceMode={placeOnSurfaceMode}
              onTogglePlaceOnSurface={() => setPlaceOnSurfaceMode((v) => !v)}
              onUpdateGlbTransform={handleUpdateGlbTransform}
              onPaintWholeGlbWithActiveMat={handlePaintWholeGlbWithActiveMat}
              onColorWholeGlb={handleColorWholeGlb}
              onResetGlbMaterials={handleResetGlbMaterials}
              onPaintGlbSubMeshWithActiveMat={handlePaintGlbSubMeshWithActiveMat}
              onColorGlbSubMesh={handleColorGlbSubMesh}
              onSetGlbSubMeshMechanism={handleSetGlbSubMeshMechanism}
              onToggleGlbSubMeshOpen={handleToggleGlbSubMeshOpen}
              onToggleAllGlbParts={handleToggleAllGlbParts}
              onAutoDetectGlbMechanisms={handleAutoDetectGlbMechanisms}
              onClearGlbMechanisms={handleClearGlbMechanisms}
              onToggleNativeGlbAnimation={handleToggleNativeGlbAnimation}
              onOptimizeGlb={handleOptimizeGlb}
              onExportModelGlb={handleExportModelGlb}
              onExportModelB3D={handleExportModelB3D}
              onExportModelObj={handleExportModelObj}
              onUpdateGlbSubPartTransform={handleUpdateGlbSubPartTransform}
              onDeleteGlbSubPart={handleDeleteGlbSubPart}
              onRestoreGlbSubPart={handleRestoreGlbSubPart}
              onDuplicateGlbSubPart={handleDuplicateGlbSubPart}
              onAddPartToGlbModel={handleAddPartToGlbModel}
              onOpenPartContextMenu={(modelId, subIdx) =>
                setPartContextMenu({
                  x: Math.max(20, window.innerWidth / 2 - 190),
                  y: Math.max(60, window.innerHeight / 2 - 240),
                  modelId,
                  subIdx
                })
              }
            />
          )}

          {activeStudioTab === 'lighting' && (
            <LightingStudioSection
              lang={lang}
              lightState={lightState}
              onChangeLightState={handleChangeLightState}
              showLightOrb={showLightOrb}
              onToggleLightOrb={handleToggleLightOrb}
            />
          )}

          {activeStudioTab === 'tree' && (
            <ModelTreePanel
              lang={lang}
              importedModels={importedModels}
              appliances={appliances}
              explodedProgress={explodedProgress}
              onChangeExplodedProgress={handleExplodedProgressChange}
              showFasteners3d={showFasteners3d}
              onToggleFasteners3d={handleToggleFasteners3d}
              wireframeActive={wireframeActive}
              onToggleWireframe={handleToggleWireframe}
              selectedPartId={selectedGlbId || selectedApplianceId}
              onSelectPart={(id) => {
                if (appliances.some((a) => a.id === id)) {
                  handleSelectAppliance(id);
                } else {
                  setSelectedGlbId(id);
                  setGizmoMode('translate');
                }
              }}
              onTogglePartVisibility={handleTogglePartVisibility}
              hiddenPartIds={hiddenPartIds}
              onAddCustomPanel={handleAddCustomPanel}
              onDeleteModel={(id) => {
                if (appliances.some((a) => a.id === id)) {
                  handleDeleteAppliance(id);
                } else {
                  handleDeleteGlb(id);
                }
              }}
            />
          )}
          </Suspense>
        </div>
      </aside>

      <CameraPresetsBar
        lang={lang}
        onSelectCamera={handleSelectCamera}
        autoRotate={autoRotate}
        onToggleAutoRotate={handleToggleAutoRotate}
      />

      {/* 2D Architectural Floor Plan Overlay */}
      {is2DPlanMode && (
        <div className="fixed inset-0 z-[2000] flex flex-col bg-[#090A0C]/96 backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0F1115] px-5 py-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F5F7FA]">
              <span>📐</span>
              <strong>
                {lang === 'ro'
                  ? 'Schiță 2D Plan Arhitectural & Mobilier'
                  : lang === 'ru'
                  ? '2D Архитектурный план помещения'
                  : '2D Architectural Floor Plan'}
              </strong>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#355E43] bg-[#1F3627] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2A4935] transition-colors cursor-pointer"
                onClick={handleDownload2DPlanPng}
                title="Descarcă Schiță Plan PNG"
              >
                <span>📥</span>
                <span>{lang === 'ro' ? 'Exportă Plan PNG' : 'Export Plan PNG'}</span>
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#17789E] bg-[#0F5773] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#146E91] transition cursor-pointer"
                onClick={() => setIs2DPlanMode(false)}
              >
                <span>🏛️</span>
                <span>{lang === 'ro' ? 'Înapoi la Perspectivă 3D' : 'Back to 3D View'}</span>
              </button>
            </div>
          </div>
          <div className="flex flex-1 items-center justify-center overflow-auto p-4">
            <canvas
              ref={planCanvasRef}
              width={1600}
              height={1200}
              className="max-h-full max-w-full rounded-xl border border-white/[0.08] bg-[#090A0C] shadow-2xl"
            />
          </div>
        </div>
      )}

      {/* Floating Quick-Bar for Selected 3D Sub-Part (Smartphone & Desktop 1-Tap Access) */}
      {selectedSubPart && !partContextMenu && (() => {
        const qModel = importedModels.find((m) => m.id === selectedSubPart.modelId);
        const qSp = qModel?.subParts?.[selectedSubPart.subIdx];
        if (!qModel || !qSp || qSp.deleted) return null;
        const hasMech = qSp.mechType && qSp.mechType !== 'none';

        return (
          <div className="fixed bottom-[64px] left-1/2 z-[150] flex max-w-[95vw] -translate-x-1/2 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0F1115]/95 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
            <span className="whitespace-nowrap rounded bg-[#0F5773] px-1.5 py-0.5 text-[11px] font-semibold text-white">
              #{selectedSubPart.subIdx + 1}
            </span>
            <span className="max-w-[120px] truncate text-xs font-medium text-[#F5F7FA]">
              {qSp.name}
            </span>
            {hasMech && (
              <button
                type="button"
                className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  qSp.isOpen
                    ? 'border-[#355E43] bg-[#1F3627] text-white'
                    : 'border-[#17789E] bg-[#0F5773] text-white'
                }`}
                onClick={() =>
                  handleToggleGlbSubMeshOpen(
                    selectedSubPart.modelId,
                    selectedSubPart.subIdx
                  )
                }
              >
                {qSp.isOpen ? '🔓 Închide' : '🔓 Deschide'}
              </button>
            )}
            <button
              type="button"
              className="whitespace-nowrap rounded-md border border-[#17789E] bg-[#0F5773] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#146E91] transition-colors cursor-pointer"
              onClick={() =>
                setPartContextMenu({
                  x: Math.max(16, window.innerWidth / 2 - 175),
                  y: Math.max(60, window.innerHeight / 2 - 240),
                  modelId: selectedSubPart.modelId,
                  subIdx: selectedSubPart.subIdx
                })
              }
            >
              ✏️ Editează Piesa
            </button>
            <button
              type="button"
              className="whitespace-nowrap rounded-md border border-white/[0.08] bg-[#14171C] px-1.5 py-1 text-[11px] text-[#C9D1D9] hover:bg-[#1C2027] transition-colors cursor-pointer"
              onClick={() =>
                handlePaintGlbSubMeshWithActiveMat(
                  selectedSubPart.modelId,
                  selectedSubPart.subIdx
                )
              }
              title="Aplică materialul activ"
            >
              🖌️
            </button>
            <button
              type="button"
              className="rounded-md border border-white/[0.08] bg-[#14171C] px-1.5 py-1 text-[11px] text-[#8B949E] hover:text-white transition-colors cursor-pointer"
              onClick={() => setSelectedSubPart(null)}
            >
              ✕
            </button>
          </div>
        );
      })()}

      {/* Floating 3D Right-Click / Long-Press CAD Part Context Menu & Editor */}
      {partContextMenu && (() => {
        const ctxModel = importedModels.find(
          (m) => m.id === partContextMenu.modelId
        );
        const ctxSp = ctxModel?.subParts?.[partContextMenu.subIdx];
        const ctxEntry = sceneRef.current?.importedMap?.[partContextMenu.modelId];
        const ctxMesh = ctxEntry?.meshes?.[partContextMenu.subIdx];
        if (!ctxModel || !ctxSp) return null;

        const baseBoxSize = ctxMesh?.userData?.boxM?.size || {
          x: 0.6,
          y: 0.72,
          z: 0.018
        };
        const baseXMm = Math.max(1, baseBoxSize.x * 1000);
        const baseYMm = Math.max(1, baseBoxSize.y * 1000);
        const baseZMm = Math.max(1, baseBoxSize.z * 1000);

        const curScale: [number, number, number] = Array.isArray(
          ctxSp.customScale
        )
          ? [
              ctxSp.customScale[0] || 1,
              ctxSp.customScale[1] || 1,
              ctxSp.customScale[2] || 1
            ]
          : [1, 1, 1];
        const curOff: [number, number, number] = Array.isArray(
          ctxSp.customOffset
        )
          ? [
              ctxSp.customOffset[0] || 0,
              ctxSp.customOffset[1] || 0,
              ctxSp.customOffset[2] || 0
            ]
          : [0, 0, 0];
        const curRot: [number, number, number] = Array.isArray(
          ctxSp.customRotDeg
        )
          ? [
              ctxSp.customRotDeg[0] || 0,
              ctxSp.customRotDeg[1] || 0,
              ctxSp.customRotDeg[2] || 0
            ]
          : [0, 0, 0];

        const curXMm = Math.round(baseXMm * curScale[0]);
        const curYMm = Math.round(baseYMm * curScale[1]);
        const curZMm = Math.round(baseZMm * curScale[2]);

        const dxMm = Math.round(curOff[0] * 1000);
        const dyMm = Math.round(curOff[1] * 1000);
        const dzMm = Math.round(curOff[2] * 1000);

        const hasMech = ctxSp.mechType && ctxSp.mechType !== 'none';
        const leftPx =
          typeof window !== 'undefined'
            ? Math.max(12, Math.min(partContextMenu.x, window.innerWidth - 365))
            : partContextMenu.x;
        const topPx =
          typeof window !== 'undefined'
            ? Math.max(58, Math.min(partContextMenu.y, window.innerHeight - 540))
            : partContextMenu.y;

        return (
          <div
            className="fixed z-[250] flex w-[345px] max-w-[94vw] flex-col gap-2.5 rounded-xl border border-white/[0.08] bg-[#0F1115]/96 p-3 text-[#F5F7FA] shadow-2xl backdrop-blur-xl"
            onContextMenu={(e) => e.preventDefault()}
            style={{
              left: `${leftPx}px`,
              top: `${topPx}px`
            }}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-1.5 border-b border-white/[0.08] pb-2">
              <div className="flex flex-1 items-center gap-1.5">
                <span className="rounded bg-[#0F5773] px-1.5 py-0.5 text-[11px] font-semibold text-white">
                  #{partContextMenu.subIdx + 1}
                </span>
                <input
                  type="text"
                  value={ctxSp.name || ''}
                  onChange={(e) =>
                    handleUpdateGlbSubPartTransform(
                      partContextMenu.modelId,
                      partContextMenu.subIdx,
                      { name: e.target.value }
                    )
                  }
                  className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-0.5 text-xs font-medium text-[#F5F7FA] outline-none focus:border-[#0F5773]"
                />
              </div>
              <button
                type="button"
                onClick={() => setPartContextMenu(null)}
                className="flex h-6 w-6 items-center justify-center rounded-md border border-white/[0.08] bg-[#1C2027] text-xs font-semibold text-[#C9D1D9] hover:bg-[#262B34] hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* 1. Mechanism Type Selector */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#8B949E]">
                <span>⚙️ TIP PIESĂ & MECANISM DESCHIDERE</span>
                {hasMech && (
                  <button
                    type="button"
                    onClick={() =>
                      handleToggleGlbSubMeshOpen(
                        partContextMenu.modelId,
                        partContextMenu.subIdx
                      )
                    }
                    className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold cursor-pointer ${
                      ctxSp.isOpen
                        ? 'border-[#355E43] bg-[#1F3627] text-white'
                        : 'border-[#17789E] bg-[#0F5773] text-white'
                    }`}
                  >
                    {ctxSp.isOpen ? '🔓 Închide Acum' : '🔓 Testează Deschiderea'}
                  </button>
                )}
              </div>

              <select
                value={ctxSp.mechType || 'none'}
                onChange={(e) =>
                  handleSetGlbSubMeshMechanism(
                    partContextMenu.modelId,
                    partContextMenu.subIdx,
                    e.target.value
                  )
                }
                className={`w-full cursor-pointer rounded-md border bg-[#14171C] px-2 py-1 text-xs font-medium outline-none ${
                  hasMech
                    ? 'border-[#17789E] text-white'
                    : 'border-white/[0.1] text-[#C9D1D9]'
                }`}
              >
                <option value="none">{dict.mech_none}</option>
                <option value="door_left">{dict.mech_door_left}</option>
                <option value="door_right">{dict.mech_door_right}</option>
                <option value="drawer">{dict.mech_drawer}</option>
                <option value="flap_up">{dict.mech_flap_up}</option>
                <option value="flap_down">{dict.mech_flap_down}</option>
                <option value="drawer_back">{dict.mech_drawer_back}</option>
              </select>
            </div>

            {/* 2. Dimensions X, Y, Z in mm */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#8B949E]">
                <span>📐 DIMENSIUNI PIESĂ (MM)</span>
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateGlbSubPartTransform(
                      partContextMenu.modelId,
                      partContextMenu.subIdx,
                      { customScale: [1, 1, 1] },
                      false
                    )
                  }
                  className="text-[10.5px] text-[#C9D1D9] hover:text-white hover:underline cursor-pointer"
                >
                  ↺ Reset ({Math.round(baseXMm)}×{Math.round(baseYMm)}×{Math.round(baseZMm)})
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <div>
                  <div className="text-[10px] text-[#8B949E]">Lățime X (mm)</div>
                  <input
                    type="number"
                    min="2"
                    max="5000"
                    step="1"
                    value={curXMm}
                    onChange={(e) => {
                      const val = Math.max(2, parseFloat(e.target.value) || curXMm);
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customScale: [val / baseXMm, curScale[1], curScale[2]] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-1 text-xs font-semibold text-[#F5F7FA] outline-none focus:border-[#0F5773]"
                  />
                </div>
                <div>
                  <div className="text-[10px] text-[#8B949E]">Înălțime Y (mm)</div>
                  <input
                    type="number"
                    min="2"
                    max="5000"
                    step="1"
                    value={curYMm}
                    onChange={(e) => {
                      const val = Math.max(2, parseFloat(e.target.value) || curYMm);
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customScale: [curScale[0], val / baseYMm, curScale[2]] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-1 text-xs font-semibold text-[#F5F7FA] outline-none focus:border-[#1F3627]"
                  />
                </div>
                <div>
                  <div className="text-[10px] text-[#8B949E]">Adâncime Z (mm)</div>
                  <input
                    type="number"
                    min="2"
                    max="5000"
                    step="1"
                    value={curZMm}
                    onChange={(e) => {
                      const val = Math.max(2, parseFloat(e.target.value) || curZMm);
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customScale: [curScale[0], curScale[1], val / baseZMm] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-1 text-xs font-semibold text-[#F5F7FA] outline-none focus:border-[#0F5773]"
                  />
                </div>
              </div>
            </div>

            {/* 3. Position Offset (ΔX, ΔY, ΔZ in mm) & Rotation */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#8B949E]">
                <span>✥ POZIȚIE (ΔMM) & ROTIRE (°)</span>
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateGlbSubPartTransform(
                      partContextMenu.modelId,
                      partContextMenu.subIdx,
                      { customOffset: [0, 0, 0], customRotDeg: [0, 0, 0] },
                      false
                    )
                  }
                  className="text-[10.5px] text-[#C9D1D9] hover:text-white hover:underline cursor-pointer"
                >
                  ↺ Reset Poziție
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <div>
                  <div className="text-[10px] text-[#8B949E]">ΔX St/Dr (mm)</div>
                  <input
                    type="number"
                    step="5"
                    value={dxMm}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customOffset: [val / 1000, curOff[1], curOff[2]] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-1 text-xs text-[#F5F7FA] outline-none focus:border-[#0F5773]"
                  />
                </div>
                <div>
                  <div className="text-[10px] text-[#8B949E]">ΔY Sus/Jos (mm)</div>
                  <input
                    type="number"
                    step="5"
                    value={dyMm}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customOffset: [curOff[0], val / 1000, curOff[2]] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-1 text-xs text-[#F5F7FA] outline-none focus:border-[#0F5773]"
                  />
                </div>
                <div>
                  <div className="text-[10px] text-[#8B949E]">ΔZ Sp/Față (mm)</div>
                  <input
                    type="number"
                    step="5"
                    value={dzMm}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customOffset: [curOff[0], curOff[1], val / 1000] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-1 text-xs text-[#F5F7FA] outline-none focus:border-[#0F5773]"
                  />
                </div>
              </div>

              <div className="mt-0.5 grid grid-cols-3 gap-1.5">
                <div>
                  <div className="text-[10px] text-[#8B949E]">Rot X (°)</div>
                  <input
                    type="number"
                    step="15"
                    value={Math.round(curRot[0])}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customRotDeg: [val, curRot[1], curRot[2]] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-0.5 text-[11px] text-[#C9D1D9] outline-none focus:border-[#0F5773]"
                  />
                </div>
                <div>
                  <div className="text-[10px] text-[#8B949E]">Rot Y (°)</div>
                  <input
                    type="number"
                    step="15"
                    value={Math.round(curRot[1])}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customRotDeg: [curRot[0], val, curRot[2]] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-0.5 text-[11px] text-[#C9D1D9] outline-none focus:border-[#0F5773]"
                  />
                </div>
                <div>
                  <div className="text-[10px] text-[#8B949E]">Rot Z (°)</div>
                  <input
                    type="number"
                    step="15"
                    value={Math.round(curRot[2])}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      handleUpdateGlbSubPartTransform(
                        partContextMenu.modelId,
                        partContextMenu.subIdx,
                        { customRotDeg: [curRot[0], curRot[1], val] }
                      );
                    }}
                    className="w-full rounded border border-white/[0.1] bg-[#14171C] px-1.5 py-0.5 text-[11px] text-[#C9D1D9] outline-none focus:border-[#0F5773]"
                  />
                </div>
              </div>
            </div>

            {/* 4. Material & Color Actions */}
            <div className="flex gap-1.5">
              <button
                type="button"
                className="flex-1 rounded-md border border-white/[0.1] bg-[#14171C] py-1.5 text-xs font-medium text-[#F5F7FA] hover:bg-[#1C2027] transition-colors cursor-pointer"
                onClick={() =>
                  handlePaintGlbSubMeshWithActiveMat(
                    partContextMenu.modelId,
                    partContextMenu.subIdx
                  )
                }
              >
                🖌️ Aplică Material Activ
              </button>
              <label
                className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.1] bg-[#14171C] px-2.5 py-1.5 text-xs font-medium text-[#F5F7FA] hover:bg-[#1C2027] transition-colors"
                title="Schimbă culoarea acestei piese"
              >
                🎨 Culoare
                <input
                  type="color"
                  value={ctxSp.colorHex || '#e5e7eb'}
                  className="h-0 w-0 opacity-0"
                  onChange={(e) =>
                    handleColorGlbSubMesh(
                      partContextMenu.modelId,
                      partContextMenu.subIdx,
                      e.target.value
                    )
                  }
                />
              </label>
            </div>

            {/* 5. Add New Parts / Extend Furniture */}
            <div className="flex flex-col gap-1 border-t border-white/[0.08] pt-2">
              <div className="text-[10.5px] font-semibold text-[#8B949E]">
                ➕ EXTINDE MOBILIERUL (ADAUGĂ PIESĂ NOUĂ)
              </div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  className="rounded-md border border-white/[0.08] bg-[#14171C] py-1 text-[11px] text-[#C9D1D9] hover:bg-[#1C2027] hover:text-white transition-colors cursor-pointer"
                  onClick={() =>
                    handleAddPartToGlbModel(
                      partContextMenu.modelId,
                      {
                        name: 'Ușă Nouă 600×720',
                        wMm: 596,
                        hMm: 716,
                        dMm: 18,
                        mechType: 'door_left'
                      },
                      partContextMenu.subIdx
                    )
                  }
                >
                  🚪 + Ușă 600×720
                </button>
                <button
                  type="button"
                  className="rounded-md border border-white/[0.08] bg-[#14171C] py-1 text-[11px] text-[#C9D1D9] hover:bg-[#1C2027] hover:text-white transition-colors cursor-pointer"
                  onClick={() =>
                    handleAddPartToGlbModel(
                      partContextMenu.modelId,
                      {
                        name: 'Sertar Nou 600×180',
                        wMm: 596,
                        hMm: 176,
                        dMm: 18,
                        mechType: 'drawer'
                      },
                      partContextMenu.subIdx
                    )
                  }
                >
                  🗄️ + Sertar 600×180
                </button>
                <button
                  type="button"
                  className="rounded-md border border-white/[0.08] bg-[#14171C] py-1 text-[11px] text-[#C9D1D9] hover:bg-[#1C2027] hover:text-white transition-colors cursor-pointer"
                  onClick={() =>
                    handleAddPartToGlbModel(
                      partContextMenu.modelId,
                      {
                        name: 'Poliță Orizontală',
                        wMm: 564,
                        hMm: 18,
                        dMm: 530,
                        mechType: 'none'
                      },
                      partContextMenu.subIdx
                    )
                  }
                >
                  📐 + Poliță 564×530
                </button>
                <button
                  type="button"
                  className="rounded-md border border-white/[0.08] bg-[#14171C] py-1 text-[11px] text-[#C9D1D9] hover:bg-[#1C2027] hover:text-white transition-colors cursor-pointer"
                  onClick={() =>
                    handleAddPartToGlbModel(
                      partContextMenu.modelId,
                      {
                        name: 'Panou Vertical',
                        wMm: 18,
                        hMm: 720,
                        dMm: 560,
                        mechType: 'none'
                      },
                      partContextMenu.subIdx
                    )
                  }
                >
                  🧱 + Laterală 720×560
                </button>
              </div>
            </div>

            {/* 6. Duplicate & Delete Part */}
            <div className="grid grid-cols-2 gap-1.5 border-t border-white/[0.08] pt-2">
              <button
                type="button"
                className="rounded-md border border-[#17789E] bg-[#0F5773] py-1.5 text-xs font-semibold text-white hover:bg-[#146E91] transition-colors cursor-pointer"
                onClick={() =>
                  handleDuplicateGlbSubPart(
                    partContextMenu.modelId,
                    partContextMenu.subIdx
                  )
                }
              >
                📋 Duplică Piesa
              </button>
              <button
                type="button"
                className="rounded-md border border-white/[0.12] bg-[#1C2027] py-1.5 text-xs font-semibold text-[#C9D1D9] hover:border-red-500/50 hover:bg-red-950/40 hover:text-red-200 transition-colors cursor-pointer"
                onClick={() =>
                  handleDeleteGlbSubPart(
                    partContextMenu.modelId,
                    partContextMenu.subIdx
                  )
                }
              >
                🗑️ Șterge Piesa
              </button>
            </div>
          </div>
        );
      })()}

      <Suspense fallback={null}>
        {technicalReportOpen && (
          <TechnicalReportModal
            isOpen={technicalReportOpen}
            onClose={() => setTechnicalReportOpen(false)}
            lang={lang}
            importedModels={importedModels}
            materials={materials}
            onCaptureScreenshot={handleCaptureScreenshot}
          />
        )}

        {userProfileModalOpen && (
          <UserProfileModal
            isOpen={userProfileModalOpen}
            onClose={() => setUserProfileModalOpen(false)}
            lang={lang}
            currentUser={currentUser}
            activeCloudProject={activeCloudProject}
            hasUnsavedCloudChanges={hasUnsavedCloudChanges}
            cloudAutosaveEnabled={cloudAutosaveEnabled}
            lastCloudSavedAt={lastCloudSavedAt}
            onToggleCloudAutosave={setCloudAutosaveEnabled}
            onCloudProjectSaved={(proj) => markCloudSynced(proj)}
            onGetWorkspacePayload={handleGetWorkspacePayloadForCloud}
            onCaptureThumbnailDataUrl={handleCaptureCloudThumbnail}
            onApplyCloudProject={handleApplyCloudProject}
            onShowToast={showToast}
          />
        )}

        {photorealRenderOpen && (
          <PhotorealRenderModal
            isOpen={photorealRenderOpen}
            onClose={() => setPhotorealRenderOpen(false)}
            lang={lang}
            onGetSceneContext={() => sceneRef.current}
            onShowToast={showToast}
          />
        )}

        {shareModalOpen && (
          <ShareProjectModal
            isOpen={shareModalOpen}
            onClose={() => setShareModalOpen(false)}
            lang={lang}
            projectName={activeCloudProject?.name || (lang === 'ro' ? 'Proiect Bucătărie & Mobilier CAD' : '3D Kitchen & Furniture Project')}
            onGetWorkspacePayload={handleGetWorkspacePayloadForCloud}
            onCaptureThumbnailDataUrl={handleCaptureCloudThumbnail}
            onShowToast={showToast}
          />
        )}
      </Suspense>
    </TooltipProvider>
  );
}
