/** Drafts and settings, kept in the browser of this device. */
const database = new Promise<IDBDatabase>((resolve, reject) => {
  const opening = indexedDB.open("everypdf", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("kept");
  opening.onsuccess = () => resolve(opening.result);
  opening.onerror = () => reject(opening.error);
});
database.catch(() => {}); // told to whoever asks for it below

async function ask<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const request = work((await database).transaction("kept", mode).objectStore("kept"));
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const load = <T>(key: string): Promise<T | undefined> => ask("readonly", (store) => store.get(key));
export const forget = (key: string): Promise<unknown> => ask("readwrite", (store) => store.delete(key));
export const keep = (key: string, value: unknown): Promise<unknown> => ask("readwrite", (store) => store.put(value, key));
