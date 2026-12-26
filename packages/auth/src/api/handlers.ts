/**
 * Framework-agnostic API handlers for authentication
 * These handlers can be used in any server framework (SvelteKit, Express, etc.)
 */

import { createLogger } from '@reborn/utils';
import { schemas } from '@reborn/types';
import {
  hashPassword,
  verifyPassword,
  generateMasterKeyForUser,
  isValidPBKDF2Hash
} from '@reborn/crypto';
import { v4 as uuidv4 } from 'uuid';
import {
  generateTokens as generateJwtTokens,
  verifyToken as verifyJwtToken,
  blacklistAccessToken
} from '../utils/jwt';
import {
  refreshTokenExpiryDate,
  REFRESH_TOKEN_REUSE_GRACE_SECONDS
} from '../config/token-ttl';
import { startDeviceSession } from './device-sessions';
import type { LoginResult, RegisterResult, AuthUser } from '../types';

const logger = createLogger('AuthAPIHandlers');

// Response types
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * The rows of one account, as the handlers use them (Prisma delegates of a
 * client scoped to that account).
 */
export interface AuthUserDb {
  user: {
    findUnique: (args: any) => Promise<any>;
    create: (args: any) => Promise<any>;
    update: (args: any) => Promise<any>;
  };
  refreshToken: {
    findUnique: (args: any) => Promise<any>;
    /** Needed by the reuse grace window of `handleRefreshToken`; without it there is no grace. */
    findFirst?: (args: any) => Promise<any>;
    findMany: (args: any) => Promise<any[]>;
    create: (args: any) => Promise<any>;
    delete: (args: any) => Promise<any>;
    deleteMany: (args: any) => Promise<any>;
    updateMany: (args: any) => Promise<any>;
  };
  /**
   * Device sessions (`UserSession`). When given, refresh slides the device's
   * session and links a session to a token without one, and logout
   * deactivates the device's session. See `./device-sessions.ts`.
   */
  userSession?: {
    create: (args: any) => Promise<any>;
    updateMany: (args: any) => Promise<any>;
  };
  taskList?: {
    create: (args: any) => Promise<any>;
  };
}

/**
 * Database access for the handlers. Every query declares who it acts for, and
 * the database shows it only the matching rows (Row Level Security), so a
 * handler first reads the one row a request may name - the account by its
 * name, the refresh token by its value - and continues as that account.
 * `@reborn/database` implements it (`forUser`, `forLogin`, `forRefreshToken`);
 * this package stays independent of it.
 */
export interface AuthDb {
  /** The rows of this account. */
  forUser(userId: string): AuthUserDb;
  /** Sign-in and registration: only the account row with this name, to read or create. */
  forLogin(username: string): { user: Pick<AuthUserDb['user'], 'findUnique' | 'create'> };
  /** Refresh and sign-out: only the row of this refresh token, read-only. */
  forRefreshToken(token: string): {
    refreshToken: Pick<AuthUserDb['refreshToken'], 'findUnique'>;
  };
}

// Handler options - with optional functions that have defaults
export interface HandlerOptions {
  db: AuthDb;
  // Optional functions - will use internal implementations if not provided
  hashPassword?: (password: string) => Promise<string>;
  verifyPassword?: (password: string, hash: string) => Promise<boolean>;
  generateTokens?: (userId: string) => Promise<{ accessToken: string; refreshToken: string }>;
  verifyToken?: (token: string) => Promise<{ userId: string } | null>;
  generateEncryptionKey?: (
    password: string
  ) => Promise<{ encryptedMasterKey: string; masterKeySalt: string }>;
}

/**
 * Create default handler options with all internal implementations
 */
export function createDefaultHandlerOptions(db: AuthDb): Required<HandlerOptions> {
  return {
    db,
    hashPassword,
    verifyPassword,
    generateTokens: generateJwtTokens,
    // Access tokens only: refresh JWTs verify with the same secret but must
    // not authenticate session/data reads (they bypass rotation + revocation).
    verifyToken: (token: string) => verifyJwtToken(token, 'access'),
    generateEncryptionKey: async (password: string) => {
      const result = await generateMasterKeyForUser(password);
      return {
        encryptedMasterKey: result.encryptedMasterKey,
        masterKeySalt: result.salt
      };
    }
  };
}

/**
 * Handle user registration
 */
export async function handleRegister(
  data: unknown,
  options: HandlerOptions
): Promise<ApiResponse<RegisterResult>> {
  try {
    // Validate input
    const validationResult = schemas.RegisterRequestSchema.safeParse(data);
    if (!validationResult.success) {
      return {
        success: false,
        error: 'Invalid registration data'
      };
    }

    const { username, password, preferred_language = 'en' } = validationResult.data;
    const { db } = options;
    const byName = db.forLogin(username);
    const hashPasswordFn = options.hashPassword || hashPassword;
    const generateEncryptionKeyFn =
      options.generateEncryptionKey ||
      (async (pwd: string) => {
        const result = await generateMasterKeyForUser(pwd);
        return {
          encryptedMasterKey: result.encryptedMasterKey,
          masterKeySalt: result.salt
        };
      });

    // Check if user exists
    const existingUser = await byName.user.findUnique({
      where: { username }
    });

    if (existingUser) {
      return {
        success: false,
        error: 'Username already taken'
      };
    }

    // Hash password
    const passwordHash = await hashPasswordFn(password);

    // Generate encryption keys
    const { encryptedMasterKey, masterKeySalt } = await generateEncryptionKeyFn(password);

    // Create user
    const user = await byName.user.create({
      data: {
        username,
        password_hash: passwordHash,
        master_key_encrypted: encryptedMasterKey,
        master_key_salt: masterKeySalt
      }
    });

    logger.info(`User registered: ${username}`);

    // Generate tokens for auto-login after registration
    const generateTokensFn = options.generateTokens || generateJwtTokens;
    const { accessToken, refreshToken } = await generateTokensFn(user.id);

    // Save refresh token to database with a new token family
    const expiresAt = refreshTokenExpiryDate();

    await db.forUser(user.id).refreshToken.create({
      data: {
        token: refreshToken,
        user_id: user.id,
        family_id: uuidv4(),
        expires_at: expiresAt
      }
    });

    // Prepare response
    const authUser: AuthUser = {
      id: user.id,
      username: user.username,
      created_at: user.created_at.toISOString(),
      updated_at: user.updated_at.toISOString()
    };

    return {
      success: true,
      data: {
        success: true,
        user: authUser,
        encryptedMasterKey,
        masterKeySalt,
        accessToken,
        refreshToken
      }
    };
  } catch (error) {
    logger.error('Registration handler error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Registration failed'
    };
  }
}

/**
 * Handle user login
 */
export async function handleLogin(
  data: unknown,
  options: HandlerOptions
): Promise<ApiResponse<LoginResult>> {
  try {
    // Validate input
    const validationResult = schemas.LoginRequestSchema.safeParse(data);
    if (!validationResult.success) {
      return {
        success: false,
        error: 'Invalid login data'
      };
    }

    const { username, password } = validationResult.data;
    const { db } = options;
    const verifyPasswordFn = options.verifyPassword || verifyPassword;
    const generateTokensFn = options.generateTokens || generateJwtTokens;

    // Find user: the request names an account, the database shows that row only.
    const user = await db.forLogin(username).user.findUnique({
      where: { username }
    });

    if (!user) {
      return {
        success: false,
        error: 'Invalid credentials'
      };
    }

    // Verify password
    const isValidPassword = await verifyPasswordFn(password, user.password_hash);
    if (!isValidPassword) {
      return {
        success: false,
        error: 'Invalid credentials'
      };
    }

    // The password named the account; everything below acts as that account.
    const userDb = db.forUser(user.id);

    // Re-hash legacy PBKDF2 hashes to Argon2id transparently
    if (isValidPBKDF2Hash(user.password_hash)) {
      try {
        const hashPasswordFn = options.hashPassword || hashPassword;
        const newHash = await hashPasswordFn(password);
        await userDb.user.update({
          where: { id: user.id },
          data: { password_hash: newHash }
        });
        logger.info(`Re-hashed PBKDF2 password to Argon2id for user: ${username}`);
      } catch (rehashError) {
        // Non-fatal: login still succeeds, re-hash will be retried next login
        logger.warn('Failed to re-hash password to Argon2id:', rehashError);
      }
    }

    // Check if 2FA is enabled
    // Note: 2FA verification is handled in app-level route handlers
    // (each app reads the account's `TwoFactorAuth` row and validates TOTP/recovery codes there).
    // This package-level handler intentionally does NOT enforce 2FA - keep `false`.
    const is2FAEnabled = false;

    if (is2FAEnabled) {
      // Return partial data for 2FA flow
      return {
        success: true,
        data: {
          success: true,
          twoFactorRequired: true,
          userId: user.id,
          encryptedMasterKey: user.master_key_encrypted,
          masterKeySalt: user.master_key_salt
        }
      };
    }

    // Generate tokens
    const { accessToken, refreshToken } = await generateTokensFn(user.id);

    // Save refresh token to database with a new token family
    const expiresAt = refreshTokenExpiryDate();

    await userDb.refreshToken.create({
      data: {
        token: refreshToken,
        user_id: user.id,
        family_id: uuidv4(),
        expires_at: expiresAt
      }
    });

    // Update last login
    await userDb.user.update({
      where: { id: user.id },
      data: { last_login_at: new Date() }
    });

    logger.info(`User logged in: ${username}`);

    // Prepare response
    const authUser: AuthUser = {
      id: user.id,
      username: user.username,
      created_at: user.created_at.toISOString(),
      updated_at: user.updated_at.toISOString()
      // Note: preferred_language and preferred_date_format are stored in settings_encrypted
    };

    return {
      success: true,
      data: {
        success: true,
        user: authUser,
        encryptedMasterKey: user.master_key_encrypted,
        masterKeySalt: user.master_key_salt,
        accessToken,
        refreshToken
      }
    };
  } catch (error) {
    logger.error('Login handler error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Login failed'
    };
  }
}

/** What the device that logs out presents to name its own session. */
export interface LogoutDevice {
  /**
   * The refresh token this device holds: the httpOnly cookie on web, the token
   * from secure storage sent in the body by the native shell. It pins the exact
   * token family, and names the user when the access token has already expired.
   */
  refreshToken?: string;
  /** This device's `UserSession` id: the httpOnly cookie on web, a header on native. */
  sessionId?: string;
}

export interface LogoutResult {
  /** The user the logout resolved to (from the access token or the refresh token). */
  userId: string;
  /** `UserSession` ids of this device, for the route to deactivate. */
  sessionIds: string[];
}

/**
 * End the session of ONE device: delete the refresh-token family it holds and
 * the tokens linked to its session, and deactivate that session (when the
 * database client has `userSession`).
 *
 * The device names itself with what it holds (see {@link LogoutDevice}). A
 * refresh token of another user than `userId` is ignored; without `userId`,
 * holding the refresh token is what names the user. Every write is scoped to
 * the user, so a session id - not a secret - can only narrow the action, never
 * reach another account. Returns null when nothing names a user.
 *
 * Used by logout, and by login on a device that already holds a session (the
 * new session replaces it: the device no longer has the old token).
 *
 * The refresh token is looked up by its value (`forRefreshToken`): that is all
 * a request without a valid access token can present. The writes run as the
 * account the lookup, or the access token, named.
 */
export async function endDeviceSession(
  db: AuthDb,
  userId: string | undefined,
  device: LogoutDevice
): Promise<(LogoutResult & { named: boolean }) | null> {
  let familyId: string | undefined;
  const sessionIds = new Set<string>();
  if (device.sessionId) sessionIds.add(device.sessionId);

  if (device.refreshToken) {
    const stored = await db.forRefreshToken(device.refreshToken).refreshToken.findUnique({
      where: { token: device.refreshToken },
      select: { user_id: true, family_id: true, session_id: true }
    });
    // A token of another user than the access token names is ignored, never
    // revoked from here. Without a valid access token, holding the refresh
    // token is what proves the session is this device's.
    if (stored && (!userId || stored.user_id === userId)) {
      userId = stored.user_id;
      familyId = stored.family_id;
      if (stored.session_id) sessionIds.add(stored.session_id);
    }
  }

  if (!userId) return null;

  const userDb = db.forUser(userId);
  const scope: Record<string, unknown>[] = [];
  if (familyId) scope.push({ family_id: familyId });
  if (sessionIds.size > 0) scope.push({ session_id: { in: [...sessionIds] } });

  if (scope.length > 0) {
    await userDb.refreshToken.deleteMany({
      where: { user_id: userId, OR: scope }
    });
  }

  if (userDb.userSession && sessionIds.size > 0) {
    await userDb.userSession.updateMany({
      where: { id: { in: [...sessionIds] }, user_id: userId },
      data: { is_active: false }
    });
  }

  return { userId, sessionIds: [...sessionIds], named: scope.length > 0 };
}

/**
 * Handle user logout - of THIS device only.
 *
 * Revokes the refresh-token family this device holds and the tokens linked to
 * its session, never the user's other devices: "log out everywhere" is the
 * separate `/logout-all` endpoint. Logout used to delete every refresh token of
 * the user, so signing out on one device expired the session on all the others
 * as soon as their 15-minute access token ran out.
 *
 * Every deletion is scoped to `userId`. With neither a refresh token nor a
 * session id there is nothing that names this device, so only the access token
 * is revoked - falling back to "all of the user's tokens" is the bug above.
 */
export async function handleLogout(
  userId: string | undefined,
  options: HandlerOptions,
  accessToken?: string,
  device: LogoutDevice = {}
): Promise<ApiResponse<LogoutResult>> {
  try {
    // Blacklist the access token so it's rejected immediately (a no-op for an
    // expired or invalid one).
    if (accessToken) {
      await blacklistAccessToken(accessToken);
    }

    const ended = await endDeviceSession(options.db, userId, device);
    if (!ended) {
      return {
        success: false,
        error: 'User not authenticated'
      };
    }

    if (!ended.named) {
      logger.warn(
        'Logout without a refresh token or session id: only the access token was revoked'
      );
    }

    logger.info(`User logged out: ${ended.userId}`);

    return {
      success: true,
      data: { userId: ended.userId, sessionIds: ended.sessionIds }
    };
  } catch (error) {
    logger.error('Logout handler error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Logout failed'
    };
  }
}

/**
 * Handle session check
 */
export async function handleSession(
  token: string | undefined,
  options: HandlerOptions
): Promise<ApiResponse<AuthUser>> {
  try {
    if (!token) {
      return {
        success: false,
        error: 'No token provided'
      };
    }

    const { db } = options;
    const verifyTokenFn =
      options.verifyToken || ((token: string) => verifyJwtToken(token, 'access'));

    // Verify token
    const tokenData = await verifyTokenFn(token);
    if (!tokenData) {
      return {
        success: false,
        error: 'Invalid token'
      };
    }

    // Get user data
    const user = await db.forUser(tokenData.userId).user.findUnique({
      where: { id: tokenData.userId }
    });

    if (!user) {
      return {
        success: false,
        error: 'User not found'
      };
    }

    // Prepare response
    const authUser: AuthUser = {
      id: user.id,
      username: user.username,
      created_at: user.created_at.toISOString(),
      updated_at: user.updated_at.toISOString()
      // Note: preferred_language and preferred_date_format are stored in settings_encrypted
    };

    return {
      success: true,
      data: authUser
    };
  } catch (error) {
    logger.error('Session handler error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Session check failed'
    };
  }
}

/** Result of {@link handleRefreshToken}. */
export interface RefreshTokenResult extends ApiResponse<LoginResult> {
  /**
   * The `UserSession` of the returned refresh token (when the database client
   * has `userSession` and the token has one). Kept out of `data` on purpose:
   * routes spread `data` into the response body, and the web body must not
   * change. The web route renews the `session_id` cookie with it.
   */
  sessionId?: string;
  /**
   * Set when the refresh failed for a reason the device should hear about:
   * `account_deleted` - the token is one this server issued, and its account
   * no longer exists (deleted from another device). The routes pass the code
   * on in the 401 body; the status stays 401, so a client that does not know
   * the code still shows the session-expired banner.
   */
  code?: 'account_deleted';
}

/**
 * A refresh token with no row: was it issued for an account that has since
 * been deleted? Deleting an account takes its tokens with it (cascade), so its
 * other devices end up here. The token's signature proves the caller held a
 * session of that account, so nobody else learns anything from the answer -
 * a sign-in by name still cannot tell whether the name exists.
 */
async function isTokenOfDeletedAccount(db: AuthDb, refreshToken: string): Promise<boolean> {
  const payload = await verifyJwtToken(refreshToken, 'refresh');
  if (!payload) return false;
  const account = await db.forUser(payload.userId).user.findUnique({
    where: { id: payload.userId },
    select: { id: true }
  });
  return !account;
}

const REFRESH_TOKEN_REUSE_GRACE_MS = REFRESH_TOKEN_REUSE_GRACE_SECONDS * 1000;

/**
 * The token that replaced `presented` in its family, if a repeat of `presented`
 * is still within the reuse grace window: it is the next token of the family,
 * nobody has rotated it yet, and it was issued less than
 * {@link REFRESH_TOKEN_REUSE_GRACE_SECONDS} ago. Otherwise null - a repeat is
 * then reuse. Families are chains (one live token at a time), so the next token
 * by `created_at` is the one rotated from `presented`.
 *
 * This hands out the successor's stored value, which relies on refresh tokens
 * being stored as issued (audit 004 O12). If they are ever stored hashed, the
 * grace path has to issue a new token instead.
 */
async function findGraceSuccessor(
  userDb: AuthUserDb,
  presented: { family_id: string; created_at: Date }
): Promise<any | null> {
  if (!userDb.refreshToken.findFirst) return null;
  const successor = await userDb.refreshToken.findFirst({
    where: { family_id: presented.family_id, created_at: { gt: presented.created_at } },
    orderBy: { created_at: 'asc' }
  });
  if (!successor || successor.is_revoked) return null;
  const now = Date.now();
  if (successor.expires_at.getTime() <= now) return null;
  if (now - successor.created_at.getTime() > REFRESH_TOKEN_REUSE_GRACE_MS) return null;
  return successor;
}

/** Token reuse: someone replayed a rotated token. End the whole family. */
async function revokeFamilyOnReuse(
  userDb: AuthUserDb,
  storedToken: { family_id: string; user_id: string }
): Promise<RefreshTokenResult> {
  logger.warn(
    `Refresh token reuse detected! Revoking entire token family: ${storedToken.family_id}, user: ${storedToken.user_id}`
  );
  await userDb.refreshToken.deleteMany({
    where: { family_id: storedToken.family_id }
  });
  return {
    success: false,
    error: 'Token reuse detected. Please log in again.'
  };
}

function refreshSuccess(
  user: any,
  accessToken: string,
  refreshToken: string,
  sessionId: string | null | undefined
): RefreshTokenResult {
  const authUser: AuthUser = {
    id: user.id,
    username: user.username,
    created_at: user.created_at.toISOString(),
    updated_at: user.updated_at.toISOString()
  };
  return {
    success: true,
    data: {
      success: true,
      user: authUser,
      encryptedMasterKey: user.master_key_encrypted,
      masterKeySalt: user.master_key_salt,
      accessToken,
      refreshToken
    },
    ...(sessionId ? { sessionId } : {})
  };
}

/**
 * The family's current token for a repeat inside the grace window, with a
 * fresh access token. The refresh token is the one the family already has, so
 * two racing responses - both landing in the same cookie jar - agree.
 */
async function reissueCurrentToken(
  options: HandlerOptions,
  storedToken: { family_id: string; user_id: string },
  user: any,
  current: { token: string; session_id: string | null }
): Promise<RefreshTokenResult> {
  const generateTokensFn = options.generateTokens || generateJwtTokens;
  logger.warn(
    `Refresh token presented again within the reuse grace window; returning the current token of family ${storedToken.family_id}`
  );
  const { accessToken } = await generateTokensFn(storedToken.user_id);
  return refreshSuccess(user, accessToken, current.token, current.session_id);
}

/**
 * Handle refresh token
 *
 * Implements token family tracking (S3):
 * - Each login creates a new "family" of tokens (family_id)
 * - On refresh, the old token is marked as revoked and a new one is created in the same family
 * - If a revoked token is presented again → the entire family is invalidated (potential theft)
 * - ...unless it comes back within {@link REFRESH_TOKEN_REUSE_GRACE_SECONDS} of its
 *   rotation and its successor is still unused: then the family's current token
 *   is returned (racing requests, a lost response; audit 015 O69)
 *
 * The revoke is conditional (`is_revoked: false` in the `where`), so of two
 * requests racing with the same token exactly one rotates it; the other one
 * drops the successor it stored and takes the grace path. Before, both rotated
 * and the family forked into two live tokens.
 *
 * With `userSession` on the account's client the device's session follows its token (audit 015
 * N2): each refresh slides the session's `expires_at`, a token without a session
 * gets one, and a token whose session has ended no longer refreshes.
 *
 * A token without a row whose account no longer exists resolves with
 * `code: 'account_deleted'` (see {@link isTokenOfDeletedAccount}).
 *
 * Database contexts: the presented token is read by its value
 * (`forRefreshToken`), which shows that one row and nothing else. The row names
 * the account, and every step after it - the account row included - runs as
 * that account (`forUser`). The token read cannot join the account row: the
 * token context does not see it.
 *
 * Error classification: this handler intentionally does **not** wrap the body in
 * a try/catch. Auth-level failures (validation, missing/revoked/expired token)
 * resolve with `{ success: false, error }` and the route maps them to 401 -
 * client classifies as definitive expiry → session-expired banner. Infrastructure
 * failures (Prisma cold-start, DB connection drop, JWT signing error) propagate
 * up to the route's outer try/catch which returns 500 - client classifies as
 * transient (`TransientRefreshError`) and stays in offline mode without flashing
 * the banner. See `docs/development/planning/session-expiry-server-rebuild-resilience.md`.
 */
export async function handleRefreshToken(
  data: unknown,
  options: HandlerOptions
): Promise<RefreshTokenResult> {
  // Validate input - definitive auth failure (Zod rejects malformed body).
  const validationResult = schemas.RefreshTokenRequestSchema.safeParse(data);
  if (!validationResult.success) {
    return {
      success: false,
      error: 'Invalid refresh token data'
    };
  }

  const { refresh_token: refreshToken } = validationResult.data;
  const { db } = options;
  const generateTokensFn = options.generateTokens || generateJwtTokens;
  const invalid: RefreshTokenResult = {
    success: false,
    error: 'Invalid or expired refresh token'
  };

  // Find the refresh token by its value.
  // Prisma errors here (cold-start pool, ECONNREFUSED, etc.) propagate.
  const storedToken = await db.forRefreshToken(refreshToken).refreshToken.findUnique({
    where: { token: refreshToken }
  });

  if (!storedToken) {
    if (await isTokenOfDeletedAccount(db, refreshToken)) {
      return { success: false, error: 'Account deleted', code: 'account_deleted' };
    }
    return invalid;
  }

  // The token names its account: the account row (for the response) and every
  // write below belong to it.
  const userDb = db.forUser(storedToken.user_id);
  const user = await userDb.user.findUnique({ where: { id: storedToken.user_id } });
  if (!user) {
    // Deleting an account takes its tokens with it, so a token row without an
    // account means the account went between the two reads.
    return { success: false, error: 'Account deleted', code: 'account_deleted' };
  }

  // TOKEN REUSE DETECTION: a revoked token was rotated before. Shortly after the
  // rotation that is a retry or a race (grace window); later it means someone
  // is replaying a stolen token → invalidate the entire family.
  if (storedToken.is_revoked) {
    const current = await findGraceSuccessor(userDb, storedToken);
    if (current) return reissueCurrentToken(options, storedToken, user, current);
    return revokeFamilyOnReuse(userDb, storedToken);
  }

  // Check expiry
  if (storedToken.expires_at < new Date()) return invalid;

  const expiresAt = refreshTokenExpiryDate();

  // Slide the device's session with its token, so a device in use never drops
  // out of the sessions list (audit 015 N2). Revoking a session deletes its
  // tokens; a token that survived its session anyway must not refresh.
  if (userDb.userSession && storedToken.session_id) {
    const slid = await userDb.userSession.updateMany({
      where: { id: storedToken.session_id, user_id: storedToken.user_id, is_active: true },
      data: { expires_at: expiresAt }
    });
    if (slid.count === 0) {
      logger.warn(
        `Refresh token of an ended session presented; revoking its family: ${storedToken.family_id}`
      );
      await userDb.refreshToken.deleteMany({ where: { family_id: storedToken.family_id } });
      return invalid;
    }
  }

  // Generate new tokens. JWT signing errors propagate as 5xx.
  const { accessToken: newAccessToken, refreshToken: newRefreshToken } = await generateTokensFn(
    storedToken.user_id
  );

  // Rotate: store the successor in the same family first, then revoke the
  // presented token only if it is still unrevoked (kept, not deleted - needed
  // for reuse detection). Failures propagate as 5xx: the client keeps its token
  // and retries, instead of the family forking.
  await userDb.refreshToken.create({
    data: {
      token: newRefreshToken,
      user_id: storedToken.user_id,
      family_id: storedToken.family_id,
      expires_at: expiresAt,
      session_id: storedToken.session_id ?? undefined
    }
  });

  const revoked = await userDb.refreshToken.updateMany({
    where: { id: storedToken.id, is_revoked: false },
    data: { is_revoked: true }
  });
  if (revoked.count === 0) {
    // Another request rotated this token between our read and this update. Its
    // successor is the family's token now; ours goes.
    await userDb.refreshToken.deleteMany({ where: { token: newRefreshToken } });
    const current = await findGraceSuccessor(userDb, storedToken);
    if (current) return reissueCurrentToken(options, storedToken, user, current);
    return revokeFamilyOnReuse(userDb, storedToken);
  }

  // A token issued without a session (registration and password change before
  // audit 015, or one whose session row was cleaned up) gets one now, so the
  // device shows in the list and can be revoked on its own. Best-effort: the
  // refresh itself already succeeded.
  let sessionId: string | undefined = storedToken.session_id ?? undefined;
  if (userDb.userSession && !sessionId) {
    try {
      sessionId = await startDeviceSession(
        { refreshToken: userDb.refreshToken, userSession: userDb.userSession },
        storedToken.user_id,
        newRefreshToken
      );
    } catch (sessionError: unknown) {
      logger.warn('Failed to start a session for a refresh token without one:', sessionError);
    }
  }

  logger.info(`Token refreshed for user: ${user.username}`);

  // Cleanup: delete expired revoked tokens to prevent table bloat (non-blocking)
  userDb.refreshToken
    .deleteMany({
      where: {
        user_id: storedToken.user_id,
        is_revoked: true,
        expires_at: { lt: new Date() }
      }
    })
    .catch((err: unknown) => logger.debug('Revoked token cleanup failed:', err));

  return refreshSuccess(user, newAccessToken, newRefreshToken, sessionId);
}

