/**
 * A share link that arrives from outside the app (App Link / Universal Link,
 * wired in the root layout): the one navigation of it, and the flag the
 * redirects to the login and lock screens wait on.
 *
 * Why the link needs more than a plain `goto`: `createShareLinkOpener` in
 * `@reborn/platform`.
 */
import { createShareLinkOpener } from '@reborn/platform';
import { goto } from '$lib/utils/navigation';

const opener = createShareLinkOpener({
  navigate: (route) => goto(route),
  currentPathname: () => window.location.pathname,
  // Only a phone app is started by a link. Until it knows whether one
  // started it, a link counts as on its way (launchLinkFrom below).
  awaitsLaunchLink: __REBORN_NATIVE__ && !__REBORN_DESKTOP__
});

/**
 * Open the in-app route of a share link (`shareDeepLinkToRoute`). The route
 * carries the share key in its fragment: never log it.
 */
export const openShareLink = opener.open;

/**
 * True while that link is on its way to the screen. A redirect to a login or
 * lock screen issued meanwhile would replace the link's navigation, so the
 * guards lock as usual and leave the navigation for later.
 */
export const shareLinkOpening = opener.opening;

/**
 * Cold start of a phone app: `shareLinkOpening` is true from the first moment,
 * until the promise given here settles. The root layout passes
 * `platform.deepLinks.launchLinkDelivered()`, which settles once the link that
 * started the app, if any, went to `openShareLink`. Without it the lock screen
 * was on screen, with the system unlock prompt up, before the app had asked
 * for that link, and the share opened under the prompt.
 */
export const launchLinkFrom = opener.launchLinkFrom;

/**
 * Resolves once no share link is on its way. The App Lock screen waits for it
 * before it calls the system unlock prompt on its own.
 */
export const shareLinkIdle = opener.idle;
