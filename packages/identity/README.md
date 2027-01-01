# @handy-os/identity

Who is who, and who may do what.

What it owns:

- Role assignments and the one permission check, `can`, over the role table in `@handy-os/contracts`.
- Scoped grants (`src/grants.ts`, table `access_grants`): `can` also answers a request for one operation on one subject (a report's job id) at one instant, and only a grant naming that holder, operation and subject answers it, never a role. `grantScoped` issues one (a `roles.manage` party, event `grant.issued`), `revokeScoped` ends one, `readGrants` lists a holder's, and `requireGrant` is what a command calls: it loads the grants again, so a revoked or expired grant stops at the next call. A grant has no role behind it, and `role_assignments` carries no scopes.
- Logins by invitation, the auth seam and its Clerk adapter, and the one phone identity.
- Addresses, homes and tenancies (`src/homes.ts`), and the office's notes on a customer or home.

State: roles, logins, the Clerk adapter, addresses, homes and tenancies, and the office's notes are built. The landlord and tenant rules that use homes are in [the API's README](../../apps/api/README.md#landlords-homes-and-tenants) and [the quoting README](../quoting/README.md#a-tenants-repair).
