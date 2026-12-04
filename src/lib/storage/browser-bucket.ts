/**
 * File storage as seen from the browser.
 *
 * This stack has no object store wired up yet, so every bucket refuses
 * uploads and deletes with `storage_unavailable`. Callers already turn
 * that error into a toast, so users get a clear message instead of a
 * silent failure. Wiring an object store means changing only this file.
 */

export interface StorageError {
  message: string;
  code: string;
}

export interface UploadOptions {
  cacheControl?: string;
  upsert?: boolean;
  contentType?: string;
}

export interface BrowserBucket {
  upload(
    path: string,
    file: Blob,
    options?: UploadOptions,
  ): Promise<{ error: StorageError | null }>;
  remove(paths: string[]): Promise<{ error: StorageError | null }>;
  publicUrl(path: string): string;
}

export const STORAGE_UNAVAILABLE: StorageError = {
  message:
    'File uploads are temporarily unavailable (storage is moving to the new backend).',
  code: 'storage_unavailable',
};

export function browserBucket(name: string): BrowserBucket {
  void name;
  return {
    upload: async () => ({ error: STORAGE_UNAVAILABLE }),
    remove: async () => ({ error: STORAGE_UNAVAILABLE }),
    publicUrl: () => '',
  };
}
