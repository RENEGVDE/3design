import type { FirebaseApp } from 'firebase/app';
import {
  getStorage,
  ref,
  uploadBytes,
  getDownloadURL,
  deleteObject,
  type FirebaseStorage
} from 'firebase/storage';

export interface StorageAssetPointer {
  __storageRef: string;
  __storageUrl: string;
  __mimeType: string;
  __byteLength: number;
}

export interface OffloadResult {
  payload: any;
  storageAssetPaths: string[];
  thumbnailStorageUrl: string | null;
  offloadedCount: number;
  offloadedBytes: number;
  usedStorage: boolean;
}

const GLB_OFFLOAD_MIN_CHARS = 80_000;
const TEXTURE_OFFLOAD_MIN_CHARS = 40_000;
const THUMB_OFFLOAD_MIN_CHARS = 25_000;

let cachedStorage: FirebaseStorage | null = null;

function getFirebaseStorageInstance(app: FirebaseApp): FirebaseStorage {
  if (!cachedStorage) {
    cachedStorage = getStorage(app);
  }
  return cachedStorage;
}

export function isStorageAssetPointer(value: unknown): value is StorageAssetPointer {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as StorageAssetPointer).__storageRef === 'string' &&
    typeof (value as StorageAssetPointer).__storageUrl === 'string'
  );
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function sanitizeAssetKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'asset';
}

function clonePayloadShallow(payload: any): any {
  return {
    ...payload,
    importedModels: Array.isArray(payload?.importedModels)
      ? payload.importedModels.map((m: any) => ({ ...m }))
      : payload?.importedModels,
    materials: Array.isArray(payload?.materials)
      ? payload.materials.map((m: any) => ({ ...m }))
      : payload?.materials
  };
}

/**
 * Offloads heavy binary blobs (.glb base64 models, uploaded texture data URLs, and thumbnails)
 * to Firebase Storage and replaces them with lightweight pointers in the Firestore payload.
 * Automatically falls back to keeping inline data if Firebase Storage is unavailable or unauthorized.
 */
export async function offloadWorkspaceAssetsToStorage(
  app: FirebaseApp,
  basePath: string,
  workspacePayload: any,
  options?: {
    thumbnailDataUrl?: string | null;
    onProgress?: (percent: number, label: string) => void;
  }
): Promise<OffloadResult> {
  const cloned = clonePayloadShallow(workspacePayload);
  const storageAssetPaths: string[] = [];
  let thumbnailStorageUrl: string | null = null;
  let offloadedCount = 0;
  let offloadedBytes = 0;

  const storageOptIn =
    (import.meta as any).env?.VITE_ENABLE_FIREBASE_STORAGE === 'true';

  if (typeof window === 'undefined' || !storageOptIn) {
    return {
      payload: cloned,
      storageAssetPaths,
      thumbnailStorageUrl,
      offloadedCount,
      offloadedBytes,
      usedStorage: false
    };
  }

  type UploadJob = {
    path: string;
    bytes: Uint8Array;
    mimeType: string;
    applyPointer: (ptr: StorageAssetPointer) => void;
  };

  const jobs: UploadJob[] = [];

  // 1. Collect heavy .glb models
  if (Array.isArray(cloned.importedModels)) {
    cloned.importedModels.forEach((model: any, idx: number) => {
      if (typeof model?.b64Data === 'string' && model.b64Data.length >= GLB_OFFLOAD_MIN_CHARS) {
        try {
          const bytes = base64ToUint8Array(model.b64Data);
          const safeId = sanitizeAssetKey(model.id || `model_${idx}`);
          const path = `${basePath}/assets/glb_${safeId}_${idx}.glb`;
          jobs.push({
            path,
            bytes,
            mimeType: 'model/gltf-binary',
            applyPointer: (ptr) => {
              model.b64Data = ptr;
            }
          });
        } catch {
          // Leave inline if base64 decoding fails
        }
      }
    });
  }

  // 2. Collect heavy custom material texture images
  if (Array.isArray(cloned.materials)) {
    cloned.materials.forEach((mat: any, idx: number) => {
      if (typeof mat?.dataUrl === 'string' && mat.dataUrl.length >= TEXTURE_OFFLOAD_MIN_CHARS) {
        const parsed = parseDataUrl(mat.dataUrl);
        if (parsed) {
          try {
            const bytes = base64ToUint8Array(parsed.base64);
            const ext = parsed.mimeType.includes('png')
              ? 'png'
              : parsed.mimeType.includes('webp')
                ? 'webp'
                : 'jpg';
            const safeId = sanitizeAssetKey(mat.id || `mat_${idx}`);
            const path = `${basePath}/assets/tex_${safeId}_${idx}.${ext}`;
            jobs.push({
              path,
              bytes,
              mimeType: parsed.mimeType,
              applyPointer: (ptr) => {
                mat.dataUrl = ptr;
              }
            });
          } catch {
            // Leave inline
          }
        }
      }
    });
  }

  // 3. Optionally offload thumbnail if large
  if (
    typeof options?.thumbnailDataUrl === 'string' &&
    options.thumbnailDataUrl.length >= THUMB_OFFLOAD_MIN_CHARS
  ) {
    const parsed = parseDataUrl(options.thumbnailDataUrl);
    if (parsed) {
      try {
        const bytes = base64ToUint8Array(parsed.base64);
        const path = `${basePath}/assets/thumbnail.jpg`;
        jobs.push({
          path,
          bytes,
          mimeType: parsed.mimeType,
          applyPointer: (ptr) => {
            thumbnailStorageUrl = ptr.__storageUrl;
          }
        });
      } catch {
        // Leave inline
      }
    }
  }

  if (jobs.length === 0) {
    return {
      payload: cloned,
      storageAssetPaths,
      thumbnailStorageUrl,
      offloadedCount,
      offloadedBytes,
      usedStorage: false
    };
  }

  try {
    const storage = getFirebaseStorageInstance(app);
    options?.onProgress?.(14, `Se încarcă ${jobs.length} fișiere 3D/texturi în Firebase Storage...`);

    const BATCH = 3;
    for (let i = 0; i < jobs.length; i += BATCH) {
      const slice = jobs.slice(i, i + BATCH);
      await Promise.all(
        slice.map(async (job) => {
          const storageRef = ref(storage, job.path);
          await uploadBytes(storageRef, job.bytes, {
            contentType: job.mimeType,
            cacheControl: 'public, max-age=31536000'
          });
          const downloadUrl = await getDownloadURL(storageRef);
          const pointer: StorageAssetPointer = {
            __storageRef: job.path,
            __storageUrl: downloadUrl,
            __mimeType: job.mimeType,
            __byteLength: job.bytes.byteLength
          };
          job.applyPointer(pointer);
          storageAssetPaths.push(job.path);
          offloadedCount += 1;
          offloadedBytes += job.bytes.byteLength;
        })
      );
      const pct = Math.min(45, Math.round(14 + ((i + slice.length) / jobs.length) * 31));
      options?.onProgress?.(pct, `Upload Storage (${offloadedCount}/${jobs.length})...`);
    }

    return {
      payload: cloned,
      storageAssetPaths,
      thumbnailStorageUrl,
      offloadedCount,
      offloadedBytes,
      usedStorage: offloadedCount > 0
    };
  } catch (err) {
    // Graceful fallback: keep original inline payload if Storage is not enabled or denied
    console.warn('Firebase Storage offload unavailable, falling back to Firestore chunks:', err);
    return {
      payload: workspacePayload,
      storageAssetPaths: [],
      thumbnailStorageUrl: null,
      offloadedCount: 0,
      offloadedBytes: 0,
      usedStorage: false
    };
  }
}

/**
 * Hydrates any Firebase Storage asset pointers back into inline base64 / dataUrl strings
 * so the 3D scene loader can consume them transparently.
 */
export async function hydrateWorkspaceAssetsFromStorage(
  app: FirebaseApp,
  workspacePayload: any,
  onProgress?: (percent: number, label: string) => void
): Promise<any> {
  if (!workspacePayload || typeof workspacePayload !== 'object') return workspacePayload;

  type HydrateJob = {
    pointer: StorageAssetPointer;
    asDataUrl: boolean;
    applyValue: (value: string) => void;
  };

  const cloned = clonePayloadShallow(workspacePayload);
  const jobs: HydrateJob[] = [];

  if (Array.isArray(cloned.importedModels)) {
    cloned.importedModels.forEach((model: any) => {
      if (isStorageAssetPointer(model?.b64Data)) {
        const ptr = model.b64Data;
        jobs.push({
          pointer: ptr,
          asDataUrl: false,
          applyValue: (b64) => {
            model.b64Data = b64;
          }
        });
      }
    });
  }

  if (Array.isArray(cloned.materials)) {
    cloned.materials.forEach((mat: any) => {
      if (isStorageAssetPointer(mat?.dataUrl)) {
        const ptr = mat.dataUrl;
        jobs.push({
          pointer: ptr,
          asDataUrl: true,
          applyValue: (dataUrl) => {
            mat.dataUrl = dataUrl;
          }
        });
      }
    });
  }

  if (jobs.length === 0) return cloned;

  onProgress?.(65, `Se descarcă ${jobs.length} modele 3D / texturi din Storage...`);
  const storage = getFirebaseStorageInstance(app);

  let done = 0;
  const BATCH = 4;
  for (let i = 0; i < jobs.length; i += BATCH) {
    const slice = jobs.slice(i, i + BATCH);
    await Promise.all(
      slice.map(async (job) => {
        try {
          let url = job.pointer.__storageUrl;
          if (!url || !url.startsWith('https://')) {
            url = await getDownloadURL(ref(storage, job.pointer.__storageRef));
          }
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const buf = await resp.arrayBuffer();
          const b64 = uint8ArrayToBase64(new Uint8Array(buf));
          if (job.asDataUrl) {
            const mime = job.pointer.__mimeType || 'image/jpeg';
            job.applyValue(`data:${mime};base64,${b64}`);
          } else {
            job.applyValue(b64);
          }
        } catch (err) {
          console.warn(`Failed to hydrate Storage asset ${job.pointer.__storageRef}:`, err);
        } finally {
          done += 1;
        }
      })
    );
    const pct = Math.min(84, Math.round(65 + (done / jobs.length) * 19));
    onProgress?.(pct, `Descărcare Storage (${done}/${jobs.length})...`);
  }

  return cloned;
}

/**
 * Deletes Firebase Storage blobs associated with a deleted project (best-effort).
 */
export async function deleteProjectStorageAssets(
  app: FirebaseApp,
  assetPaths?: string[] | null
): Promise<void> {
  if (!Array.isArray(assetPaths) || assetPaths.length === 0 || typeof window === 'undefined') {
    return;
  }
  try {
    const storage = getFirebaseStorageInstance(app);
    await Promise.allSettled(assetPaths.map((p) => deleteObject(ref(storage, p))));
  } catch {
    // Best-effort cleanup
  }
}
