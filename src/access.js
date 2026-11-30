// Resolver functions read Assets as the app (asApp), so each call first checks that the caller is a Jira
// administrator. Jira shows the admin page only to administrators, but the Forge docs do not say that invoke()
// from that page is limited to them: the platform guarantees only that the caller has access to the site.

export const ADMIN_ONLY = 'Only Jira administrators can manage Assets backups';

// `fetchPermissions()` resolves to the response of GET /rest/api/3/mypermissions?permissions=ADMINISTER,
// requested as the calling user. Throws unless the user has the Administer Jira global permission.
// Errors of the request itself pass through unchanged: Forge turns NeedsAuthenticationError into a consent prompt.
export async function assertJiraAdmin(fetchPermissions) {
  const res = await fetchPermissions();
  if (!res.ok) throw new Error(`Couldn't check your Jira permissions (HTTP ${res.status})`);
  const body = await res.json();
  if (body?.permissions?.ADMINISTER?.havePermission !== true) throw new Error(ADMIN_ONLY);
}

// Wraps every resolver function so it runs only after `check()` resolves.
export function adminOnly(functions, check) {
  return Object.fromEntries(Object.entries(functions).map(([name, fn]) => [name, async (...args) => {
    await check();
    return fn(...args);
  }]));
}
