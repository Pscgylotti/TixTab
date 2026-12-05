import { del, get, update } from 'idb-keyval';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ChatImageAttachment } from './chatAttachments';

type Mode = 'chat' | 'agent';
const keyFor = (id: string, part: Mode | 'images' | 'autoMerge') =>
  `tixtab.assistant.${part}:${id}`;
const changes = new EventTarget();
const fallback = new Map<string, string>();

function read(key: string) {
  if (fallback.has(key)) return fallback.get(key)!;
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
function write(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    fallback.delete(key);
  } catch {
    fallback.set(key, value);
  }
  changes.dispatchEvent(new Event(key));
}
function usePreference(key: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      changes.addEventListener(key, notify);
      const onStorage = (e: StorageEvent) => {
        if (!e.key || e.key === key) notify();
      };
      window.addEventListener('storage', onStorage);
      return () => {
        changes.removeEventListener(key, notify);
        window.removeEventListener('storage', onStorage);
      };
    },
    [key],
  );
  const value = useSyncExternalStore(subscribe, () => read(key));
  const change = useCallback(
    (next: string | ((old: string) => string)) => {
      const old = read(key);
      const value = typeof next === 'function' ? next(old) : next;
      if (value !== old) write(key, value);
    },
    [key],
  );
  return [value, change] as const;
}
export function useAssistantMode() {
  return usePreference('tixtab.assistant.mode');
}
export function useAssistantText(id: string, mode: Mode) {
  return usePreference(keyFor(id, mode));
}
export function useAgentAutoMerge(id: string) {
  return usePreference(keyFor(id, 'autoMerge'));
}

export function useAgentImages(id: string, onError: (message: string) => void) {
  const key = keyFor(id, 'images');
  const [images, setImages] = useState<ChatImageAttachment[]>();
  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const current = ++generation;
      try {
        const stored = await get<ChatImageAttachment[]>(key);
        if (current === generation) setImages(stored ?? []);
      } catch (error) {
        if (current === generation) {
          setImages([]);
          onError(String(error));
        }
      }
    }
    function changed(e: Event) {
      generation++;
      setImages((e as CustomEvent<ChatImageAttachment[]>).detail ?? []);
    }
    void refresh();
    changes.addEventListener(key, changed);
    return () => {
      generation++;
      changes.removeEventListener(key, changed);
    };
  }, [key, onError]);
  const change = useCallback(
    async (fn: (old: ChatImageAttachment[]) => ChatImageAttachment[]) => {
      let next: ChatImageAttachment[] = [];
      await update<ChatImageAttachment[]>(key, (old) => (next = fn(old ?? [])));
      changes.dispatchEvent(new CustomEvent(key, { detail: next }));
    },
    [key],
  );
  return [images, change] as const;
}
export async function hasAssistantDraft(id: string) {
  return !!(
    read(keyFor(id, 'chat')) ||
    read(keyFor(id, 'agent')) ||
    (await get<ChatImageAttachment[]>(keyFor(id, 'images')))?.length
  );
}
export async function deleteAssistantDrafts(id: string) {
  write(keyFor(id, 'autoMerge'), '');
  write(keyFor(id, 'chat'), '');
  write(keyFor(id, 'agent'), '');
  await del(keyFor(id, 'images'));
  changes.dispatchEvent(new Event(keyFor(id, 'images')));
}
