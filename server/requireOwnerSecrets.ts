import type { RequestHandler } from 'express';

type AuthenticatedRoleContext = { id?: string; role?: string } | undefined;
type TenantRoleContext = { ownerId?: string; role?: string } | undefined;

/**
 * Owner-only platform surfaces require the authenticated user to be the
 * canonical owner_user_id of the active tenant, not merely a role-labelled
 * membership. Admin/Member and inconsistent membership records fail closed.
 */
export const requireOwnerForSecrets: RequestHandler = (_req, res, next) => {
  const session = res.locals.authSession as AuthenticatedRoleContext;
  const tenant = res.locals.tenantContext as TenantRoleContext;
  const accountRole = session?.role;
  const tenantRole = tenant?.role;
  const isCanonicalTenantOwner = Boolean(session?.id && tenant?.ownerId && session.id === tenant.ownerId);

  if (accountRole !== 'owner' || tenantRole !== 'owner' || !isCanonicalTenantOwner) {
    return res.status(403).json({ error: 'Owner access is required to manage secrets.' });
  }

  return next();
};
