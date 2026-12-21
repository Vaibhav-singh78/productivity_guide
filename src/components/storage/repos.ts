import type { StoreNames } from 'idb';
import type { alarm, alarm_log, bookmark, form_detail, Marking, schedules, user } from '../../classes';
import { getDB, type DataEntityName, type PGDB } from './db';
import { emitStorageChange } from './events';

type ValueOf<S extends StoreNames<PGDB>> = PGDB[S]['value'];

function createRepo<S extends StoreNames<PGDB>>(store: S, entity: DataEntityName) {
  return {
    async getAll(): Promise<ValueOf<S>[]> {
      const db = await getDB();
      return db.getAll(store);
    },

    async getById(id: string): Promise<ValueOf<S> | undefined> {
      const db = await getDB();
      return db.get(store, id);
    },

    async create(value: ValueOf<S>): Promise<ValueOf<S>> {
      const db = await getDB();
      await db.put(store, value);
      emitStorageChange(entity);
      return value;
    },

    async update(
      id: string,
      patch: Partial<ValueOf<S>>,
    ): Promise<ValueOf<S> | undefined> {
      const db = await getDB();
      const existing = await db.get(store, id);
      if (!existing) return undefined;
      const next = { ...existing, ...patch, id } as ValueOf<S>;
      await db.put(store, next);
      emitStorageChange(entity);
      return next;
    },

    async delete(id: string): Promise<boolean> {
      const db = await getDB();
      const existing = await db.get(store, id);
      if (!existing) return false;
      await db.delete(store, id);
      emitStorageChange(entity);
      return true;
    },

    async count(): Promise<number> {
      const db = await getDB();
      return db.count(store);
    },
  };
}

export const userRepo = {
  ...createRepo('users', 'users'),
  async getByEmail(email: string): Promise<user | undefined> {
    const db = await getDB();
    return db.getFromIndex('users', 'email', email);
  },
};

export const goalRepo = {
  ...createRepo('goals', 'goals'),

  /**
   * Cascade (storage_decisions.md §3): goal → schedules → alarms → alarm_log,
   * plus standalone alarms (schedule_id null) and bookmarks on the goal.
   * Markings are kept — they are page entities reusable across goals.
   * One transaction — all or nothing.
   */
  async deleteCascade(goalId: string): Promise<boolean> {
    const db = await getDB();
    const tx = db.transaction(
      ['goals', 'schedules', 'alarms', 'alarm_log', 'bookmarks'],
      'readwrite',
    );
    try {
      const goal = await tx.objectStore('goals').get(goalId);
      if (!goal) {
        await tx.done;
        return false;
      }

      const schedulesOfGoal = await tx
        .objectStore('schedules')
        .index('goal_id')
        .getAll(goalId);

      const alarmIds = new Set<string>();
      for (const a of await tx
        .objectStore('alarms')
        .index('goal_id')
        .getAll(goalId)) {
        alarmIds.add(a.id);
      }
      for (const s of schedulesOfGoal) {
        for (const a of await tx
          .objectStore('alarms')
          .index('schedule_id')
          .getAll(s.id)) {
          alarmIds.add(a.id);
        }
      }

      for (const alarmId of alarmIds) {
        const logs = await tx
          .objectStore('alarm_log')
          .index('alarm_id')
          .getAll(alarmId);
        for (const log of logs) {
          await tx.objectStore('alarm_log').delete(log.id);
        }
        await tx.objectStore('alarms').delete(alarmId);
      }

      for (const s of schedulesOfGoal) {
        await tx.objectStore('schedules').delete(s.id);
      }

      for (const b of await tx
        .objectStore('bookmarks')
        .index('parent_goal_id')
        .getAll(goalId)) {
        await tx.objectStore('bookmarks').delete(b.id);
      }

      await tx.objectStore('goals').delete(goalId);
      await tx.done;
    } catch (err) {
      try {
        await tx.done;
      } catch {
        // tx already aborted by the original error
      }
      throw err;
    }

    emitStorageChange('goals');
    emitStorageChange('schedules');
    emitStorageChange('alarms');
    emitStorageChange('alarm_log');
    emitStorageChange('bookmarks');
    return true;
  },
};

export const markingRepo = {
  ...createRepo('markings', 'markings'),

  async getByUrl(url: string): Promise<Marking | undefined> {
    const db = await getDB();
    return db.getFromIndex('markings', 'url', url);
  },

  /**
   * Marking + its form_details in ONE transaction (orchestrator §4 flow 1).
   * Upsert by url — the `url` index is unique (storage §3): an unseen url
   * creates the row; an already-marked url updates description/prefill_mode,
   * resets embedding to pending, keeps created_at/completion/parameters, and
   * replaces form_details only when `opts.replaceForms` (pass false when
   * extraction failed — a failed re-mark never destroys stored forms).
   * Returns the stored row (its id, not the caller's fresh uuid).
   */
  async upsertWithForms(
    marking: Marking,
    forms: form_detail[],
    opts: { replaceForms: boolean },
  ): Promise<Marking> {
    const db = await getDB();
    const tx = db.transaction(['markings', 'form_details'], 'readwrite');
    let stored: Marking;
    try {
      const markings = tx.objectStore('markings');
      const existing = await markings.index('url').get(marking.url);

      // compound unique [marking_id + DOM_path] (db.ts): one row per path
      const seen = new Set<string>();
      const uniqueForms: form_detail[] = [];
      for (const form of forms) {
        if (seen.has(form.DOM_path)) continue;
        seen.add(form.DOM_path);
        uniqueForms.push(form);
      }

      if (existing) {
        stored = {
          ...existing,
          description: marking.description,
          prefill_mode: marking.prefill_mode,
          embedding: marking.embedding,
          embedding_version: marking.embedding_version,
        };
        await markings.put(stored);
        if (opts.replaceForms) {
          const formsStore = tx.objectStore('form_details');
          for (const old of await formsStore.index('marking_id').getAll(existing.id)) {
            await formsStore.delete(old.id);
          }
          for (const form of uniqueForms) {
            await formsStore.put({ ...form, marking_id: existing.id });
          }
        }
      } else {
        stored = marking;
        await markings.put(marking);
        for (const form of uniqueForms) {
          await tx.objectStore('form_details').put(form);
        }
      }
      await tx.done;
    } catch (err) {
      // A failed operation aborts the tx — absorb the secondary tx.done
      // rejection (unhandled-rejection noise) and surface the real error.
      try {
        await tx.done;
      } catch {
        // original error wins
      }
      throw err;
    }
    emitStorageChange('markings');
    emitStorageChange('form_details');
    return stored;
  },

  /**
   * Cascade: form_details + bookmarks + alarms that reference the marking.
   * alarm_log rows are kept — append-only history survives (storage_decisions.md
   * decision 12: rows survive alarm deletion; marking_id is denormalized).
   */
  async deleteCascade(markingId: string): Promise<boolean> {
    const db = await getDB();
    const tx = db.transaction(
      ['markings', 'form_details', 'bookmarks', 'alarms'],
      'readwrite',
    );
    try {
      const marking = await tx.objectStore('markings').get(markingId);
      if (!marking) {
        await tx.done;
        return false;
      }

      for (const f of await tx
        .objectStore('form_details')
        .index('marking_id')
        .getAll(markingId)) {
        await tx.objectStore('form_details').delete(f.id);
      }
      for (const b of await tx
        .objectStore('bookmarks')
        .index('marking_id')
        .getAll(markingId)) {
        await tx.objectStore('bookmarks').delete(b.id);
      }
      for (const a of await tx
        .objectStore('alarms')
        .index('marking_id')
        .getAll(markingId)) {
        await tx.objectStore('alarms').delete(a.id);
      }

      await tx.objectStore('markings').delete(markingId);
      await tx.done;
    } catch (err) {
      try {
        await tx.done;
      } catch {
        // tx already aborted by the original error
      }
      throw err;
    }

    emitStorageChange('markings');
    emitStorageChange('form_details');
    emitStorageChange('bookmarks');
    emitStorageChange('alarms');
    return true;
  },
};

export const bookmarkRepo = {
  ...createRepo('bookmarks', 'bookmarks'),

  async getByMarkingId(markingId: string): Promise<bookmark[]> {
    const db = await getDB();
    return db.getAllFromIndex('bookmarks', 'marking_id', markingId);
  },

  async getByGoalId(goalId: string): Promise<bookmark[]> {
    const db = await getDB();
    return db.getAllFromIndex('bookmarks', 'parent_goal_id', goalId);
  },
};

export const alarmRepo = {
  ...createRepo('alarms', 'alarms'),

  async getByScheduleId(scheduleId: string): Promise<alarm[]> {
    const db = await getDB();
    return db.getAllFromIndex('alarms', 'schedule_id', scheduleId);
  },

  async getByGoalId(goalId: string): Promise<alarm[]> {
    const db = await getDB();
    return db.getAllFromIndex('alarms', 'goal_id', goalId);
  },

  async getByMarkingId(markingId: string): Promise<alarm[]> {
    const db = await getDB();
    return db.getAllFromIndex('alarms', 'marking_id', markingId);
  },

  /**
   * Alarms with any timestamp in [from, to] (inclusive, "HH:MM" lexicographic
   * = chronological). multiEntry index can match a record twice — deduped by id.
   */
  async getByTimeWindow(from: string, to: string): Promise<alarm[]> {
    const db = await getDB();
    const rows = await db.getAllFromIndex(
      'alarms',
      'timestamp',
      IDBKeyRange.bound(from, to),
    );
    const seen = new Set<string>();
    const unique: alarm[] = [];
    for (const row of rows) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        unique.push(row);
      }
    }
    return unique;
  },
};

export const alarmLogRepo = {
  ...createRepo('alarm_log', 'alarm_log'),

  async getByAlarmId(alarmId: string): Promise<alarm_log[]> {
    const db = await getDB();
    return db.getAllFromIndex('alarm_log', 'alarm_id', alarmId);
  },

  async getByFiredAt(from: string, to: string): Promise<alarm_log[]> {
    const db = await getDB();
    return db.getAllFromIndex(
      'alarm_log',
      'fired_at',
      IDBKeyRange.bound(from, to),
    );
  },
};

export const scheduleRepo = {
  ...createRepo('schedules', 'schedules'),

  async getByGoalId(goalId: string): Promise<schedules[]> {
    const db = await getDB();
    return db.getAllFromIndex('schedules', 'goal_id', goalId);
  },
};

export const formDetailRepo = {
  ...createRepo('form_details', 'form_details'),

  async getByMarkingId(markingId: string): Promise<form_detail[]> {
    const db = await getDB();
    return db.getAllFromIndex('form_details', 'marking_id', markingId);
  },

  async getByMarkingIdAndPath(
    markingId: string,
    domPath: string,
  ): Promise<form_detail | undefined> {
    const db = await getDB();
    return db.getFromIndex('form_details', 'marking_id_DOM_path', [
      markingId,
      domPath,
    ]);
  },
};
