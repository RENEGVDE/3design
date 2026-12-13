import { useState, useEffect, useRef, useCallback } from 'react';
import {
  CloudUserProfile,
  CloudProjectSummary,
  subscribeToAuthChanges,
  getActiveCloudProjectMeta,
  setActiveCloudProjectMeta,
  saveUserCloudProject
} from '../utils/firebaseCloud';

export type CloudSyncStatus = 'idle' | 'saving' | 'saved' | 'error';

const LS_AUTOSAVE_KEY = 'bucatarie_3d_cloud_autosave_v1';
const AUTOSAVE_DEBOUNCE_MS = 8000;

export interface UseCloudSyncOptions {
  isSharedReadOnly: boolean;
  onGetWorkspacePayload: () => any;
  onCaptureThumbnailDataUrl?: () => string | null;
  onShowToast?: (msg: string) => void;
  lang: string;
}

export function useCloudSync({
  isSharedReadOnly,
  onGetWorkspacePayload,
  onCaptureThumbnailDataUrl,
  onShowToast,
  lang
}: UseCloudSyncOptions) {
  const [currentUser, setCurrentUser] = useState<CloudUserProfile | null>(null);
  const [activeCloudProject, setActiveCloudProjectState] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [hasUnsavedCloudChanges, setHasUnsavedCloudChanges] = useState(false);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatus>('idle');
  const [lastCloudSavedAt, setLastCloudSavedAt] = useState<number | null>(null);
  const [cloudAutosaveEnabled, setCloudAutosaveEnabledState] = useState<boolean>(false);

  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSavingRef = useRef(false);
  const payloadGetterRef = useRef(onGetWorkspacePayload);
  const thumbGetterRef = useRef(onCaptureThumbnailDataUrl);
  const toastRef = useRef(onShowToast);
  const langRef = useRef(lang);

  payloadGetterRef.current = onGetWorkspacePayload;
  thumbGetterRef.current = onCaptureThumbnailDataUrl;
  toastRef.current = onShowToast;
  langRef.current = lang;

  // Hydrate auth subscription, active project meta, and autosave preference
  useEffect(() => {
    setActiveCloudProjectState(getActiveCloudProjectMeta());
    if (typeof window !== 'undefined') {
      try {
        const stored = window.localStorage.getItem(LS_AUTOSAVE_KEY);
        if (stored === 'true') setCloudAutosaveEnabledState(true);
      } catch {
        // Ignore storage read errors
      }
    }
    const unsub = subscribeToAuthChanges((u) => {
      setCurrentUser(u);
      if (!u) {
        setHasUnsavedCloudChanges(false);
        setCloudSyncStatus('idle');
      }
    });
    return () => unsub();
  }, []);

  const setActiveCloudProject = useCallback((meta: { id: string; name: string } | null) => {
    setActiveCloudProjectState(meta);
    setActiveCloudProjectMeta(meta);
  }, []);

  const setCloudAutosaveEnabled = useCallback((enabled: boolean) => {
    setCloudAutosaveEnabledState(enabled);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LS_AUTOSAVE_KEY, enabled ? 'true' : 'false');
      } catch {
        // Ignore
      }
    }
  }, []);

  const markCloudSynced = useCallback(
    (projectMeta?: { id: string; name: string } | null) => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      if (projectMeta !== undefined) {
        setActiveCloudProject(projectMeta);
      }
      setHasUnsavedCloudChanges(false);
      setCloudSyncStatus('saved');
      setLastCloudSavedAt(Date.now());
    },
    [setActiveCloudProject]
  );

  const performCloudSave = useCallback(
    async (silent = false): Promise<CloudProjectSummary | null> => {
      if (!currentUser || !activeCloudProject || isSharedReadOnly || isSavingRef.current) {
        return null;
      }
      isSavingRef.current = true;
      setCloudSyncStatus('saving');
      try {
        const payload = payloadGetterRef.current();
        const thumb = thumbGetterRef.current ? thumbGetterRef.current() : null;
        const summary = await saveUserCloudProject(
          currentUser.uid,
          activeCloudProject.name,
          payload,
          {
            existingProjectId: activeCloudProject.id,
            thumbnailDataUrl: thumb
          }
        );
        setHasUnsavedCloudChanges(false);
        setCloudSyncStatus('saved');
        setLastCloudSavedAt(Date.now());
        if (!silent) {
          const isRo = langRef.current === 'ro';
          const isRu = langRef.current === 'ru';
          toastRef.current?.(
            isRo
              ? `☁️ Proiectul „${summary.name}” a fost sincronizat în Cloud!`
              : isRu
              ? `☁️ Проект «${summary.name}» сохранен в облаке!`
              : `☁️ Project "${summary.name}" synced to Cloud!`
          );
        }
        return summary;
      } catch (err: any) {
        console.warn('Cloud sync failed:', err);
        setCloudSyncStatus('error');
        if (!silent) {
          toastRef.current?.(
            `⚠️ ${err?.message || 'Eroare la sincronizarea cu Cloud.'}`
          );
        }
        return null;
      } finally {
        isSavingRef.current = false;
      }
    },
    [currentUser, activeCloudProject, isSharedReadOnly]
  );

  const markCloudDirty = useCallback(() => {
    if (!currentUser || !activeCloudProject || isSharedReadOnly) return;
    setHasUnsavedCloudChanges(true);
    setCloudSyncStatus((prev) => (prev === 'saving' ? prev : 'idle'));
  }, [currentUser, activeCloudProject, isSharedReadOnly]);

  // Debounced background cloud autosave when enabled and dirty
  useEffect(() => {
    if (
      !cloudAutosaveEnabled ||
      !hasUnsavedCloudChanges ||
      !currentUser ||
      !activeCloudProject ||
      isSharedReadOnly
    ) {
      return;
    }

    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
    }

    autosaveTimerRef.current = setTimeout(() => {
      autosaveTimerRef.current = null;
      void performCloudSave(true);
    }, AUTOSAVE_DEBOUNCE_MS);

    return () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [
    cloudAutosaveEnabled,
    hasUnsavedCloudChanges,
    currentUser,
    activeCloudProject,
    isSharedReadOnly,
    performCloudSave
  ]);

  const triggerQuickCloudSave = useCallback(async () => {
    return performCloudSave(false);
  }, [performCloudSave]);

  return {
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
  };
}
