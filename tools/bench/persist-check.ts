// Scratch check for ./persist.ts: a kept cluster and object store survive a stop and start. No model call.
import { benchPostgres, persistentObjectStore } from './persist';
const round = process.argv[2];
const db = await benchPostgres('handy_bench');
const store = await persistentObjectStore();
if (round === 'write') {
  await db.admin('create table if not exists bench_probe (note text)');
  await db.admin("insert into bench_probe values ('kept across restart')");
  await store.put('probe/photo.jpg', new Uint8Array([1, 2, 3, 4]), 'image/jpeg');
}
const rows = await db.admin<{ note: string }>('select note from bench_probe');
const head = await store.head('probe/photo.jpg');
const migrations = await db.admin<{ n: string }>('select count(*)::text n from drizzle.__drizzle_migrations');
console.log(
  JSON.stringify({
    round,
    fresh: db.fresh,
    rows: rows.map((r) => r.note),
    photo: head,
    migrations: migrations[0]?.n,
  }),
);
await db.close();
