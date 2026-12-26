import { describe, expect, it } from 'vitest';
import {
  databaseErrorState,
  isMissingDatabaseContext,
  isRowSecurityDenied
} from './row-security-error';

/**
 * The shapes below are what Prisma 7.8 with `@prisma/adapter-pg` throws; the
 * integration suite (row-security/) checks the same functions against errors
 * of a real database.
 */
const POLICY_MESSAGE = 'new row violates row-level security policy for table "Note"';
const NO_CONTEXT_MESSAGE = 'reapps: query without a declared context';

/** A model operation: `DriverAdapterError` with the driver's error as its cause. */
function modelError(code: string, message: string): Error {
  return Object.assign(new Error(message), {
    name: 'DriverAdapterError',
    cause: { kind: 'postgres', code, message, originalCode: code, originalMessage: message }
  });
}

/** A raw query: known request error P2010 that carries the adapter error in `meta`. */
function rawError(code: string, message: string): Error {
  return Object.assign(new Error(`Raw query failed. Code: \`${code}\`. Message: \`${message}\``), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2010',
    meta: { driverAdapterError: modelError(code, message) }
  });
}

/** A Prisma error that never reached the driver with a refusal (unique violation, not found). */
function prismaError(code: string): Error {
  return Object.assign(new Error('Unique constraint failed'), {
    name: 'PrismaClientKnownRequestError',
    code,
    meta: { modelName: 'Note' }
  });
}

describe('isRowSecurityDenied', () => {
  it.each([
    ['a model operation', modelError('42501', POLICY_MESSAGE)],
    ['a raw query', rawError('42501', POLICY_MESSAGE)],
    ['a missing grant', rawError('42501', 'permission denied for table _prisma_migrations')]
  ])('recognises a refusal of %s', (_name, error) => {
    expect(isRowSecurityDenied(error)).toBe(true);
    expect(databaseErrorState(error)).toBe('42501');
  });

  it.each([
    ['a unique violation', prismaError('P2002')],
    ['a row that was not found', prismaError('P2025')],
    ['a foreign key violation', modelError('23503', 'violates foreign key constraint')],
    ['a raw query that failed for another reason', rawError('42601', 'syntax error')],
    ['a plain error', new Error('boom')],
    ['a client error with a status', { status: 403 }],
    ['null', null],
    ['undefined', undefined],
    ['a string', '42501']
  ])('is false for %s', (_name, error) => {
    expect(isRowSecurityDenied(error)).toBe(false);
    expect(isMissingDatabaseContext(error)).toBe(false);
  });

  it.each([
    ['a model operation', modelError('42501', NO_CONTEXT_MESSAGE)],
    ['a raw query', rawError('42501', NO_CONTEXT_MESSAGE)]
  ])('does not take a query without a context for a refusal: %s', (_name, error) => {
    // Same SQLSTATE, different meaning: a server fault must not become a 403.
    expect(databaseErrorState(error)).toBe('42501');
    expect(isMissingDatabaseContext(error)).toBe(true);
    expect(isRowSecurityDenied(error)).toBe(false);
  });
});
