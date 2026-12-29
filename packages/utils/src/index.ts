// Logger utilities
export * from './logger';

// Date utilities
export * from './date';

// Validation utilities
export * from './validation';

// Constants
export * from './constants';

// User-Agent utilities
export * from './user-agent';

// Search query parser/evaluator (Tier 1 operator search)
export * from './search-query';

// Text matching shared by every search surface
export * from './search-text';

// DOM helpers (browser only)
export * from './dom';

// Safari on iOS: no zoom into a focused small-font field
export * from './focus-zoom';

// A promise that gives up when its abort signal fires
export * from './abort';

// The second factor as text: answer codes and the shape of a code
export * from './second-factor-code';
export * from './recovery-codes';

// Re-export commonly used functions for convenience
export { createLogger, LoggerGlobal, LOG_LEVELS } from './logger';
export {
  formatDate,
  formatDateForDisplay,
  formatDateWithSetting,
  SETTINGS_DATE_FORMATS,
  SETTINGS_DATE_FORMAT_OPTIONS,
  toUTC,
  toLocal,
  DATE_FORMATS,
  type DateFormat,
  type SettingsDateFormat
} from './date';
export {
  validatePassword,
  validateEmail,
  sanitizeInput,
  PASSWORD_REQUIREMENTS
} from './validation';

// Rules of a backup import, shared by re/notes and re/task
export * from './backup-import';
