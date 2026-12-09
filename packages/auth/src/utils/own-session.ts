import { TransientRefreshError } from './auth-fetch';

/**
 * Settings -> Sessions: make the device find itself in the list it has just
 * loaded.
 *
 * The list is served to any valid access token, and an access token outlives
 * the session it came from: after "Log out from all devices" or "End session"
 * on another device, this one keeps working until its 15-minute access token
 * runs out. In that window the list came back without the device itself (or
 * empty), which reads as a broken list. A refresh settles it at once: either
 * the session is gone (the caller shows the session-expired banner now, not
 * minutes later), or the refresh names the session the device did not know
 * about (the web through the renewed `session_id` cookie, the native shell
 * through `onSessionId` of `createAuthFetch`), and a reload shows it.
 *
 * A session that was attached at a refresh has no device label yet: only the
 * client can encrypt one. When the own row has none and the key is available,
 * the label is sent and the list reloaded.
 */

/** The part of a `GET /api/auth/sessions` answer the check needs. */
export interface SessionsSnapshot<S extends OwnSessionRow = OwnSessionRow> {
  sessions: S[];
  currentSessionId: string | null;
}

export interface OwnSessionRow {
  id: string;
  device_info_encrypted: string | null;
}

export interface ReconcileOwnSessionDeps<S extends OwnSessionRow> {
  /** `authFetch.refresh` of the app: null = the session is gone, throws when transient. */
  refresh: () => Promise<string | null>;
  /** Load the list again. Null when it could not be loaded. */
  reload: () => Promise<SessionsSnapshot<S> | null>;
  /** True when the device can encrypt its label now (master key loaded). */
  canLabel: () => boolean;
  /** Encrypt and send the device label of the current session. Never throws. */
  sendDeviceLabel: () => Promise<void>;
}

export type OwnSessionStatus =
  /** The device is in the list. */
  | 'listed'
  /** The refresh token is gone: this device has been signed out. */
  | 'expired'
  /** Still signed in, but no row could be matched (or the server was unreachable). */
  | 'unknown';

export interface ReconcileOwnSessionResult<S extends OwnSessionRow> {
  status: OwnSessionStatus;
  /** The newest list: the one passed in, or a reload. */
  snapshot: SessionsSnapshot<S>;
}

function ownRow<S extends OwnSessionRow>(snapshot: SessionsSnapshot<S>): S | undefined {
  if (!snapshot.currentSessionId) return undefined;
  return snapshot.sessions.find((s) => s.id === snapshot.currentSessionId);
}

export async function reconcileOwnSession<S extends OwnSessionRow>(
  loaded: SessionsSnapshot<S>,
  deps: ReconcileOwnSessionDeps<S>
): Promise<ReconcileOwnSessionResult<S>> {
  let snapshot = loaded;
  let own = ownRow(snapshot);

  if (!own) {
    let token: string | null;
    try {
      token = await deps.refresh();
    } catch (err: unknown) {
      // Server briefly unreachable: no verdict, and no banner.
      if (err instanceof TransientRefreshError) return { status: 'unknown', snapshot };
      throw err;
    }
    if (token === null) return { status: 'expired', snapshot };

    snapshot = (await deps.reload()) ?? snapshot;
    own = ownRow(snapshot);
    if (!own) return { status: 'unknown', snapshot };
  }

  if (!own.device_info_encrypted && deps.canLabel()) {
    await deps.sendDeviceLabel();
    snapshot = (await deps.reload()) ?? snapshot;
  }

  return { status: 'listed', snapshot };
}
