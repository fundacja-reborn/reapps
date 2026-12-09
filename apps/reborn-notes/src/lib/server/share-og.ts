// Server-side OG / meta strings for the public share page (/s/<slug>).
//
// Lives here (not in @reborn/i18n) because:
//   - hooks.server.ts injects these via transformPageChunk, before any
//     client-side JS runs. svelte-i18n is async and client-only.
//   - The strings are never rendered by the in-app UI, so they don't need
//     to flow through the normal $t() pipeline.
//
// Typed `Record<SupportedLocale, ...>`: adding a locale to SUPPORTED_LOCALES
// (@reborn/i18n/config) fails svelte-check until its strings exist here.
// Strings match the wording of share.view.password_intro in the matching
// notes/<locale>.json (same "End-to-end encrypted snapshot of a note ..." voice)
// so unfurl previews and the in-app gate read consistently.

import type { SupportedLocale } from '@reborn/i18n/config';

type ShareOgStrings = {
  title: string;
  description: string;
};

const STRINGS: Record<SupportedLocale, ShareOgStrings> = {
  en: {
    title: 'Shared note - re/notes',
    description: 'End-to-end encrypted snapshot of a note shared with you.'
  },
  pl: {
    title: 'Udostępniona notatka - re/notes',
    description: 'Udostępniony dla Ciebie snapshot notatki zaszyfrowany end-to-end.'
  },
  de: {
    title: 'Geteilte Notiz - re/notes',
    description: 'Ein Ende-zu-Ende-verschlüsselter Snapshot einer Notiz, der mit dir geteilt wurde.'
  },
  fr: {
    title: 'Note partagée - re/notes',
    description: "Un instantané chiffré de bout en bout d'une note partagée avec vous."
  },
  es: {
    title: 'Nota compartida - re/notes',
    description: 'Una instantánea cifrada de extremo a extremo de una nota compartida contigo.'
  },
  ar: {
    title: 'ملاحظة مُشارَكة - re/notes',
    description: 'لقطة من ملاحظة، مشفّرة تمامًا بين الطرفين، تمت مشاركتها معك.'
  }
};

export function getShareOgStrings(locale: SupportedLocale): ShareOgStrings {
  return STRINGS[locale];
}

/** Escapes a value for a double-quoted HTML attribute. */
export function escAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type ShareMetaInput = {
  locale: SupportedLocale;
  /** Full URL of the share page (origin + pathname, no fragment). */
  pageUrl: string;
  /** Absolute URL of the preview image. */
  ogImage: string;
};

const APP_TITLE_TAG = '<title>re/notes</title>';

/**
 * Swaps the static `<title>` from app.html for the share title and appends
 * the description / Open Graph / Twitter tags, so unfurlers see a coherent card.
 *
 * The replacement is passed as a function: a replacement string would read
 * `$'`, `$&` and the like in the share URL as String.replace patterns and
 * splice parts of the document into the head.
 */
export function injectShareMeta(html: string, { locale, pageUrl, ogImage }: ShareMetaInput): string {
  const og = getShareOgStrings(locale);
  const title = escAttr(og.title);
  const description = escAttr(og.description);
  const tags = [
    `<meta name="description" content="${description}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:url" content="${escAttr(pageUrl)}" />`,
    `<meta property="og:image" content="${escAttr(ogImage)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`
  ].join('\n\t\t');
  const head = `<title>${title}</title>\n\t\t${tags}`;
  return html.replace(APP_TITLE_TAG, () => head);
}
