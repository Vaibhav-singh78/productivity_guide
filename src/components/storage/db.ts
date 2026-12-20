import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
  type StoreNames,
} from 'idb';
import type {
  alarm,
  alarm_log,
  bookmark,
  form_detail,
  goal,
  Marking,
  schedules,
  user,
} from '../../classes';

export const DB_NAME = 'productivity-guide';
export const DB_VERSION = 1;

export type EntityName =
  | 'users'
  | 'goals'
  | 'markings'
  | 'bookmarks'
  | 'alarms'
  | 'alarm_log'
  | 'schedules'
  | 'form_details'
  | 'meta';

export type DataEntityName = Exclude<EntityName, 'meta'>;

/** Fixed single record in `meta` — schema version + app settings (e.g. embedder version). */
export interface MetaRecord {
  id: string; // always 'app'
  schema_version: number;
  settings: Record<string, unknown>;
}

/** IndexedDB schema — store/key/index layout per storage_decisions.md §3. */
export interface PGDB extends DBSchema {
  users: { key: string; value: user; indexes: { email: string } };
  goals: { key: string; value: goal };
  markings: {
    key: string;
    value: Marking;
    indexes: { url: string; created_at: string };
  };
  bookmarks: {
    key: string;
    value: bookmark;
    indexes: { marking_id: string; parent_goal_id: string };
  };
  alarms: {
    key: string;
    value: alarm;
    indexes: {
      timestamp: string; // multiEntry — one index entry per TimeOfDay element
      goal_id: string;
      marking_id: string;
      schedule_id: string; // absent for standalone alarms (null keys are skipped)
    };
  };
  alarm_log: {
    key: string;
    value: alarm_log;
    indexes: { alarm_id: string; fired_at: string };
  };
  schedules: { key: string; value: schedules; indexes: { goal_id: string } };
  form_details: {
    key: string;
    value: form_detail;
    indexes: { marking_id: string; marking_id_DOM_path: [string, string] };
  };
  meta: { key: string; value: MetaRecord };
}

type UpgradeTx = IDBPTransaction<
  PGDB,
  ArrayLike<StoreNames<PGDB>>,
  'versionchange'
>;

/** Ordered migrations — `version` is the DB version after `up` runs. */
type Migration = {
  version: number;
  up: (tx: UpgradeTx) => void;
};

const migrations: Migration[] = [
  {
    version: 1,
    up: (tx) => {
      const users = tx.db.createObjectStore('users', { keyPath: 'id' });
      users.createIndex('email', 'email', { unique: true });

      tx.db.createObjectStore('goals', { keyPath: 'id' });

      const markings = tx.db.createObjectStore('markings', { keyPath: 'id' });
      markings.createIndex('url', 'url', { unique: true });
      markings.createIndex('created_at', 'created_at');

      const bookmarks = tx.db.createObjectStore('bookmarks', { keyPath: 'id' });
      bookmarks.createIndex('marking_id', 'marking_id');
      bookmarks.createIndex('parent_goal_id', 'parent_goal_id');

      const alarms = tx.db.createObjectStore('alarms', { keyPath: 'id' });
      alarms.createIndex('timestamp', 'timestamp', { multiEntry: true });
      alarms.createIndex('goal_id', 'goal_id');
      alarms.createIndex('marking_id', 'marking_id');
      alarms.createIndex('schedule_id', 'schedule_id');

      const alarmLog = tx.db.createObjectStore('alarm_log', { keyPath: 'id' });
      alarmLog.createIndex('alarm_id', 'alarm_id');
      alarmLog.createIndex('fired_at', 'fired_at');

      const schedules = tx.db.createObjectStore('schedules', { keyPath: 'id' });
      schedules.createIndex('goal_id', 'goal_id');

      const forms = tx.db.createObjectStore('form_details', { keyPath: 'id' });
      forms.createIndex('marking_id', 'marking_id');
      forms.createIndex('marking_id_DOM_path', ['marking_id', 'DOM_path'], {
        unique: true,
      });

      tx.db.createObjectStore('meta', { keyPath: 'id' });
      tx.objectStore('meta').put({
        id: 'app',
        schema_version: DB_VERSION,
        settings: {},
      });
    },
  },
];

function upgrade(
  db: IDBPDatabase<PGDB>,
  oldVersion: number,
  _newVersion: number | null,
  tx: UpgradeTx,
): void {
  const pending = migrations
    .filter((m) => m.version > oldVersion)
    .sort((a, b) => a.version - b.version);
  for (const m of pending) {
    m.up(tx);
  }
  void db;
}

let dbPromise: Promise<IDBPDatabase<PGDB>> | null = null;

export function getDB(): Promise<IDBPDatabase<PGDB>> {
  if (!dbPromise) {
    dbPromise = openDB<PGDB>(DB_NAME, DB_VERSION, { upgrade }).catch(
      (err: unknown) => {
        dbPromise = null; // allow retry after failed open
        throw err;
      },
    );
  }
  return dbPromise;
}

export async function closeDB(): Promise<void> {
  if (!dbPromise) return;
  const db = await dbPromise;
  db.close();
  dbPromise = null;
}

/** Close + delete the database. Tests only. */
export async function resetDB(): Promise<void> {
  await closeDB();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

export async function getMeta(): Promise<MetaRecord> {
  const db = await getDB();
  return (
    (await db.get('meta', 'app')) ?? {
      id: 'app',
      schema_version: DB_VERSION,
      settings: {},
    }
  );
}

export async function updateMeta(
  patch: Partial<Omit<MetaRecord, 'id'>>,
): Promise<MetaRecord> {
  const current = await getMeta();
  const next: MetaRecord = { ...current, ...patch, id: 'app' };
  const db = await getDB();
  await db.put('meta', next);
  return next;
}
