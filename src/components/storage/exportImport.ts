import { getDB, getMeta, type DataEntityName, type PGDB } from './db';
import { emitStorageChange } from './events';
import { decodeVector, encodeVector } from './vectors';
import type { IDBPObjectStore } from 'idb';

const DATA_STORES = [
  'users',
  'goals',
  'markings',
  'bookmarks',
  'alarms',
  'alarm_log',
  'schedules',
  'form_details',
] as const;

type DataStore = (typeof DATA_STORES)[number];

export const EXPORT_FORMAT = 'productivity-guide-export';
export const EXPORT_FORMAT_VERSION = 1;

/** JSON-safe bundle (ISO strings, vectors base64-packed — storage_decisions.md decision 14). */
export type ExportBundle = {
  format: typeof EXPORT_FORMAT;
  format_version: typeof EXPORT_FORMAT_VERSION;
  exported_at: string;
  schema_version: number;
  stores: Record<DataStore, unknown[]>;
};

const VECTOR_STORES: ReadonlySet<string> = new Set(['markings', 'goals']);

function packRecord(
  store: DataStore,
  record: Record<string, unknown>,
): Record<string, unknown> {
  if (VECTOR_STORES.has(store) && record.embedding instanceof Float32Array) {
    return { ...record, embedding: encodeVector(record.embedding) };
  }
  return record;
}

function unpackRecord(
  store: DataStore,
  record: Record<string, unknown>,
): Record<string, unknown> {
  if (VECTOR_STORES.has(store) && typeof record.embedding === 'string') {
    return { ...record, embedding: decodeVector(record.embedding) };
  }
  return record;
}

/** Dump every data store into a JSON-safe bundle. */
export async function exportData(): Promise<ExportBundle> {
  const db = await getDB();
  const meta = await getMeta();
  const stores = {} as Record<DataStore, unknown[]>;
  for (const store of DATA_STORES) {
    const rows = await db.getAll(store);
    stores[store] = rows.map((row) =>
      packRecord(store, row as unknown as Record<string, unknown>),
    );
  }
  return {
    format: EXPORT_FORMAT,
    format_version: EXPORT_FORMAT_VERSION,
    exported_at: new Date().toISOString(),
    schema_version: meta.schema_version,
    stores,
  };
}

/**
 * Replace all data stores with the bundle's contents in ONE transaction —
 * on any failure the transaction aborts and existing data stays intact.
 * Emits change events per store so search indexes mark themselves dirty.
 */
export async function importData(bundle: ExportBundle): Promise<void> {
  if (
    !bundle ||
    bundle.format !== EXPORT_FORMAT ||
    bundle.format_version !== EXPORT_FORMAT_VERSION
  ) {
    throw new Error('unsupported export bundle');
  }
  if (!bundle.stores || typeof bundle.stores !== 'object') {
    throw new Error('export bundle missing stores');
  }

  const db = await getDB();
  const tx = db.transaction([...DATA_STORES, 'meta'], 'readwrite');
  try {
    for (const store of DATA_STORES) {
      const objectStore = tx.objectStore(store) as IDBPObjectStore<
        PGDB,
        ArrayLike<DataStore>,
        DataStore,
        'readwrite'
      >;
      await objectStore.clear();
      const rows = bundle.stores[store];
      if (!Array.isArray(rows)) {
        throw new Error(`export bundle store "${store}" is not an array`);
      }
      for (const raw of rows) {
        await objectStore.put(
          unpackRecord(store, raw as Record<string, unknown>) as never,
        );
      }
    }

    const meta = await tx.objectStore('meta').get('app');
    await tx.objectStore('meta').put({
      id: 'app',
      schema_version: bundle.schema_version,
      settings: meta?.settings ?? {},
    });
    await tx.done;
  } catch (err) {
    try {
      await tx.done;
    } catch {
      // tx already aborted by the original error
    }
    throw err;
  }

  for (const store of DATA_STORES) {
    emitStorageChange(store satisfies DataEntityName);
  }
}
