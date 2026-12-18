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
  currentPathname: () => window.location.pathname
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
