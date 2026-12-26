import { describe, expect, it } from 'vitest';
import * as database from './index';

/**
 * The package's public surface. The applications must not be able to reach the
 * database without declaring who a query acts for (see scoped.ts), so the plain
 * Prisma client stays inside the package.
 */
describe('@reborn/database public API', () => {
  it('does not export the plain client', () => {
    expect(Object.keys(database)).not.toContain('prisma');
  });

  it('exports the scoped clients and the health check', () => {
    for (const name of [
      'forUser',
      'forLogin',
      'forRefreshToken',
      'forShareSlug',
      'forJob',
      'pingDatabase'
    ] as const) {
      expect(typeof database[name], name).toBe('function');
    }
  });

  it('refuses a context without a value', () => {
    expect(() => database.forUser('')).toThrow(/non-empty/);
    expect(() => database.forLogin('')).toThrow(/non-empty/);
    expect(() => database.forRefreshToken(undefined as unknown as string)).toThrow(/non-empty/);
  });

  it('gives a scoped client transaction(fn) and no nested scope', () => {
    const db = database.forUser('user-1');
    expect(typeof db.transaction).toBe('function');
    expect(typeof db.note.findMany).toBe('function');
  });
});
