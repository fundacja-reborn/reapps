/**
 * Server-side helpers for SharedSnapshot routes.
 *
 * Slug generation and collision retry live here so the route handlers stay thin.
 * Zero-knowledge invariants:
 *   - The server never decrypts payload_encrypted nor unwraps owner_key_wrapped.
 *   - Generated slug is unique random output, not derived from user content.
 */

import { SHARE_SLUG_LENGTH } from '@reborn/types';

/**
 * Generate a base64url slug of SHARE_SLUG_LENGTH chars.
 * 16 chars = 96 bits of entropy. Collision odds at 1M shares ≈ 1/10^14.
 */
function randomSlug(): string {
  // SHARE_SLUG_LENGTH = 16 → 12 random bytes → base64url (no padding) = 16 chars.
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '').slice(0, SHARE_SLUG_LENGTH);
}

/** Prisma's "unique constraint failed": here, the slug is already taken. */
function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * Create a share under a fresh random slug. `create` gets the slug and writes
 * the row; when the database reports the slug as taken, it runs again with
 * another one, up to `attempts` times in all. Any other error is passed on.
 *
 * The unique index decides, not a lookup before the write: Row Level Security
 * hides the shares of other accounts from this connection, so a lookup could
 * not see a slug another account holds. A collision at 96 bits of entropy is
 * statistically impossible either way; this only keeps the rare case from
 * surfacing as an error.
 */
export async function createWithUniqueShareSlug<T>(
  create: (slug: string) => Promise<T>,
  attempts = 3
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await create(randomSlug());
    } catch (error) {
      if (attempt >= attempts || !isUniqueViolation(error)) throw error;
    }
  }
}
