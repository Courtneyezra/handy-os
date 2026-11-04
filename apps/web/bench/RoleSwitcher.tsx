/**
 * Preview only: flip the fake sign-in between the handyman, Ben and the owner. Hidden under browser
 * automation, so the iPhone journeys see the app exactly as before.
 */
import { Button } from '@handy-os/ui';

const ROLES = [
  { person: 'handyman', label: 'Handyman' },
  { person: 'operator', label: 'Ben' },
  { person: 'owner', label: 'Owner (founder)' },
] as const;

export function RoleSwitcher({ person }: { person: string }) {
  if (navigator.webdriver) return null;
  const choose = (next: string) => {
    if (next === person) return;
    localStorage.setItem('bench-person', next);
    location.assign(next === 'owner' ? '/founder' : location.pathname.startsWith('/desk') ? '/desk' : '/');
  };
  return (
    <nav aria-label="Preview role" className="hs-row hs-int" style={{ padding: 'var(--space-tight)' }}>
      <span className="hs-tiny hs-mut">Viewing as</span>
      {ROLES.map(({ person: role, label }) => (
        <Button
          key={role}
          size="sm"
          variant={role === person ? 'amber' : 'ghost'}
          aria-pressed={role === person}
          onClick={() => choose(role)}
        >
          {role === person ? `${label} (current)` : label}
        </Button>
      ))}
    </nav>
  );
}
