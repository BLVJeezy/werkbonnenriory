import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ role: null as string | null, mounted: vi.fn() }));
vi.mock('@/lib/use-role', () => ({ useRole: () => access.role }));
vi.mock('@/components/tikklok/admin-screen', () => ({ TikklokAdmin: () => {
  access.mounted();
  return <div data-testid="integrated-admin" />;
} }));
import { Route as medewerkers } from '@/routes/_authenticated/medewerkers';
import { Route as beheer } from '@/routes/_authenticated/tikklok-beheer';

afterEach(() => { cleanup(); access.mounted.mockClear(); });

describe.each([['medewerkers', medewerkers], ['tikklok-beheer', beheer]] as const)('%s integrated entry point', (_, route) => {
  const Page = route.options.component as ComponentType;
  it('mounts the existing integrated admin screen for an admin', () => {
    access.role = 'admin';
    render(<Page />);
    expect(screen.getByTestId('integrated-admin')).toBeInTheDocument();
    expect(access.mounted).toHaveBeenCalledOnce();
  });
  it.each([null, 'technician', 'marketing', 'customer', 'employee'])('does not mount admin management for role %s', (role) => {
    access.role = role;
    render(<Page />);
    expect(access.mounted).not.toHaveBeenCalled();
  });
});
