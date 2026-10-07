/**
 * Compose healthcheck. Exit 0 only when the process answers ready.
 *   node deploy/healthcheck.mjs http://127.0.0.1:3000/ready
 */
const url = process.argv[2];
if (!url) {
  console.error('usage: node healthcheck.mjs <url>');
  process.exit(2);
}
try {
  const response = await globalThis.fetch(url);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.status !== 'ready') process.exit(1);
} catch {
  process.exit(1);
}
