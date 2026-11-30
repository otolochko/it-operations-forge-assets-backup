import { describe, expect, it, vi } from 'vitest';
import { ADMIN_ONLY, adminOnly, assertJiraAdmin } from '../src/access.js';

const response = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const admin = (havePermission) => response(200, { permissions: { ADMINISTER: { key: 'ADMINISTER', havePermission } } });

describe('assertJiraAdmin', () => {
  it('passes for a Jira administrator', async () => {
    await expect(assertJiraAdmin(admin(true))).resolves.toBeUndefined();
  });

  it('rejects a user without Administer Jira', async () => {
    await expect(assertJiraAdmin(admin(false))).rejects.toThrow(ADMIN_ONLY);
    await expect(assertJiraAdmin(response(200, { permissions: {} }))).rejects.toThrow(ADMIN_ONLY);
    await expect(assertJiraAdmin(response(200, null))).rejects.toThrow(ADMIN_ONLY);
  });

  it('rejects when the permission check fails', async () => {
    await expect(assertJiraAdmin(response(401, {}))).rejects.toThrow('HTTP 401');
  });

  it('passes request errors through unchanged, so Forge can ask for consent', async () => {
    const consent = new Error('NEEDS_AUTHENTICATION_ERR');
    await expect(assertJiraAdmin(() => Promise.reject(consent))).rejects.toBe(consent);
  });
});

describe('adminOnly', () => {
  it('runs the function with all its arguments after the check', async () => {
    const fn = vi.fn().mockResolvedValue({ ok: 1 });
    const { plans } = adminOnly({ plans: fn }, vi.fn().mockResolvedValue());
    await expect(plans({ payload: { a: 1 } }, { runtime: true })).resolves.toEqual({ ok: 1 });
    expect(fn).toHaveBeenCalledWith({ payload: { a: 1 } }, { runtime: true });
  });

  it('never runs any function when the check fails', async () => {
    const fns = { plans: vi.fn(), deletePlan: vi.fn(), downloadUrls: vi.fn() };
    const wrapped = adminOnly(fns, () => Promise.reject(new Error(ADMIN_ONLY)));
    expect(Object.keys(wrapped)).toEqual(Object.keys(fns));
    for (const fn of Object.values(wrapped)) await expect(fn({ payload: {} })).rejects.toThrow(ADMIN_ONLY);
    for (const fn of Object.values(fns)) expect(fn).not.toHaveBeenCalled();
  });
});
