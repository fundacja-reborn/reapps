/**
 * @reborn/i18n - Internationalization package for Reborn apps
 * 
 * This package provides a unified i18n solution for all Reborn applications,
 * supporting multiple languages and modular translations.
 */

// Core setup and configuration
export { 
  setupI18n, 
  isI18nInitialized,
  getAvailableLocales,
  changeLocale,
  locale,
  locales,
  loading,
  waitLocale,
  isLoading
} from './setup';

// Stores and utilities
export { t, json, formatDate, formatNumber, formatCurrency } from './stores';

// Configuration
export { 
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  LOCALE_NAMES,
  BETA_LOCALES,
  localeLabel,
  TRANSLATION_MODULES,
  LOCALE_STORAGE_KEY,
  getBrowserLocale,
  saveLocalePreference,
  isSupportedLocale,
  resolveLocale,
  intlLocale,
  // First day of the week (issue #493)
  WEEK_START_PREFERENCES,
  LOCALE_WEEK_START,
  isWeekStartPreference,
  resolveWeekStart,
  weekdayName,
  // Time of day following the 12h/24h setting (issues #376, #581)
  hourCycleFor,
  formatDateTime,
  formatTimeOfDay,
  // Hijri date next to the Gregorian one (issue #583)
  HIJRI_DATE_PREFERENCES,
  isHijriDatePreference,
  formatHijriDate,
  type SupportedLocale,
  type TranslationModule,
  type WeekStartDay,
  type WeekStartPreference,
  type HijriAdjustment,
  type HijriDatePreference
} from './config';

// Text direction (LTR / RTL). The pure mapping is also published as the
// `@reborn/i18n/direction` subpath for server code (hooks.server.ts).
export {
  getTextDirection,
  detectTextDirection,
  containsRtlText,
  isolateInDirection,
  isolateLeftToRight,
  isTextDirection,
  inlineSide,
  RTL_LANGUAGES,
  type TextDirection
} from './direction';
export {
  textDirection,
  applyDocumentLocale,
  readDirectionOverride,
  DIRECTION_OVERRIDE_PARAM,
  DIRECTION_OVERRIDE_STORAGE_KEY
} from './document-direction';

// Re-export types from setup
export type { I18nOptions } from './setup';

// Release notes ("What's new") - curated, user-facing release history
export {
  RELEASE_NOTES,
  UPCOMING,
  compareVersions,
  getLatestReleaseVersion,
  summarizeUnseenReleaseNotes,
  selectReleases,
  selectUpcoming
} from './release-notes';
export { getReleaseNotes, getUpcoming } from './release-notes-api';
export type {
  ReleaseApp,
  ReleasePlatform,
  ReleaseCategory,
  ReleaseItem,
  ReleaseEntry,
  ReleaseNotesText,
  ReleaseFilter,
  UnseenReleaseNotesSummary,
  LocalizedReleaseItem,
  LocalizedRelease,
  UpcomingItem,
  LocalizedUpcomingItem
} from './release-notes';
