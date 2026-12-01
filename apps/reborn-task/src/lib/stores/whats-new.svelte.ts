/**
 * Shared state for the global "What's new" dialog mounted once in the root
 * layout: whether it is open, and whether unseen release notes are waiting
 * behind the unread dot (avatar, avatar-menu item, Settings row). A tiny rune
 * store so the post-update check, the avatar menu and the Settings row all
 * drive the same dialog instance from anywhere in the app.
 *
 * Opening the dialog by any route counts as "seen": the root layout watches
 * `open` and calls `markWhatsNewSeen` (whats-new.service), which moves the
 * baseline and clears `unread`.
 */
export const whatsNew = $state<{ open: boolean; unread: boolean }>({ open: false, unread: false });

export function openWhatsNew(): void {
  whatsNew.open = true;
}
