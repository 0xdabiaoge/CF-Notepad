import { openDB } from 'idb';

export interface LocalDraft {
  noteId: string;
  title: string;
  content: Record<string, unknown>;
  contentText: string;
  version: number;
  updatedAt: string;
  pending: boolean;
}

const database = openDB('cf-notepad-private', 1, {
  upgrade(db) {
    db.createObjectStore('drafts', { keyPath: 'noteId' });
  }
});

export async function saveDraft(draft: LocalDraft) {
  await (await database).put('drafts', draft);
}

export async function getDraft(noteId: string): Promise<LocalDraft | undefined> {
  return (await database).get('drafts', noteId);
}

export async function removeDraft(noteId: string) {
  await (await database).delete('drafts', noteId);
}

export async function pendingDrafts(): Promise<LocalDraft[]> {
  return ((await database).getAll('drafts') as Promise<LocalDraft[]>).then((items) => items.filter((item) => item.pending));
}

export async function clearPrivateStorage() {
  await (await database).clear('drafts');
  const keys = await caches.keys();
  await Promise.all(keys.filter((key) => key.includes('cf-notepad') || key.includes('workbox')).map((key) => caches.delete(key)));
}

