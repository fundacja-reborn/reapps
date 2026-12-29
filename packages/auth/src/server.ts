/**
 * @reborn/auth/server - Server-only exports for Reborn Apps
 *
 * This module contains exports that depend on Node.js APIs (e.g. crypto.createHmac)
 * and must NOT be imported in client/browser code.
 *
 * Import path: `@reborn/auth/server`
 */

// JWT utilities (isomorphic but only used server-side)
export {
  generateTokens,
  verifyToken,
  generateSingleUseToken,
  verifySingleUseToken,
  consumeSingleUseToken,
  extractTokenFromHeader,
  getTokenConfig,
  blacklistAccessToken,
  TWO_FACTOR_CHALLENGE_PURPOSE,
  TWO_FACTOR_CHALLENGE_TTL_MINUTES
} from './utils/jwt';
export type { TokenPair, TokenPayload } from './utils/jwt';

// Refresh-token lifetime - single source of truth for session longevity.
// Used by route handlers to set cookie `maxAge` and DB `expires_at` consistently.
export {
  REFRESH_TOKEN_TTL_DAYS,
  REFRESH_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_TIMESPAN,
  REFRESH_TOKEN_REUSE_GRACE_SECONDS,
  refreshTokenExpiryDate
} from './config/token-ttl';

// Token blacklist utilities (server-side only)
export { isTokenBlacklisted, getBlacklistSize, clearBlacklist } from './utils/tokenBlacklist';

// API handlers (server-side request handlers)
export {
  handleRegister,
  handleLogin,
  handleLogout,
  handleSession,
  handleRefreshToken,
  endDeviceSession,
  createDefaultHandlerOptions
} from './api/handlers';
export type {
  ApiResponse,
  AuthDb,
  AuthUserDb,
  HandlerOptions,
  LogoutDevice,
  LogoutResult,
  RefreshTokenResult
} from './api/handlers';

// Device sessions (UserSession): the rows behind Settings -> Sessions
export {
  startDeviceSession,
  findDeviceSession,
  activeSessionsWhere,
  staleSessionsWhere
} from './api/device-sessions';
export type { DeviceSessionDb, DeviceRef } from './api/device-sessions';

// Second factor (TOTP or recovery code): the one check behind login 2FA,
// turning 2FA off, deleting the account and replacing the recovery codes
export {
  verifySecondFactor,
  requireSecondFactor,
  readSecondFactorCode,
  verifyTotpCode,
  generateRecoveryCode,
  hashRecoveryCode,
  RECOVERY_CODE_COUNT,
  SECOND_FACTOR_CODE_MAX_LENGTH,
  createTotpSetup,
  TOTP_ISSUER,
  summarizeRecoveryCodes,
  recoveryCodesNeedSecondFactor,
  replaceRecoveryCodes,
  RecoveryCodesBusyError,
  FIRST_RECOVERY_CODES_WINDOW_MS
} from './api/second-factor';
export type {
  TotpSetup,
  RecoveryCodesTx,
  SecondFactorDb,
  SecondFactorInput,
  SecondFactorLockout,
  SecondFactorMethod,
  SecondFactorRejection,
  SecondFactorResult
} from './api/second-factor';

// E2E handlers
export { handleE2ERegister } from './api/e2eHandlers';

// E2E synced user settings handlers
export {
  handleGetSettings,
  handleUpdateSettings,
  SCOPE_SHARED
} from './api/settings-handlers';
export type {
  AppScope,
  SettingsScope,
  SettingsBundleRow,
  SettingsGetResponse,
  SettingsDbClient,
  SettingsHandlerResult
} from './api/settings-handlers';

// PoW (Proof-of-Work) - server-side (uses Node.js crypto.createHmac)
export {
  generatePowChallenge,
  signChallenge,
  verifySignedChallenge,
  verifyPowSolution
} from './utils/pow';
export type { PowChallenge, SignedPowChallenge } from './utils/pow';

// Middleware (server-side request processing)
export {
  createAuthMiddleware,
  createCorsMiddleware,
  createRateLimitMiddleware,
  combineMiddleware,
  MemoryRateLimitStore
} from './middleware/authMiddleware';
export type {
  ApiRequest,
  ApiResponse as ApiMiddlewareResponse,
  ApiContext,
  AuthMiddlewareOptions,
  CorsOptions,
  RateLimitOptions,
  RateLimitStore
} from './middleware/authMiddleware';

// Native-shell signaling: gate for the body-token branch of token-issuing
// endpoints (same pure module as the client barrel exports).
export {
  NATIVE_CLIENT_HEADER,
  NATIVE_CLIENT_VALUE,
  NATIVE_SESSION_HEADER,
  isNativeClient
} from './utils/native-client';
