import { DEFAULT_PREFERENCES, type SessionStatusPreferences } from "../shared/settings";

type Listener = (prefs: SessionStatusPreferences) => void;

let currentPrefs: SessionStatusPreferences = { ...DEFAULT_PREFERENCES };
const listeners = new Set<Listener>();

export function getCachedPreferences(): SessionStatusPreferences {
  return currentPrefs;
}

export function publishPreferences(next: SessionStatusPreferences) {
  currentPrefs = next;
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribePreferences(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
