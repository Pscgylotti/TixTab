import { useSyncExternalStore } from 'react';

let keepAwake = true;
try {
  keepAwake = localStorage.getItem('tixtab.fullscreenKeepAwake') !== 'false';
} catch {
  /* Session preference still works without storage. */
}
const listeners = new Set<() => void>();
export function useFullscreenKeepAwake() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => keepAwake,
  );
}
export function setFullscreenKeepAwake(enabled: boolean) {
  if (enabled === keepAwake) return;
  keepAwake = enabled;
  try {
    localStorage.setItem('tixtab.fullscreenKeepAwake', String(enabled));
  } catch {
    /* Session only. */
  }
  listeners.forEach((fn) => fn());
}

/** The desktop host owns its blocker; the web app uses a visible fullscreen wake lock. */
export function installFullscreenKeepAwake(enabled: boolean) {
  const desktop = window.surfaceDesktop;
  if (desktop?.setFullscreenKeepAwake) {
    void desktop.setFullscreenKeepAwake(enabled).catch(() => {});
    return () => {
      void desktop.setFullscreenKeepAwake!(false).catch(() => {});
    };
  }
  if (!enabled || !navigator.wakeLock) return;
  let disposed = false;
  let pending = false;
  let lock: WakeLockSentinel | null = null;
  const needed = () =>
    !disposed && !!document.fullscreenElement && document.visibilityState === 'visible';
  const release = () => {
    if (lock) void lock.release().catch(() => {});
    lock = null;
  };
  const sync = async () => {
    if (!needed()) {
      release();
      return;
    }
    if (pending || lock) return;
    pending = true;
    try {
      const acquired = await navigator.wakeLock.request('screen');
      if (!needed()) await acquired.release();
      else {
        lock = acquired;
        acquired.addEventListener('release', () => {
          if (lock === acquired) lock = null;
        });
      }
    } catch {
      // Unsupported devices or system power policies can deny a browser wake lock.
    } finally {
      pending = false;
    }
  };
  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('visibilitychange', sync);
  void sync();
  return () => {
    disposed = true;
    document.removeEventListener('fullscreenchange', sync);
    document.removeEventListener('visibilitychange', sync);
    release();
  };
}
