import type { EntityName } from './db';

type Listener = () => void;

const listeners = new Map<EntityName, Set<Listener>>();

/** Subscribe to post-commit changes on one store. Returns an unsubscribe fn. */
export function onStorageChange(
  entity: EntityName,
  listener: Listener,
): () => void {
  let set = listeners.get(entity);
  if (!set) {
    set = new Set();
    listeners.set(entity, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

/** Notify subscribers — called by repos after a successful write. */
export function emitStorageChange(entity: EntityName): void {
  const set = listeners.get(entity);
  if (!set) return;
  for (const listener of [...set]) {
    try {
      listener();
    } catch (err) {
      console.error(`[storage] change listener for "${entity}" threw`, err);
    }
  }
}

export const onUsersChanged = (l: Listener) => onStorageChange('users', l);
export const onGoalsChanged = (l: Listener) => onStorageChange('goals', l);
export const onMarkingsChanged = (l: Listener) =>
  onStorageChange('markings', l);
export const onBookmarksChanged = (l: Listener) =>
  onStorageChange('bookmarks', l);
export const onAlarmsChanged = (l: Listener) => onStorageChange('alarms', l);
export const onAlarmLogChanged = (l: Listener) =>
  onStorageChange('alarm_log', l);
export const onSchedulesChanged = (l: Listener) =>
  onStorageChange('schedules', l);
export const onFormDetailsChanged = (l: Listener) =>
  onStorageChange('form_details', l);
