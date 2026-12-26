import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { forUser } from '@reborn/database';
import { createLogger } from '@reborn/utils';
import { getUserFromToken } from '$lib/server/auth';
import { checkQuota } from '$lib/server/storage-quota';
import { apiErrorResponse } from '$lib/server/api-error';
import { isForeignIdCollision } from '$lib/server/foreign-row';
import {
  MAX_NOTE_VERSIONS,
  MAX_ENCRYPTED_CONTENT_BYTES,
  MAX_ENCRYPTED_NOTE_TITLE_BYTES
} from '@reborn/types';
import { z } from 'zod';

const logger = createLogger('Notes-API-Versions');

/** GET /api/notes/[id]/versions - list all versions for a note (newest first). */
export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const userId = await getUserFromToken(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    // Verify note ownership
    const note = await db.note.findFirst({
      where: { id: params.id, user_id: userId },
      select: { id: true }
    });
    if (!note) return json({ success: false, error: 'Not found' }, { status: 404 });

    const versions = await db.noteVersion.findMany({
      where: { note_id: params.id, user_id: userId },
      orderBy: { created_at: 'desc' },
      select: {
        id: true,
        note_id: true,
        title_encrypted: true,
        content_encrypted: true,
        created_at: true
      }
    });

    return json({
      success: true,
      data: versions.map((v) => ({
        id: v.id,
        note_id: v.note_id,
        title_encrypted: v.title_encrypted,
        content_encrypted: v.content_encrypted,
        created_at: v.created_at.toISOString()
      }))
    });
  } catch (err: unknown) {
    return apiErrorResponse(err, logger, 'GET /api/notes/[id]/versions');
  }
};

const NoteVersionBodySchema = z.object({
  id: z.string().uuid(),
  title_encrypted: z.string().min(1).max(MAX_ENCRYPTED_NOTE_TITLE_BYTES),
  content_encrypted: z.string().min(1).max(MAX_ENCRYPTED_CONTENT_BYTES),
  created_at: z.string().datetime().optional()
});

/** POST /api/notes/[id]/versions - create or upsert a version. Prunes to MAX_NOTE_VERSIONS per note. */
export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const userId = await getUserFromToken(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    // Verify note ownership
    const note = await db.note.findFirst({
      where: { id: params.id, user_id: userId },
      select: { id: true }
    });
    if (!note) return json({ success: false, error: 'Not found' }, { status: 404 });

    const body = await request.json();
    const parsed = NoteVersionBodySchema.safeParse(body);
    if (!parsed.success) {
      return json(
        { success: false, error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const { id, title_encrypted, content_encrypted, created_at } = parsed.data;

    // Check per-user storage quota before adding version
    const versionSize = title_encrypted.length + content_encrypted.length;
    const quota = await checkQuota(userId, versionSize);
    if (!quota.allowed) {
      return json(
        {
          success: false,
          error: 'QUOTA_EXCEEDED',
          used: quota.used,
          limit: quota.limit
        },
        { status: 413 }
      );
    }

    // Ownership check: prevent overwriting another user's version
    const existingVersion = await db.noteVersion.findUnique({ where: { id }, select: { user_id: true } });
    if (existingVersion && existingVersion.user_id !== userId) {
      return json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    // Upsert version
    try {
      await db.noteVersion.upsert({
        where: { id },
        create: {
          id,
          note_id: params.id,
          user_id: userId,
          title_encrypted,
          content_encrypted,
          created_at: created_at ? new Date(created_at) : new Date()
        },
        update: {
          title_encrypted,
          content_encrypted
        }
      });
    } catch (err: unknown) {
      // The id is taken by a version of another account. Row Level Security hides
      // that row from the ownership check above; the database refuses instead.
      const noteStillOwned = async () =>
        (await db.note.findFirst({
          where: { id: params.id, user_id: userId },
          select: { id: true }
        })) !== null;
      if (await isForeignIdCollision(err, noteStillOwned)) {
        return json({ success: false, error: 'Forbidden' }, { status: 403 });
      }
      throw err;
    }

    // Prune: keep only the most recent MAX_NOTE_VERSIONS
    // user_id filter is defense-in-depth - current ownership model guarantees one
    // user per note, but a future share/transfer feature must not delete other users' versions.
    const allVersions = await db.noteVersion.findMany({
      where: { note_id: params.id, user_id: userId },
      orderBy: { created_at: 'desc' },
      select: { id: true }
    });

    if (allVersions.length > MAX_NOTE_VERSIONS) {
      const toDelete = allVersions.slice(MAX_NOTE_VERSIONS).map((v) => v.id);
      await db.noteVersion.deleteMany({ where: { id: { in: toDelete }, user_id: userId } });
    }

    return json({ success: true });
  } catch (err: unknown) {
    return apiErrorResponse(err, logger, 'POST /api/notes/[id]/versions');
  }
};

const KeepVersionSchema = z.string().uuid();

/**
 * DELETE /api/notes/[id]/versions - delete the note's version history (#521).
 *
 * Optional `?keep=<versionId>` spares one version: "Clear history" in the panel
 * keeps the current snapshot so the list still shows the note's present state.
 * Idempotent: deleting an already-empty history (or an unknown note) succeeds
 * with `deleted: 0`, so a retried request never turns into an error. Other
 * devices drop their local copies on their next history pull (guideline 39).
 */
export const DELETE: RequestHandler = async ({ request, params, url }) => {
  try {
    const userId = await getUserFromToken(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    const keepParam = url.searchParams.get('keep');
    let keep: string | undefined;
    if (keepParam !== null) {
      const parsed = KeepVersionSchema.safeParse(keepParam);
      if (!parsed.success) {
        return json({ success: false, error: 'Invalid keep parameter' }, { status: 400 });
      }
      keep = parsed.data;
    }

    const { count } = await db.noteVersion.deleteMany({
      where: {
        note_id: params.id,
        user_id: userId,
        ...(keep ? { id: { not: keep } } : {})
      }
    });

    return json({ success: true, deleted: count });
  } catch (err: unknown) {
    return apiErrorResponse(err, logger, 'DELETE /api/notes/[id]/versions');
  }
};
