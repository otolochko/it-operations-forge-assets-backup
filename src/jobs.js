import { objectStore } from '@forge/object-store';
import { runBackup } from './backup.js';
import {
  backupStamp, deleteBackupRecord, deletePlan, duePlans, getBackupRecord, getLastSlots, getPlan, listBackups, listPlans, localSlot, putBackupRecord, setLastSlot, sweepBackups, zipKey,
} from './plans.js';

const DAY_MS = 86400000;
const log = (entry) => console.log(JSON.stringify(entry));

// Retry reasons of the Forge queue after which the platform killed the previous attempt. A new run would end
// the same way, so the retry only records the failure (see runPlan).
const KILLED = { FUNCTION_TIME_OUT: 'Timed out', FUNCTION_OUT_OF_MEMORY: 'Ran out of memory' };

// Deletes a backup record and its ZIP. A ZIP that is already gone (TTL) is not an error.
export async function removeBackup(record) {
  await objectStore.delete(record.key).catch(() => undefined);
  await deleteBackupRecord(record);
}

// Deletes one backup chosen by the user. A running backup is refused: its consumer would write the record again.
export async function deleteStoredBackup({ planId, stamp }) {
  if (typeof planId !== 'string' || !/^\d{8}T\d{6}Z$/.test(stamp ?? '')) throw new Error('Invalid backup');
  const record = await getBackupRecord(planId, stamp);
  if (!record) throw new Error('Backup not found');
  if (record.status === 'running') throw new Error("A running backup can't be deleted");
  await removeBackup(record);
}

// Check all visible records before deleting anything, so a running backup blocks plan deletion.
export async function deleteStoredPlan(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Invalid plan ID');
  }
  if (!(await getPlan(id))) throw new Error('Plan not found');
  const records = await listBackups(id);
  if (records.some((record) => record.status === 'running')) throw new Error("A plan with a running backup can't be deleted");
  for (const record of records) await removeBackup(record);
  await deletePlan(id);
}

// Back up now. Refused while the plan has a running backup: two runs of one plan double the load on Assets.
// The record list is eventually consistent, so a run that started a moment ago can still slip through.
// `enqueue(body)` pushes one event to the backup queue.
export async function queueManualRun(planId, enqueue) {
  if (!(await getPlan(planId))) throw new Error('Plan not found');
  if ((await listBackups(planId)).some((record) => record.status === 'running')) {
    throw new Error('A backup of this plan is already running');
  }
  await enqueue({ planId, source: 'manual' });
}

// Hourly trigger: queues the plans that are due in this local hour, then cleans up expired backups.
// Queueing comes first: a failing cleanup must not cost this hour's backups, a missed hour never runs later.
// `enqueue(bodies)` pushes events to the backup queue.
export async function runTick({ now = new Date(), enqueue }) {
  const plans = await listPlans();
  const due = duePlans(plans, now, await getLastSlots(plans));
  if (due.length > 0) {
    await enqueue(due.map((p) => ({ planId: p.id, source: 'schedule' })));
    const { slot } = localSlot(now);
    for (const p of due) await setLastSlot(p.id, slot);
  }

  for (const record of await sweepBackups(now)) await removeBackup(record);
  log({ event: 'tick', plans: plans.length, due: due.length });
  return due.length;
}

// Queue consumer: runs one plan and records the outcome. Errors are recorded, never thrown:
// a thrown error makes Forge retry the event for up to 24 hours.
// `retryReason` comes from the event's retryContext: after a timeout or out of memory, the plan's running
// record is marked failed at once instead of starting the whole backup again.
export async function runPlan({ planId, source = 'unknown', retryReason, now = new Date() }) {
  const killed = KILLED[retryReason];
  if (killed) {
    for (const record of await listBackups(planId)) {
      if (record.status === 'running') await putBackupRecord({ ...record, status: 'failed', error: killed, finishedAt: now.toISOString() });
    }
    log({ event: 'backup', planId, source, ok: false, error: killed, retryReason });
    return;
  }

  const plan = await getPlan(planId);
  if (!plan) {
    log({ event: 'backup', planId, source, ok: false, error: 'Plan not found' });
    return;
  }
  const stamp = backupStamp(now);
  const record = {
    planId,
    stamp,
    key: zipKey(planId, stamp),
    source,
    status: 'running',
    startedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + plan.retentionDays * DAY_MS).toISOString(),
  };
  await putBackupRecord(record);
  try {
    const summary = await runBackup({ schemaKeys: plan.schemaKeys, key: record.key, ttlSeconds: plan.retentionDays * 86400, now });
    await putBackupRecord({
      ...record,
      status: 'ok',
      finishedAt: new Date().toISOString(),
      size: summary.bytes,
      objects: summary.objects,
      schemas: summary.schemas,
      failedTypes: summary.failedTypes,
      missingSchemas: summary.missingSchemas,
    });
    log({ event: 'backup', planId, source, ok: true, ...summary });
  } catch (err) {
    const error = String(err?.message ?? err).slice(0, 200);
    await putBackupRecord({ ...record, status: 'failed', finishedAt: new Date().toISOString(), error });
    log({ event: 'backup', planId, source, ok: false, error });
  }
}
