/**
 * Pure helpers for the import/export pipeline. Extracted so they can be unit
 * tested without dragging in IndexedDB / cryptoManager / Svelte stores.
 *
 * - `normalizeNullToUndefined` - defensive conversion for fields that the
 *   schemas treat as optional-but-not-nullable (legacy IDB or strict
 *   third-party producers may emit `null`).
 * - `formatZodIssues` - turns a `safeParse` failure into a single human
 *   readable string with field paths included (the default
 *   `error.issues[0]?.message` is just "Invalid input" - useless for triage).
 * - `resolveImportUserId` - the account id an import writes for, when the
 *   session's user id is the placeholder re/task stores.
 */

export function normalizeNullToUndefined(
  raw: Record<string, unknown>,
  fields: readonly string[]
): Record<string, unknown> {
  const out = { ...raw };
  for (const field of fields) {
    if (out[field] === null) {
      out[field] = undefined;
    }
  }
  return out;
}

export function formatZodIssues(error: {
  issues: Array<{ path: PropertyKey[]; message: string }>;
}): string {
  return error.issues
    .map((i) => {
      const path = i.path.join('.');
      return path ? `${path}: ${i.message}` : i.message;
    })
    .join('; ');
}

const ACCOUNT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The id of the account (or local profile) a backup import writes for.
 *
 * The session's user id is the `id` of the stored credentials entry, which
 * both apps share on one origin and write differently: re/notes puts the user
 * id there, re/task writes the constant 'currentUser' and keeps the real id in
 * `user_profile.id`. After a sign-in through re/task, re/notes stamped every
 * row of a backup with 'currentUser', the UUID check refused it, and the
 * import reported the whole backup as damaged. When the session id is not an
 * id, the one from the profile is used.
 *
 * `credentialsRaw` is the stored credentials entry as text (null when there
 * is none, as in local-only mode, whose session id is already a UUID).
 */
export function resolveImportUserId(
  sessionUserId: string | null | undefined,
  credentialsRaw: string | null | undefined
): string | null {
  if (sessionUserId && ACCOUNT_ID_RE.test(sessionUserId)) return sessionUserId;
  if (credentialsRaw) {
    try {
      const profileId = (JSON.parse(credentialsRaw) as { user_profile?: { id?: unknown } } | null)
        ?.user_profile?.id;
      if (typeof profileId === 'string' && ACCOUNT_ID_RE.test(profileId)) return profileId;
    } catch {
      // Unreadable entry: fall through to what the session has.
    }
  }
  return sessionUserId || null;
}

/** Optional-but-not-nullable fields per entity type. Single source of truth so
 * the import normalizer and the export sanitizer stay in sync. */
export const FOLDER_OPTIONAL_FIELDS = [
  'parent_id',
  'metadata_encrypted',
  'device_id'
] as const;
export const NOTE_OPTIONAL_FIELDS = [
  'folder_id',
  'metadata_encrypted',
  'device_id',
  'is_archived'
] as const;
export const TAG_OPTIONAL_FIELDS = ['color_encrypted', 'device_id'] as const;
