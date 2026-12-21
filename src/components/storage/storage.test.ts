import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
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
import { getMeta, resetDB, updateMeta } from './db';
import { onAlarmsChanged, onMarkingsChanged } from './events';
import { exportData, importData } from './exportImport';
import {
  alarmLogRepo,
  alarmRepo,
  bookmarkRepo,
  formDetailRepo,
  goalRepo,
  markingRepo,
  scheduleRepo,
  userRepo,
} from './repos';
import { decodeVector, encodeVector } from './vectors';

let seq = 0;
const uid = () => `id-${++seq}`;

function mkMarking(url = 'https://a.test/page'): Marking {
  return {
    id: uid(),
    url,
    description: 'a page',
    embedding: Float32Array.from([0.1, -0.25, 3.5, 1 / 3]),
    embedding_version: 'minilm-v1',
    created_at: '2026-12-20T10:00:00.000Z',
    completion: null,
    prefill_mode: 'manual',
    parameters: [],
  };
}

function mkGoal(embedding = Float32Array.from([1.5, -2.25])): goal {
  return {
    id: uid(),
    embedding,
    embedding_version: 'minilm-v1',
    goal_description: 'ship the extension',
    time_period: 30,
  };
}

function mkAlarm(overrides: Partial<alarm> = {}): alarm {
  return {
    id: uid(),
    marking_id: uid(),
    schedule_id: null,
    timestamp: ['09:00'],
    cycle_days: null,
    dates: ['2026-12-25'],
    goal_id: uid(),
    ...overrides,
  };
}

beforeEach(async () => {
  seq = 0;
  await resetDB();
});

describe('schema stores', () => {
  it('every store from storage §3 is writable and readable', async () => {
    const u: user = { id: uid(), email: 'a@b.co', username: 'ann' };
    const g = mkGoal();
    const m = mkMarking();
    const b: bookmark = {
      id: uid(),
      marking_id: m.id,
      parent_goal_id: g.id,
      goal_desc: 'for the goal',
      suggested_time: '2026-12-21T00:00:00.000Z',
    };
    const s: schedules = { id: uid(), goal_id: g.id, cycle: 7 };
    const a = mkAlarm({ goal_id: g.id, schedule_id: s.id });
    const l: alarm_log = {
      id: uid(),
      alarm_id: a.id,
      marking_id: m.id,
      fired_at: '2026-12-20T09:00:00.000Z',
      status: 'pending',
    };
    const f: form_detail = {
      id: uid(),
      marking_id: m.id,
      label: 'Email',
      value: 'ann@b.co',
      data_type: 'email',
      DOM_path: '#email',
    };

    await userRepo.create(u);
    await goalRepo.create(g);
    await markingRepo.create(m);
    await bookmarkRepo.create(b);
    await scheduleRepo.create(s);
    await alarmRepo.create(a);
    await alarmLogRepo.create(l);
    await formDetailRepo.create(f);

    expect(await userRepo.getById(u.id)).toEqual(u);
    expect(await goalRepo.getById(g.id)).toEqual(g);
    expect(await markingRepo.getById(m.id)).toEqual(m);
    expect(await bookmarkRepo.getById(b.id)).toEqual(b);
    expect(await scheduleRepo.getById(s.id)).toEqual(s);
    expect(await alarmRepo.getById(a.id)).toEqual(a);
    expect(await alarmLogRepo.getById(l.id)).toEqual(l);
    expect(await formDetailRepo.getById(f.id)).toEqual(f);

    const meta = await getMeta();
    expect(meta.schema_version).toBe(1);
    await updateMeta({ settings: { current_embedder_version: 'minilm-v1' } });
    expect((await getMeta()).settings.current_embedder_version).toBe(
      'minilm-v1',
    );
  });

  it('marking url is unique', async () => {
    await markingRepo.create(mkMarking('https://dup.test'));
    await expect(
      markingRepo.create(mkMarking('https://dup.test')),
    ).rejects.toThrow(/constraint/i);
  });
});

describe('upsertWithForms (re-mark, storage §4)', () => {
  const mkForm = (markingId: string, label: string): form_detail => ({
    id: uid(),
    marking_id: markingId,
    label,
    value: 'v',
    data_type: 'text',
    DOM_path: `#${label}`,
  });

  it('creates the row + forms when the url is unseen', async () => {
    const m = mkMarking('https://up.test/new');
    const stored = await markingRepo.upsertWithForms(m, [mkForm(m.id, 'a')], {
      replaceForms: true,
    });

    expect(stored.id).toBe(m.id);
    expect(await markingRepo.getAll()).toHaveLength(1);
    expect(await formDetailRepo.getByMarkingId(m.id)).toHaveLength(1);
  });

  it('updates the existing row and replaces forms when seen', async () => {
    const first = mkMarking('https://up.test/same');
    first.description = 'v1';
    first.created_at = '2026-01-01T00:00:00.000Z';
    await markingRepo.upsertWithForms(first, [mkForm(first.id, 'old')], {
      replaceForms: true,
    });

    const again = mkMarking('https://up.test/same');
    again.description = 'v2';
    again.prefill_mode = 'auto';
    again.embedding_version = null;
    const stored = await markingRepo.upsertWithForms(
      again,
      [mkForm(first.id, 'new1'), mkForm(first.id, 'new2')],
      { replaceForms: true },
    );

    expect(stored.id).toBe(first.id); // existing id, not the caller's fresh uuid
    expect(await markingRepo.getAll()).toHaveLength(1);
    const row = await markingRepo.getById(first.id);
    expect(row).toMatchObject({
      description: 'v2',
      prefill_mode: 'auto',
      embedding_version: null,
      created_at: '2026-01-01T00:00:00.000Z', // kept
    });
    const forms = await formDetailRepo.getByMarkingId(first.id);
    expect(forms.map((f) => f.label).sort()).toEqual(['new1', 'new2']);
  });

  it('replaceForms: false keeps stored forms (failed extraction)', async () => {
    const first = mkMarking('https://up.test/keep');
    await markingRepo.upsertWithForms(first, [mkForm(first.id, 'kept')], {
      replaceForms: true,
    });

    const again = mkMarking('https://up.test/keep');
    again.description = 'v2';
    const stored = await markingRepo.upsertWithForms(again, [], {
      replaceForms: false,
    });

    expect(stored.id).toBe(first.id);
    const forms = await formDetailRepo.getByMarkingId(first.id);
    expect(forms.map((f) => f.label)).toEqual(['kept']);
    expect((await markingRepo.getById(first.id))?.description).toBe('v2');
  });

  it('dedupes captured forms by DOM_path (compound unique index)', async () => {
    const m = mkMarking('https://up.test/dup');
    const dup1 = mkForm(m.id, 'same');
    const dup2 = { ...mkForm(m.id, 'same'), id: uid(), value: 'other' };

    const stored = await markingRepo.upsertWithForms(m, [dup1, dup2], {
      replaceForms: true,
    });

    const forms = await formDetailRepo.getByMarkingId(stored.id);
    expect(forms).toHaveLength(1);
    expect(forms[0]!.value).toBe('v'); // first wins
  });

  it('a failed tx surfaces the real error and rolls back', async () => {
    const m = mkMarking('https://up.test/fail');
    // seed a form whose [marking_id + DOM_path] the upsert would clash with:
    // the compound unique index ConstraintErrors → tx aborts → the markings
    // put that already ran must roll back, and the real error must propagate.
    await formDetailRepo.create({ ...mkForm(m.id, 'clash'), DOM_path: '#clash' });
    const clash = { ...mkForm(m.id, 'clash'), DOM_path: '#clash' };

    await expect(
      markingRepo.upsertWithForms(m, [clash], { replaceForms: true }),
    ).rejects.toThrow();
    expect(await markingRepo.getAll()).toHaveLength(0);
    expect(await formDetailRepo.getAll()).toHaveLength(1); // seeded row untouched
  });
});

describe('typed lookups', () => {
  it('getByUrl, getByGoalId, getByScheduleId resolve via indexes', async () => {
    const g = mkGoal();
    await goalRepo.create(g);
    const m = mkMarking('https://lookup.test');
    await markingRepo.create(m);

    const b: bookmark = {
      id: uid(),
      marking_id: m.id,
      parent_goal_id: g.id,
      goal_desc: 'x',
      suggested_time: '2026-12-21T00:00:00.000Z',
    };
    await bookmarkRepo.create(b);

    const s: schedules = { id: uid(), goal_id: g.id, cycle: 7 };
    await scheduleRepo.create(s);
    const a = mkAlarm({ goal_id: g.id, schedule_id: s.id, marking_id: m.id });
    await alarmRepo.create(a);

    expect((await markingRepo.getByUrl('https://lookup.test'))?.id).toBe(m.id);
    expect(await bookmarkRepo.getByGoalId(g.id)).toEqual([b]);
    expect(await bookmarkRepo.getByMarkingId(m.id)).toEqual([b]);
    expect(await scheduleRepo.getByGoalId(g.id)).toEqual([s]);
    expect(await alarmRepo.getByScheduleId(s.id)).toEqual([a]);
    expect(await alarmRepo.getByGoalId(g.id)).toEqual([a]);
    expect(await alarmRepo.getByMarkingId(m.id)).toEqual([a]);
    expect(await userRepo.getByEmail('missing@x.co')).toBeUndefined();
  });

  it('alarm time-window query on multiEntry timestamp index', async () => {
    const morning = mkAlarm({ timestamp: ['08:00', '18:00'] });
    const noon = mkAlarm({ timestamp: ['12:30'] });
    await alarmRepo.create(morning);
    await alarmRepo.create(noon);

    const mid = await alarmRepo.getByTimeWindow('09:00', '17:00');
    expect(mid.map((a) => a.id)).toEqual([noon.id]);

    const edge = await alarmRepo.getByTimeWindow('08:00', '08:00'); // inclusive
    expect(edge.map((a) => a.id)).toEqual([morning.id]);

    const both = await alarmRepo.getByTimeWindow('07:00', '19:00');
    expect(both).toHaveLength(2); // deduped — morning matched twice

    const none = await alarmRepo.getByTimeWindow('19:00', '20:00');
    expect(none).toHaveLength(0);
  });

  it('form_details compound index + alarm_log + fired_at window', async () => {
    const m = mkMarking();
    await markingRepo.create(m);
    const f: form_detail = {
      id: uid(),
      marking_id: m.id,
      label: 'Email',
      value: 'v',
      data_type: 'email',
      DOM_path: '#email',
    };
    await formDetailRepo.create(f);
    expect(
      (await formDetailRepo.getByMarkingIdAndPath(m.id, '#email'))?.id,
    ).toBe(f.id);
    expect(await formDetailRepo.getByMarkingId(m.id)).toEqual([f]);
    expect(
      await formDetailRepo.getByMarkingIdAndPath(m.id, '#missing'),
    ).toBeUndefined();

    const a = mkAlarm({ marking_id: m.id });
    await alarmRepo.create(a);
    const l: alarm_log = {
      id: uid(),
      alarm_id: a.id,
      marking_id: m.id,
      fired_at: '2026-12-20T09:00:00.000Z',
      status: 'pending',
    };
    await alarmLogRepo.create(l);
    expect(await alarmLogRepo.getByAlarmId(a.id)).toEqual([l]);
    expect(
      await alarmLogRepo.getByFiredAt(
        '2026-12-20T08:00:00.000Z',
        '2026-12-20T10:00:00.000Z',
      ),
    ).toEqual([l]);
    expect(
      await alarmLogRepo.getByFiredAt(
        '2026-12-21T08:00:00.000Z',
        '2026-12-21T10:00:00.000Z',
      ),
    ).toHaveLength(0);
  });
});

describe('cascade deletes', () => {
  it('goal delete removes schedules, alarms, alarm_log, bookmarks; keeps markings', async () => {
    const g1 = mkGoal();
    const g2 = mkGoal();
    await goalRepo.create(g1);
    await goalRepo.create(g2);

    const m1 = mkMarking();
    await markingRepo.create(m1);

    const s1: schedules = { id: uid(), goal_id: g1.id, cycle: 7 };
    await scheduleRepo.create(s1);
    const s2: schedules = { id: uid(), goal_id: g2.id, cycle: 7 };
    await scheduleRepo.create(s2);

    const dependent = mkAlarm({ goal_id: g1.id, schedule_id: s1.id, marking_id: m1.id });
    const standalone = mkAlarm({ goal_id: g1.id, schedule_id: null }); // no schedule
    const foreign = mkAlarm({ goal_id: g2.id, schedule_id: s2.id });
    await alarmRepo.create(dependent);
    await alarmRepo.create(standalone);
    await alarmRepo.create(foreign);

    const logOfDependent: alarm_log = {
      id: uid(),
      alarm_id: dependent.id,
      marking_id: m1.id,
      fired_at: '2026-12-20T09:00:00.000Z',
      status: 'success',
    };
    const logOfForeign: alarm_log = {
      id: uid(),
      alarm_id: foreign.id,
      marking_id: m1.id,
      fired_at: '2026-12-20T09:00:00.000Z',
      status: 'pending',
    };
    await alarmLogRepo.create(logOfDependent);
    await alarmLogRepo.create(logOfForeign);

    const bm: bookmark = {
      id: uid(),
      marking_id: m1.id,
      parent_goal_id: g1.id,
      goal_desc: 'x',
      suggested_time: '2026-12-21T00:00:00.000Z',
    };
    await bookmarkRepo.create(bm);

    expect(await goalRepo.deleteCascade(g1.id)).toBe(true);

    expect(await goalRepo.getById(g1.id)).toBeUndefined();
    expect(await scheduleRepo.getById(s1.id)).toBeUndefined();
    expect(await alarmRepo.getById(dependent.id)).toBeUndefined();
    expect(await alarmRepo.getById(standalone.id)).toBeUndefined();
    expect(await alarmLogRepo.getById(logOfDependent.id)).toBeUndefined();
    expect(await bookmarkRepo.getById(bm.id)).toBeUndefined();

    // kept: marking, foreign goal's subtree
    expect(await markingRepo.getById(m1.id)).toBeDefined();
    expect(await goalRepo.getById(g2.id)).toBeDefined();
    expect(await scheduleRepo.getById(s2.id)).toBeDefined();
    expect(await alarmRepo.getById(foreign.id)).toBeDefined();
    expect(await alarmLogRepo.getById(logOfForeign.id)).toBeDefined();

    expect(await goalRepo.deleteCascade(g1.id)).toBe(false); // idempotent
  });

  it('marking delete cascades form_details, bookmarks, alarms; keeps alarm_log', async () => {
    const m = mkMarking();
    await markingRepo.create(m);
    const f: form_detail = {
      id: uid(),
      marking_id: m.id,
      label: 'Email',
      value: 'v',
      data_type: 'email',
      DOM_path: '#email',
    };
    await formDetailRepo.create(f);
    const b: bookmark = {
      id: uid(),
      marking_id: m.id,
      parent_goal_id: null,
      goal_desc: 'x',
      suggested_time: '2026-12-21T00:00:00.000Z',
    };
    await bookmarkRepo.create(b);
    const a = mkAlarm({ marking_id: m.id });
    await alarmRepo.create(a);
    const l: alarm_log = {
      id: uid(),
      alarm_id: a.id,
      marking_id: m.id,
      fired_at: '2026-12-20T09:00:00.000Z',
      status: 'success',
    };
    await alarmLogRepo.create(l);

    expect(await markingRepo.deleteCascade(m.id)).toBe(true);

    expect(await markingRepo.getById(m.id)).toBeUndefined();
    expect(await formDetailRepo.getById(f.id)).toBeUndefined();
    expect(await bookmarkRepo.getById(b.id)).toBeUndefined();
    expect(await alarmRepo.getById(a.id)).toBeUndefined();
    expect(await alarmLogRepo.getById(l.id)).toBeDefined(); // history survives
  });
});

describe('change events', () => {
  it('notifies subscribers on create/update/delete and supports unsubscribe', async () => {
    const calls: string[] = [];
    const off = onMarkingsChanged(() => calls.push('changed'));

    const m = mkMarking();
    await markingRepo.create(m);
    await markingRepo.update(m.id, { description: 'updated' });
    await markingRepo.delete(m.id);
    await markingRepo.delete(m.id); // no-op, no event
    expect(calls).toHaveLength(3);

    off();
    await markingRepo.create(mkMarking());
    expect(calls).toHaveLength(3);
  });

  it('goal cascade notifies alarm subscribers', async () => {
    const g = mkGoal();
    await goalRepo.create(g);
    let alarmEvents = 0;
    const off = onAlarmsChanged(() => alarmEvents++);

    await goalRepo.deleteCascade(g.id);
    expect(alarmEvents).toBe(1);

    off();
  });
});

describe('export / import', () => {
  it('encode/decodeVector round-trips Float32Array bytes exactly', () => {
    const v = Float32Array.from({ length: 384 }, (_, i) => Math.sin(i) * 100);
    const decoded = decodeVector(encodeVector(v));
    expect(Array.from(decoded)).toEqual(Array.from(v));
    expect(new Uint8Array(decoded.buffer)).toEqual(
      new Uint8Array(v.buffer),
    );
  });

  it('export → wipe → import restores byte-equivalent vectors', async () => {
    const embeddingA = Float32Array.from([0.1, -0.25, 3.5, 1 / 3, -0]);
    const embeddingB = Float32Array.from({ length: 384 }, (_, i) => i * 0.7);
    const g = mkGoal(embeddingA);
    const m1 = mkMarking('https://round.test/one');
    m1.embedding = embeddingB;
    const m2 = mkMarking('https://round.test/two');
    await goalRepo.create(g);
    await markingRepo.create(m1);
    await markingRepo.create(m2);
    const l: alarm_log = {
      id: uid(),
      alarm_id: uid(),
      marking_id: m1.id,
      fired_at: '2026-12-20T09:00:00.000Z',
      status: 'success',
    };
    await alarmLogRepo.create(l);

    const bundle = await exportData();
    // bundle must be JSON-safe (no raw typed arrays)
    const firstMarking = bundle.stores.markings?.[0] as
      | { embedding?: unknown }
      | undefined;
    expect(firstMarking?.embedding).toBeTypeOf('string');
    expect(JSON.parse(JSON.stringify(bundle))).toEqual(bundle);

    await resetDB(); // wipe
    expect(await markingRepo.getAll()).toHaveLength(0);
    expect(await goalRepo.count()).toBe(0);

    await importData(bundle);

    expect(await markingRepo.count()).toBe(2);
    expect(await goalRepo.count()).toBe(1);
    expect(await alarmLogRepo.count()).toBe(1);

    const restored1 = await markingRepo.getById(m1.id);
    const restored2 = await markingRepo.getById(m2.id);
    const restoredGoal = await goalRepo.getById(g.id);
    if (!restored1 || !restored2 || !restoredGoal) throw new Error('missing');

    expect(new Uint8Array(restored1.embedding.buffer)).toEqual(
      new Uint8Array(embeddingB.buffer),
    );
    expect(new Uint8Array(restoredGoal.embedding.buffer)).toEqual(
      new Uint8Array(embeddingA.buffer),
    );
    expect(restored1.url).toBe('https://round.test/one');
    expect(restored1.description).toBe(m1.description);
    expect(restored1.created_at).toBe(m1.created_at);
    expect(restored2.id).toBe(m2.id);
    expect(await markingRepo.getByUrl('https://round.test/one')).toBeDefined();
  });

  it('import is atomic — a bad bundle aborts and keeps existing data', async () => {
    const m = mkMarking('https://keep.test');
    await markingRepo.create(m);
    const bad = {
      format: 'productivity-guide-export',
      format_version: 1,
      exported_at: 'now',
      schema_version: 1,
      stores: { markings: 'not-an-array' },
    } as never;

    await expect(importData(bad)).rejects.toThrow(/not an array/);
    expect(await markingRepo.getById(m.id)).toBeDefined(); // untouched
  });

  it('rejects unknown bundle formats', async () => {
    await expect(importData({} as never)).rejects.toThrow(
      /unsupported export bundle/,
    );
  });
});
