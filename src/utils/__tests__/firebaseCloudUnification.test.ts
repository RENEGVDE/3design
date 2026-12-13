import { describe, it, expect, vi } from 'vitest';

// Mock Firebase SDK modules so unit tests run purely in Node without loading native gRPC transport
vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({})),
  getApps: vi.fn(() => [{}]),
  getApp: vi.fn(() => ({}))
}));
vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  collection: vi.fn(),
  doc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  updateDoc: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  serverTimestamp: vi.fn()
}));
vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({ currentUser: null })),
  GoogleAuthProvider: vi.fn(() => ({ setCustomParameters: vi.fn() })),
  signInWithPopup: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  updateProfile: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChanged: vi.fn(() => () => {})
}));
vi.mock('firebase/storage', () => ({
  getStorage: vi.fn(() => ({})),
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
  deleteObject: vi.fn()
}));

import {
  normalizeEmail,
  getDeterministicUidForEmail,
  sanitizePhotoUrl
} from '../firebaseCloud';
import {
  isStorageAssetPointer,
  base64ToUint8Array,
  uint8ArrayToBase64,
  parseDataUrl
} from '../firebaseStorageAssets';

describe('firebaseCloud account unification & security helpers', () => {
  it('normalizes email casing and surrounding whitespace consistently', () => {
    expect(normalizeEmail('  User.Name@Gmail.COM  ')).toBe('user.name@gmail.com');
  });

  it('produces identical deterministic UID for manual and Google logins with the same email', async () => {
    const uidManual = await getDeterministicUidForEmail('Designer@Example.com');
    const uidGoogle = await getDeterministicUidForEmail('  designer@example.com ');
    const uidOther = await getDeterministicUidForEmail('other@example.com');

    expect(uidManual).toBe(uidGoogle);
    expect(uidManual.startsWith('usr_')).toBe(true);
    expect(uidManual.length).toBeGreaterThanOrEqual(16);
    expect(uidManual).not.toBe(uidOther);
  });

  it('sanitizes profile photo URLs to allow only https URLs', () => {
    expect(sanitizePhotoUrl('https://lh3.googleusercontent.com/a/avatar.png')).toBe(
      'https://lh3.googleusercontent.com/a/avatar.png'
    );
    expect(sanitizePhotoUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizePhotoUrl('http://insecure.example.com/pic.png')).toBeNull();
    expect(sanitizePhotoUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizePhotoUrl(null)).toBeNull();
  });
});

describe('firebaseStorageAssets helpers', () => {
  it('round-trips binary Uint8Array <-> base64 accurately', () => {
    const original = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 42, 99]);
    const b64 = uint8ArrayToBase64(original);
    const decoded = base64ToUint8Array(b64);
    expect(Array.from(decoded)).toEqual(Array.from(original));
  });

  it('parses base64 data URLs and rejects invalid URLs', () => {
    const parsed = parseDataUrl('data:image/png;base64,iVBORw0KGgo=');
    expect(parsed).toEqual({
      mimeType: 'image/png',
      base64: 'iVBORw0KGgo='
    });
    expect(parseDataUrl('https://example.com/a.png')).toBeNull();
    expect(parseDataUrl('data:text/plain,hello')).toBeNull();
  });

  it('identifies storage asset pointer objects safely', () => {
    expect(
      isStorageAssetPointer({
        __storageRef: 'users/u1/projects/p1/assets/a.glb',
        __storageUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/a.glb',
        __mimeType: 'model/gltf-binary',
        __byteLength: 1024
      })
    ).toBe(true);
    expect(isStorageAssetPointer({ __storageRef: 123 })).toBe(false);
    expect(isStorageAssetPointer('not-an-object')).toBe(false);
    expect(isStorageAssetPointer(null)).toBe(false);
  });
});
