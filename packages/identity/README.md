# @handy-os/identity

Who is who, and who may do what.

What it owns:

- Role assignments and the one permission check, `can`, over the role table in `@handy-os/contracts`.
- Logins by invitation, the auth seam and its Clerk adapter, and the one phone identity.
- Addresses, homes and tenancies (`src/homes.ts`), and the office's notes on a customer or home.

State: roles, logins, the Clerk adapter, addresses, homes and tenancies, and the office's notes are built. The landlord and tenant rules that use homes are in [the API's README](../../apps/api/README.md#landlords-homes-and-tenants) and [the quoting README](../quoting/README.md#a-tenants-repair).
