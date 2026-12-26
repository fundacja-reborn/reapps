import { isRowSecurityDenied } from '@reborn/database';

/**
 * Did this write fail because its id belongs to a row of another account?
 *
 * The routes that upsert by a client-chosen id (notes, folders, tags, saved
 * searches, versions) first look the row up and answer 403 when it belongs to
 * someone else. Row Level Security hides rows of other accounts from that
 * lookup, so it finds nothing and the database refuses the upsert itself. The
 * answer to the client stays the same 403 (a permanent rejection: the client
 * stops retrying the row).
 *
 * The refusal alone does not say why. A parent row (the folder, the note) that
 * was deleted between the route's own check and the write is refused the same
 * way, because the policy is checked before the foreign key. `parentStillOwned`
 * repeats the route's check: when the parent is gone this is not a collision,
 * the caller rethrows, and the request ends as the server error it always was
 * in that race - the client retries and the route's check then answers 404.
 */
export async function isForeignIdCollision(
  error: unknown,
  parentStillOwned?: () => Promise<boolean>
): Promise<boolean> {
  if (!isRowSecurityDenied(error)) return false;
  return parentStillOwned ? parentStillOwned() : true;
}
