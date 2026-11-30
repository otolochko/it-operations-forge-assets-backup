import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeKvs, fakeConditions } from './helpers/fakeKvs.js';

const fake = createFakeKvs();
const requestJira = vi.fn();
const push = vi.fn();
vi.mock('@forge/kvs', () => ({ kvs: fake.kvs, WhereConditions: fakeConditions }));
vi.mock('@forge/object-store', () => ({ objectStore: { createDownloadUrl: vi.fn(), delete: vi.fn() } }));
vi.mock('@forge/events', () => ({ Queue: class { push = push; } }));
vi.mock('@forge/resolver', () => ({ makeResolver: (handlers) => handlers }));
vi.mock('@forge/api', () => ({
  default: { asUser: () => ({ requestJira }), asApp: () => ({ requestJira: vi.fn() }) },
  assumeTrustedRoute: (path) => path,
  route: (strings) => strings.join(''),
}));
const { resolverHandler } = await import('../src/index.js');
const { ADMIN_ONLY } = await import('../src/access.js');

const permissions = (havePermission) => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission } } }) });

beforeEach(() => {
  fake.store.clear();
  requestJira.mockReset();
  push.mockReset();
});

describe('resolverHandler', () => {
  it('refuses every resolver function to a user who is not a Jira administrator', async () => {
    fake.store.set('plan:p', { id: 'p', name: 'Nightly' });
    requestJira.mockResolvedValue(permissions(false));
    const names = Object.keys(resolverHandler);
    expect(names).toEqual(['plans', 'schemas', 'savePlan', 'deletePlan', 'deleteBackup', 'runNow', 'downloadUrls']);
    for (const name of names) await expect(resolverHandler[name]({ payload: { id: 'p', planId: 'p', keys: ['k'] } })).rejects.toThrow(ADMIN_ONLY);
    expect(requestJira).toHaveBeenCalledTimes(names.length);
    expect(requestJira).toHaveBeenCalledWith('/rest/api/3/mypermissions?permissions=ADMINISTER', expect.anything());
    expect(push).not.toHaveBeenCalled();
    expect([...fake.store.keys()]).toEqual(['plan:p']);
  });

  it('runs the function for a Jira administrator', async () => {
    requestJira.mockResolvedValue(permissions(true));
    await expect(resolverHandler.plans({ payload: {} })).resolves.toEqual({ plans: [], backups: {} });
  });
});
