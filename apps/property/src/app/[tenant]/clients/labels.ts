import type { ClientHomeStatus, OwnerClient } from '@rental/property/server';
import type { Tone } from '@rental/ui';

export const HOME: Record<ClientHomeStatus, [string, Tone]> = { rented: ['Rented', 'success'], vacant: ['Looking for a tenant', 'warning'], setup: ['Getting ready', 'info'] };

/** Rented when every home has a tenant; otherwise there is still work to do. */
export const isRented = (c: OwnerClient) => c.homes.length > 0 && c.homes.every((h) => h.status === 'rented');
export const owes = (c: OwnerClient) => Number(c.reserveDue) + Number(c.otherDue) > 0;
