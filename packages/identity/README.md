# @handy-os/identity

Who is who, and who may do what.

What it owns:

- Role assignments and the one permission check, `can`, over the role table in `@handy-os/contracts`.
- Scoped grants (`src/grants.ts`, table `access_grants`): `can` also answers a request for one operation on one subject at one instant, and only a grant naming that holder, operation and subject, live then, answers it, never a role. `grantScoped` issues one (by a `roles.manage` party, event `grant.issued`) and refuses while the switch `identity.scoped_grants` is off, as it is until every running build reads grants; `revokeScoped` ends one whatever the switch says. A grant starts at version 1 and a revocation makes it 2. A command calls `requireGrant`: it reads the grants again at the clock's instant, never one the caller names, and holds the grant's row until its transaction ends, so a revocation waits for the act or refuses it. `recordedScopedActs` reads the acts on the event record that need a grant (`SCOPED_ACTS`: a commitment closed by anyone but the commitments sweep, which closes one on its record, or the seed) and `storedGrants` every grant with where the record issued and revoked it, for the red line `invented authority` (`@handy-os/evals`), which goes by that order rather than a revocation's stated time. `role_assignments.scopes` is read by nothing and stays only while an earlier build that writes it can run.
- Logins by invitation, the auth seam and its Clerk adapter, and the one phone identity.
- Addresses, homes and tenancies (`src/homes.ts`), and the office's notes on a customer or home.

State: roles, scoped grants (issuing one switched off), logins, the Clerk adapter, addresses, homes and tenancies, and the office's notes are built. The landlord and tenant rules that use homes are in [the API's README](../../apps/api/README.md#landlords-homes-and-tenants) and [the quoting README](../quoting/README.md#a-tenants-repair).
