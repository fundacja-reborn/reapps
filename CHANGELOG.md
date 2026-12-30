## 0.68.0 (2026-12-30)

### 🚀 Features

- **auth:** make recovery codes part of two-factor settings ([#855](https://github.com/fundacja-reborn/reapps/pull/855), [#854](https://github.com/fundacja-reborn/reapps/issues/854))
- **backup:** show folder paths and name a missing folder on android ([#849](https://github.com/fundacja-reborn/reapps/pull/849))
- **notes:** suggest search operators in the search box ([#843](https://github.com/fundacja-reborn/reapps/pull/843))
- **task:** automatic encrypted backup in the native apps ([#845](https://github.com/fundacja-reborn/reapps/pull/845))
- **task:** group the task list by due horizon ([#853](https://github.com/fundacja-reborn/reapps/pull/853))

### 🩹 Fixes

- **backup:** release the previous backup folder when it changes ([#847](https://github.com/fundacja-reborn/reapps/pull/847))
- **backup:** mention the recovery phrase in the import prompt ([#848](https://github.com/fundacja-reborn/reapps/pull/848))
- **backup:** count duplicates in a same-account restore preview ([#852](https://github.com/fundacja-reborn/reapps/pull/852), [#850](https://github.com/fundacja-reborn/reapps/issues/850), [#851](https://github.com/fundacja-reborn/reapps/issues/851))
- **deps:** update prisma to 7.10.1 and close the tar alerts ([#858](https://github.com/fundacja-reborn/reapps/pull/858), [#323](https://github.com/fundacja-reborn/reapps/issues/323), [#324](https://github.com/fundacja-reborn/reapps/issues/324), [#841](https://github.com/fundacja-reborn/reapps/issues/841), [#799](https://github.com/fundacja-reborn/reapps/issues/799), [#802](https://github.com/fundacja-reborn/reapps/issues/802), [#800](https://github.com/fundacja-reborn/reapps/issues/800), [#801](https://github.com/fundacja-reborn/reapps/issues/801))
- **notes:** restore a backup without duplicates ([#850](https://github.com/fundacja-reborn/reapps/pull/850))
- **notes,task:** name no feature in the account prompt of a locked settings row ([#857](https://github.com/fundacja-reborn/reapps/pull/857))
- **search:** make operators behave as the reference describes ([#842](https://github.com/fundacja-reborn/reapps/pull/842))
- **task:** show due dates without a time on their own day ([#844](https://github.com/fundacja-reborn/reapps/pull/844))
- **task:** stop a start-up sync from running before local-only mode is restored ([#846](https://github.com/fundacja-reborn/reapps/pull/846))
- **task:** restore a backup without duplicates ([#851](https://github.com/fundacja-reborn/reapps/pull/851))
- **ui:** stop Settings getting a second scrollbar ([#840](https://github.com/fundacja-reborn/reapps/pull/840))

## 0.67.5 (2026-12-27)

### 🩹 Fixes

- **notes:** restore the space before the relative expiry of a share ([#837](https://github.com/fundacja-reborn/reapps/pull/837))
- **task:** stop the sync retry message staying on screen ([#834](https://github.com/fundacja-reborn/reapps/pull/834))
- **task:** say "Verify" on the sign-in code step ([#835](https://github.com/fundacja-reborn/reapps/pull/835))
- **ui:** stop the sign-in page repeating an old sign-out message ([#836](https://github.com/fundacja-reborn/reapps/pull/836))

## 0.67.4 (2026-12-26)

### 🩹 Fixes

- **task:** drop lists deleted on another device ([#831](https://github.com/fundacja-reborn/reapps/pull/831))
- **task:** send failed operations again on the next sync ([#832](https://github.com/fundacja-reborn/reapps/pull/832))

## 0.67.3 (2026-12-26)

### 🩹 Fixes

- **task:** clear local data before the session on sign-in ([#827](https://github.com/fundacja-reborn/reapps/pull/827))
- **task:** let the icon rail scroll when it cannot fit ([#828](https://github.com/fundacja-reborn/reapps/pull/828))
- **task:** push a new or deleted list right away ([#829](https://github.com/fundacja-reborn/reapps/pull/829))

## 0.67.2 (2026-12-26)

### 🩹 Fixes

- **task:** session banner layout and first-sync empty states ([#825](https://github.com/fundacja-reborn/reapps/pull/825))

## 0.67.1 (2026-12-26)

### 🩹 Fixes

- **docker:** start with a production override written before v0.67.0 ([#822](https://github.com/fundacja-reborn/reapps/pull/822))

## 0.67.0 (2026-12-26)

### 🚀 Features

- **auth:** handle account deletion across devices and apps ([#809](https://github.com/fundacja-reborn/reapps/pull/809))
- **auth:** require a 2FA code to turn 2FA off and delete the account ([#811](https://github.com/fundacja-reborn/reapps/pull/811))

### 🩹 Fixes

- **deps:** clear the 2026-12-25 audit advisories ([#808](https://github.com/fundacja-reborn/reapps/pull/808))
- **deps:** update dependencies, Node 24.24.0 and Capacitor 8.7.2 ([#818](https://github.com/fundacja-reborn/reapps/pull/818), [#799](https://github.com/fundacja-reborn/reapps/issues/799), [#800](https://github.com/fundacja-reborn/reapps/issues/800), [#801](https://github.com/fundacja-reborn/reapps/issues/801), [#802](https://github.com/fundacja-reborn/reapps/issues/802))
- **desktop:** export Capacitor from the desktop stub ([#798](https://github.com/fundacja-reborn/reapps/pull/798))
- **task:** sign out fully after account deletion and password change ([#807](https://github.com/fundacja-reborn/reapps/pull/807))
- **task:** keep local-only mode across a page reload ([#810](https://github.com/fundacja-reborn/reapps/pull/810))
- **task:** keep the task list on screen while the app starts and syncs ([#817](https://github.com/fundacja-reborn/reapps/pull/817))
- **task:** first-sync empty state and subtask field focus ([#819](https://github.com/fundacja-reborn/reapps/pull/819), [#817](https://github.com/fundacja-reborn/reapps/issues/817), [#818](https://github.com/fundacja-reborn/reapps/issues/818))

## 0.66.5 (2026-12-18)

### 🩹 Fixes

- **native:** open a launch share link before the unlock prompt ([#794](https://github.com/fundacja-reborn/reapps/pull/794), [#787](https://github.com/fundacja-reborn/reapps/issues/787))

## 0.66.4 (2026-12-18)

### 🩹 Fixes

- **deps:** update dependency vite to v8.1.7 [security] ([#785](https://github.com/fundacja-reborn/reapps/pull/785))
- **native:** keep a share link from losing to the lock screen ([#787](https://github.com/fundacja-reborn/reapps/pull/787))
- **native:** hide app content in the background with App Lock on ([#789](https://github.com/fundacja-reborn/reapps/pull/789))
- **native:** hide the Android recents preview with App Lock on ([#790](https://github.com/fundacja-reborn/reapps/pull/790), [#789](https://github.com/fundacja-reborn/reapps/issues/789))
- **notes:** open a share link that starts the native app ([#786](https://github.com/fundacja-reborn/reapps/pull/786))

## 0.66.3 (2026-12-13)

### 🩹 Fixes

- **notes:** open long notes with a status line and a windowed lexer ([#777](https://github.com/fundacja-reborn/reapps/pull/777))

## 0.66.2 (2026-12-13)

### 🩹 Fixes

- **notes:** open and render long notes without blocking the page ([#772](https://github.com/fundacja-reborn/reapps/pull/772))

## 0.66.1 (2026-12-13)

### 🩹 Fixes

- **notes:** keep each note's text in that note when switching notes ([#768](https://github.com/fundacja-reborn/reapps/pull/768))
- **notes:** no more versions without changes in note history ([#769](https://github.com/fundacja-reborn/reapps/pull/769), [#521](https://github.com/fundacja-reborn/reapps/issues/521))

## 0.66.0 (2026-12-12)

### 🚀 Features

- **notes:** keep folder-synced notes safe to edit ([#764](https://github.com/fundacja-reborn/reapps/pull/764))

### 🩹 Fixes

- **notes:** an unreadable note no longer stalls the sync watermark ([#763](https://github.com/fundacja-reborn/reapps/pull/763))

## 0.65.2 (2026-12-09)

### 🩹 Fixes

- **auth:** never adopt another account when signing in again ([#758](https://github.com/fundacja-reborn/reapps/pull/758))
- **notes:** phone side panels clear the gesture bar, reminder icon ([#760](https://github.com/fundacja-reborn/reapps/pull/760), [#669](https://github.com/fundacja-reborn/reapps/issues/669))
- **ui:** translate default dialog buttons and screen-reader labels ([#759](https://github.com/fundacja-reborn/reapps/pull/759))

## 0.65.1 (2026-12-09)

### 🩹 Fixes

- **auth:** let a device find its own session in the sessions list ([#756](https://github.com/fundacja-reborn/reapps/pull/756))

## 0.65.0 (2026-12-09)

### 🚀 Features

- **notes,task:** link the open source licenses from settings ([#754](https://github.com/fundacja-reborn/reapps/pull/754))

### 🩹 Fixes

- **auth:** keep device sessions in step with their refresh tokens ([#747](https://github.com/fundacja-reborn/reapps/pull/747))
- **desktop:** keep API redirects in scope and make confirm() fail closed ([#750](https://github.com/fundacja-reborn/reapps/pull/750))
- **notes:** keep the pinned panel header below the status bar ([#744](https://github.com/fundacja-reborn/reapps/pull/744))
- **notes:** render a tag color only when it is a #rrggbb value ([#749](https://github.com/fundacja-reborn/reapps/pull/749))
- **security:** harden share links, push, SW cache and 2FA handoff ([#753](https://github.com/fundacja-reborn/reapps/pull/753))
- **ui:** keep side panels below the status bar in the apps ([#740](https://github.com/fundacja-reborn/reapps/pull/740))

## 0.64.0 (2026-12-08)

### 🚀 Features

- **notes:** pin the linked notes panel beside the editor ([#729](https://github.com/fundacja-reborn/reapps/pull/729))
- **platform:** harden the native update gate against the server ([#722](https://github.com/fundacja-reborn/reapps/pull/722), [#695](https://github.com/fundacja-reborn/reapps/issues/695))

### 🩹 Fixes

- **native:** hide the "sync paused" banner in local mode ([#724](https://github.com/fundacja-reborn/reapps/pull/724))
- **native:** clear shown reminders and exported files on sign-out ([#734](https://github.com/fundacja-reborn/reapps/pull/734))
- **notes:** gate raw HTML images and check shared saves ([#731](https://github.com/fundacja-reborn/reapps/pull/731))
- **notes,task:** stop Safari on iPhone from zooming the apps in ([#736](https://github.com/fundacja-reborn/reapps/pull/736))
- **platform:** time limit and retry pacing for the native update check ([#723](https://github.com/fundacja-reborn/reapps/pull/723), [#722](https://github.com/fundacja-reborn/reapps/issues/722))
- **task:** What's new by platform, Mac version 1.1.0 ([#720](https://github.com/fundacja-reborn/reapps/pull/720))
- **task:** limit push endpoints to push services and bound delivery ([#730](https://github.com/fundacja-reborn/reapps/pull/730))
- **task:** open the due date picker on iPhone ([#735](https://github.com/fundacja-reborn/reapps/pull/735))

## 0.63.0 (2026-12-05)

### 🚀 Features

- **task:** plan task reminders on the Mac ([#706](https://github.com/fundacja-reborn/reapps/pull/706))
- **task:** open a task added from the main panel ([#708](https://github.com/fundacja-reborn/reapps/pull/708))
- **task:** keep a task added from the field next to the field ([#713](https://github.com/fundacja-reborn/reapps/pull/713))

### 🩹 Fixes

- **deps:** update dependency minimatch to v11.0.10 [security] ([#711](https://github.com/fundacja-reborn/reapps/pull/711))
- **notes:** selection edges and stray selections on click ([#714](https://github.com/fundacja-reborn/reapps/pull/714), [#539](https://github.com/fundacja-reborn/reapps/issues/539))
- **task:** sync settings in the native apps ([#707](https://github.com/fundacja-reborn/reapps/pull/707), [#253](https://github.com/fundacja-reborn/reapps/issues/253))
- **task:** open a task from a reminder when the app starts ([#709](https://github.com/fundacja-reborn/reapps/pull/709))
- **task:** return to the open view after deleting a task ([#710](https://github.com/fundacja-reborn/reapps/pull/710))
- **task:** stop web reminders after logout ([#712](https://github.com/fundacja-reborn/reapps/pull/712))
- **task:** let a task's time be removed on mobile ([#716](https://github.com/fundacja-reborn/reapps/pull/716))
- **ui:** readable colours on red and orange fills, guard theme tokens ([#715](https://github.com/fundacja-reborn/reapps/pull/715))

## 0.62.2 (2026-12-05)

### 🩹 Fixes

- **notes,task:** open shared links loaded directly in the browser ([#704](https://github.com/fundacja-reborn/reapps/pull/704), [#663](https://github.com/fundacja-reborn/reapps/issues/663), [#665](https://github.com/fundacja-reborn/reapps/issues/665))

## 0.62.1 (2026-12-04)

### 🩹 Fixes

- **deps:** ws override 8.23.1 for GHSA-37g9-w4hg-h9qr ([#692](https://github.com/fundacja-reborn/reapps/pull/692))
- **deps:** tar override 8.0.4 for the 2026-12 node-tar advisories ([#694](https://github.com/fundacja-reborn/reapps/pull/694))
- **deps:** bump dompurify to 3.5.1 for GHSA-hrxw-jjj6-2g2j ([#701](https://github.com/fundacja-reborn/reapps/pull/701))
- **native:** iOS Keychain on reinstall, time field and subtask boxes ([#693](https://github.com/fundacja-reborn/reapps/pull/693))
- **native:** accept only store links in the update gate ([#695](https://github.com/fundacja-reborn/reapps/pull/695))
- **task:** deactivate push subscriptions bound to another VAPID key ([#700](https://github.com/fundacja-reborn/reapps/pull/700))

## 0.62.0 (2026-12-01)

### 🚀 Features

- **whats-new:** open the dialog only for highlighted updates ([#679](https://github.com/fundacja-reborn/reapps/pull/679))

### 🩹 Fixes

- **deps:** pin cross-spawn to 7.1.2 for GHSA-ghv9-86vm-4v8m ([#680](https://github.com/fundacja-reborn/reapps/pull/680))
- **deps:** override glob 14.0.7 and minimatch 11.0.9 for three GHSAs ([#688](https://github.com/fundacja-reborn/reapps/pull/688))
- **notes:** no empty gap under the table of contents in Preview ([#682](https://github.com/fundacja-reborn/reapps/pull/682), [#557](https://github.com/fundacja-reborn/reapps/issues/557))
- **notes:** first tap on a code block in Firefox puts the caret on the tapped character ([#685](https://github.com/fundacja-reborn/reapps/pull/685), [#676](https://github.com/fundacja-reborn/reapps/issues/676))
- **notes:** keep the tapped code line in view when a block above folds ([#687](https://github.com/fundacja-reborn/reapps/pull/687), [#675](https://github.com/fundacja-reborn/reapps/issues/675), [#676](https://github.com/fundacja-reborn/reapps/issues/676))
- **sync:** show offline within seconds when the network only looks connected ([#686](https://github.com/fundacja-reborn/reapps/pull/686))
- **task:** send a reminder at once when its time passed before the save ([#683](https://github.com/fundacja-reborn/reapps/pull/683))
- **task:** propose the next full hour for today in the time picker ([#684](https://github.com/fundacja-reborn/reapps/pull/684))

## 0.61.1 (2026-11-30)

### 🩹 Fixes

- **notes:** code block clicks and focus scroll in the editor ([#675](https://github.com/fundacja-reborn/reapps/pull/675))
- **notes:** put the caret on the tapped character of a code block ([#676](https://github.com/fundacja-reborn/reapps/pull/676), [#675](https://github.com/fundacja-reborn/reapps/issues/675))

## 0.61.0 (2026-11-28)

### 🚀 Features

- **task:** show the native app, frontend and backend versions in settings ([#673](https://github.com/fundacja-reborn/reapps/pull/673))

### 🩹 Fixes

- **task:** read sync answers in the Android app and stop duplicate default lists ([#671](https://github.com/fundacja-reborn/reapps/pull/671))

## 0.60.0 (2026-11-28)

### 🚀 Features

- **i18n:** take Arabic out of beta ([#666](https://github.com/fundacja-reborn/reapps/pull/666))
- **notes:** save a shared note to my notes in the native apps ([#664](https://github.com/fundacja-reborn/reapps/pull/664))
- **task:** save a shared task to my tasks in the native apps ([#665](https://github.com/fundacja-reborn/reapps/pull/665), [#664](https://github.com/fundacja-reborn/reapps/issues/664))
- **task:** reminders and App Lock in the native apps ([#669](https://github.com/fundacja-reborn/reapps/pull/669))

### 🩹 Fixes

- **notes:** adopt the iOS scene lifecycle required by Xcode 27 ([#658](https://github.com/fundacja-reborn/reapps/pull/658))
- **notes:** add a way out of the shared-note view in the native apps ([#663](https://github.com/fundacja-reborn/reapps/pull/663))
- **notes:** keep a paragraph plain while a list is started under it ([#667](https://github.com/fundacja-reborn/reapps/pull/667))
- **task:** due date spacing and date-only due dates in shares ([#660](https://github.com/fundacja-reborn/reapps/pull/660))

## 0.59.2 (2026-11-25)

### 🩹 Fixes

- **auth:** log out only the current device ([#655](https://github.com/fundacja-reborn/reapps/pull/655))
- **notes:** show desktop folder paths from the real home folder ([#650](https://github.com/fundacja-reborn/reapps/pull/650))
- **notes:** use the system TLS in the desktop shell ([#653](https://github.com/fundacja-reborn/reapps/pull/653))

## 0.59.1 (2026-11-24)

### 🩹 Fixes

- **notes:** desktop sandbox fixes from the Mac App Store smoke test ([#647](https://github.com/fundacja-reborn/reapps/pull/647))
- **ui:** keep error toasts on screen until closed ([#648](https://github.com/fundacja-reborn/reapps/pull/648))

## 0.59.0 (2026-11-23)

### 🚀 Features

- **notes:** open the last note by default on wide screens ([#638](https://github.com/fundacja-reborn/reapps/pull/638), [#511](https://github.com/fundacja-reborn/reapps/issues/511))
- **notes:** show why automatic backup stopped, with a fix ([#643](https://github.com/fundacja-reborn/reapps/pull/643))
- **notes:** add 31 folder icons and keep Done in view in the picker ([#645](https://github.com/fundacja-reborn/reapps/pull/645), [#642](https://github.com/fundacja-reborn/reapps/issues/642))

### 🩹 Fixes

- **deps:** update patch-updates ([#641](https://github.com/fundacja-reborn/reapps/pull/641))

## 0.58.1 (2026-11-22)

### 🩹 Fixes

- **i18n:** add the missing backup password and required-field texts ([#631](https://github.com/fundacja-reborn/reapps/pull/631))
- **notes:** put language and date settings right under the theme ([#627](https://github.com/fundacja-reborn/reapps/pull/627))
- **notes:** skip non-Markdown and oversized files in the .md import ([#629](https://github.com/fundacja-reborn/reapps/pull/629))
- **notes:** repaint the find highlights when the query changes ([#630](https://github.com/fundacja-reborn/reapps/pull/630))
- **notes,task:** show form errors and blocked steps where users click ([#632](https://github.com/fundacja-reborn/reapps/pull/632), [#631](https://github.com/fundacja-reborn/reapps/issues/631))
- **notes,task:** translate the remaining server and hardcoded error texts ([#633](https://github.com/fundacja-reborn/reapps/pull/633), [#632](https://github.com/fundacja-reborn/reapps/issues/632))

## 0.58.0 (2026-11-21)

### 🚀 Features

- **auth:** allow dots in usernames ([#619](https://github.com/fundacja-reborn/reapps/pull/619))
- **notes:** add 23 folder icons ([#620](https://github.com/fundacja-reborn/reapps/pull/620), [#614](https://github.com/fundacja-reborn/reapps/issues/614))

## 0.57.1 (2026-11-21)

### 🩹 Fixes

- **notes:** keep heading buttons on the line of the last word ([#616](https://github.com/fundacja-reborn/reapps/pull/616))
- **notes:** keep heading buttons in the editor on the heading's line ([#617](https://github.com/fundacja-reborn/reapps/pull/617))

## 0.57.0 (2026-11-20)

### 🚀 Features

- **task:** add a floating new task button on phones ([#612](https://github.com/fundacja-reborn/reapps/pull/612))

## 0.56.2 (2026-11-20)

### 🩹 Fixes

- **i18n:** use the same Polish sync status wording in both apps ([#609](https://github.com/fundacja-reborn/reapps/pull/609))
- **notes:** keep "Select all" inside the note in preview ([#604](https://github.com/fundacja-reborn/reapps/pull/604), [#603](https://github.com/fundacja-reborn/reapps/issues/603))
- **notes:** make the floating new note button brand yellow ([#607](https://github.com/fundacja-reborn/reapps/pull/607))
- **task:** run the initial pull when the key is restored on a fast load ([#608](https://github.com/fundacja-reborn/reapps/pull/608))

## 0.56.1 (2026-11-20)

### 🩹 Fixes

- **deps:** pin effect past the Schema.TemplateLiteral ReDoS ([#596](https://github.com/fundacja-reborn/reapps/pull/596))
- **notes:** show the archive date before the time in Arabic ([#594](https://github.com/fundacja-reborn/reapps/pull/594), [#542](https://github.com/fundacja-reborn/reapps/issues/542))
- **notes:** follow the date format setting inside the note ([#598](https://github.com/fundacja-reborn/reapps/pull/598), [#542](https://github.com/fundacja-reborn/reapps/issues/542), [#595](https://github.com/fundacja-reborn/reapps/issues/595))
- **notes,task:** apply the date format setting to every shown date ([#599](https://github.com/fundacja-reborn/reapps/pull/599), [#598](https://github.com/fundacja-reborn/reapps/issues/598), [#595](https://github.com/fundacja-reborn/reapps/issues/595))

## 0.56.0 (2026-11-18)

### 🚀 Features

- **notes:** fold sections in the note preview too ([#590](https://github.com/fundacja-reborn/reapps/pull/590), [#587](https://github.com/fundacja-reborn/reapps/issues/587), [#582](https://github.com/fundacja-reborn/reapps/issues/582))
- **notes:** show the Hijri date on note cards ([#593](https://github.com/fundacja-reborn/reapps/pull/593), [#583](https://github.com/fundacja-reborn/reapps/issues/583))

### 🩹 Fixes

- **i18n:** apply the Arabic review of the v0.54.0 and v0.55.0 release notes ([#592](https://github.com/fundacja-reborn/reapps/pull/592), [#482](https://github.com/fundacja-reborn/reapps/issues/482))

## 0.55.0 (2026-11-18)

### 🚀 Features

- **notes:** add collapsible sections under headings ([#587](https://github.com/fundacja-reborn/reapps/pull/587), [#582](https://github.com/fundacja-reborn/reapps/issues/582))
- **notes:** show the Hijri date next to the date inside a note ([#588](https://github.com/fundacja-reborn/reapps/pull/588), [#583](https://github.com/fundacja-reborn/reapps/issues/583))

### 🩹 Fixes

- **i18n:** apply the Arabic review of the v0.53.1 release notes ([#586](https://github.com/fundacja-reborn/reapps/pull/586), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes,task:** apply the 12h/24h setting to every shown time ([#585](https://github.com/fundacja-reborn/reapps/pull/585), [#376](https://github.com/fundacja-reborn/reapps/issues/376), [#581](https://github.com/fundacja-reborn/reapps/issues/581))

## 0.54.0 (2026-11-17)

### 🚀 Features

- **notes,task:** add an opt-in app lock for the web and PWA ([#576](https://github.com/fundacja-reborn/reapps/pull/576), [#547](https://github.com/fundacja-reborn/reapps/issues/547))

### 🩹 Fixes

- **deps:** patch wave, node 24.22.3 and audit gate unblock ([#579](https://github.com/fundacja-reborn/reapps/pull/579), [#577](https://github.com/fundacja-reborn/reapps/issues/577), [#578](https://github.com/fundacja-reborn/reapps/issues/578), [#3](https://github.com/fundacja-reborn/reapps/issues/3))

## 0.53.1 (2026-11-15)

### 🩹 Fixes

- **deps:** update @sveltejs/kit to 2.70.4 and adapter-static to 3.0.11 ([#574](https://github.com/fundacja-reborn/reapps/pull/574), [#572](https://github.com/fundacja-reborn/reapps/issues/572), [#573](https://github.com/fundacja-reborn/reapps/issues/573))
- **i18n:** apply the translator's review of Arabic batch 8 ([#570](https://github.com/fundacja-reborn/reapps/pull/570), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** paint selection on a Latin word at an Arabic row edge ([#569](https://github.com/fundacja-reborn/reapps/pull/569), [#539](https://github.com/fundacja-reborn/reapps/issues/539))
- **notes:** keep vocalized Arabic lines apart in PDF export ([#571](https://github.com/fundacja-reborn/reapps/pull/571), [#566](https://github.com/fundacja-reborn/reapps/issues/566), [#546](https://github.com/fundacja-reborn/reapps/issues/546))

## 0.53.0 (2026-11-13)

### 🚀 Features

- **notes:** folder menu on subfolder rows in the main panel ([#564](https://github.com/fundacja-reborn/reapps/pull/564), [#560](https://github.com/fundacja-reborn/reapps/issues/560))
- **notes:** line spacing setting, larger Arabic note fonts ([#566](https://github.com/fundacja-reborn/reapps/pull/566), [#546](https://github.com/fundacja-reborn/reapps/issues/546))

### 🩹 Fixes

- **i18n:** apply the translator's review of Arabic batch 7 ([#567](https://github.com/fundacja-reborn/reapps/pull/567), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** cursor and mouse selection in mixed-direction text ([#565](https://github.com/fundacja-reborn/reapps/pull/565), [#539](https://github.com/fundacja-reborn/reapps/issues/539))

## 0.52.0 (2026-11-13)

### 🚀 Features

- **notes:** keep extra blank lines in Preview and PDF export ([#557](https://github.com/fundacja-reborn/reapps/pull/557), [#549](https://github.com/fundacja-reborn/reapps/issues/549))
- **notes:** add a note font setting for Latin and Arabic script ([#558](https://github.com/fundacja-reborn/reapps/pull/558), [#546](https://github.com/fundacja-reborn/reapps/issues/546))
- **notes:** archive for notes and folders ([#561](https://github.com/fundacja-reborn/reapps/pull/561), [#542](https://github.com/fundacja-reborn/reapps/issues/542))

### 🩹 Fixes

- **deps:** clear the red CI security audit (hono, @hono/node-server) ([#556](https://github.com/fundacja-reborn/reapps/pull/556))
- **deps:** update codemirror ([#551](https://github.com/fundacja-reborn/reapps/pull/551))

## 0.51.0 (2026-11-12)

### 🚀 Features

- **notes:** floating new note button on phones ([#548](https://github.com/fundacja-reborn/reapps/pull/548), [#541](https://github.com/fundacja-reborn/reapps/issues/541))

### 🩹 Fixes

- **i18n:** apply the translator's review of Arabic re/task batch 2 and re/notes batch 4 ([#543](https://github.com/fundacja-reborn/reapps/pull/543), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **i18n:** apply the translator's review of Arabic re/notes batch 5 and the release notes ([#553](https://github.com/fundacja-reborn/reapps/pull/553), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** keep the caret at the line end in mixed-direction text ([#545](https://github.com/fundacja-reborn/reapps/pull/545), [#539](https://github.com/fundacja-reborn/reapps/issues/539))
- **ui:** keep the settings scroll position when returning from a sub-page ([#544](https://github.com/fundacja-reborn/reapps/pull/544), [#540](https://github.com/fundacja-reborn/reapps/issues/540))

## 0.50.0 (2026-11-11)

### 🚀 Features

- **notes:** delete versions from note history ([#534](https://github.com/fundacja-reborn/reapps/pull/534), [#521](https://github.com/fundacja-reborn/reapps/issues/521))
- **notes:** grid view for the note list ([#537](https://github.com/fundacja-reborn/reapps/pull/537), [#523](https://github.com/fundacja-reborn/reapps/issues/523))

### 🩹 Fixes

- **notes:** quieter "delete older versions" action in version history ([#535](https://github.com/fundacja-reborn/reapps/pull/535), [#534](https://github.com/fundacja-reborn/reapps/issues/534))
- **notes:** always list outline, linked notes and history in the note menu ([#536](https://github.com/fundacja-reborn/reapps/pull/536))

## 0.49.0 (2026-11-11)

### 🚀 Features

- **notes:** add a select all button to multi-select ([#531](https://github.com/fundacja-reborn/reapps/pull/531), [#525](https://github.com/fundacja-reborn/reapps/issues/525))
- **notes:** choose a folder for new notes ([#532](https://github.com/fundacja-reborn/reapps/pull/532), [#349](https://github.com/fundacja-reborn/reapps/issues/349), [#522](https://github.com/fundacja-reborn/reapps/issues/522))
- **settings:** add the 2024/12/31 and 2024.12.31 date formats ([#528](https://github.com/fundacja-reborn/reapps/pull/528), [#482](https://github.com/fundacja-reborn/reapps/issues/482))

### 🩹 Fixes

- **i18n:** apply the translator's review of Arabic re/task batch 1 ([#527](https://github.com/fundacja-reborn/reapps/pull/527), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** show the folder picker as a centered dialog on desktop ([#530](https://github.com/fundacja-reborn/reapps/pull/530), [#526](https://github.com/fundacja-reborn/reapps/issues/526))
- **ui:** lay out menus right to left in Arabic ([#529](https://github.com/fundacja-reborn/reapps/pull/529), [#524](https://github.com/fundacja-reborn/reapps/issues/524))

## 0.48.0 (2026-11-10)

### 🚀 Features

- **notes:** folder color and icon ([#516](https://github.com/fundacja-reborn/reapps/pull/516), [#511](https://github.com/fundacja-reborn/reapps/issues/511))
- **notes:** pick a color for a note ([#517](https://github.com/fundacja-reborn/reapps/pull/517), [#511](https://github.com/fundacja-reborn/reapps/issues/511), [#516](https://github.com/fundacja-reborn/reapps/issues/516))
- **notes:** text size for the interface and for note text ([#518](https://github.com/fundacja-reborn/reapps/pull/518), [#511](https://github.com/fundacja-reborn/reapps/issues/511))
- **notes:** choose the start page, keep the place after unlock ([#519](https://github.com/fundacja-reborn/reapps/pull/519), [#482](https://github.com/fundacja-reborn/reapps/issues/482), [#511](https://github.com/fundacja-reborn/reapps/issues/511))

## 0.47.1 (2026-11-09)

### 🩹 Fixes

- **notes:** keep the date in a new Arabic note title in order ([#513](https://github.com/fundacja-reborn/reapps/pull/513), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** open the keyboard when naming a new folder on mobile ([#514](https://github.com/fundacja-reborn/reapps/pull/514), [#511](https://github.com/fundacja-reborn/reapps/issues/511))

## 0.47.0 (2026-11-07)

### 🚀 Features

- **notes:** add a text direction button to the editor toolbar ([#509](https://github.com/fundacja-reborn/reapps/pull/509), [#482](https://github.com/fundacja-reborn/reapps/issues/482))

### 🩹 Fixes

- **search:** treat the forms of alef as one letter ([#508](https://github.com/fundacja-reborn/reapps/pull/508), [#482](https://github.com/fundacja-reborn/reapps/issues/482))

## 0.46.1 (2026-11-07)

### 🩹 Fixes

- **i18n:** apply the translator's follow-up on Arabic security strings ([#500](https://github.com/fundacja-reborn/reapps/pull/500), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **i18n:** apply the translator's review of Arabic batch 3 ([#501](https://github.com/fundacja-reborn/reapps/pull/501), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** localize the default note title and its date format ([#502](https://github.com/fundacja-reborn/reapps/pull/502), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** keep the caret in place on empty lines in RTL notes ([#503](https://github.com/fundacja-reborn/reapps/pull/503), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **search:** ignore Arabic diacritics when searching ([#504](https://github.com/fundacja-reborn/reapps/pull/504), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **ui:** start empty title fields in the UI direction ([#505](https://github.com/fundacja-reborn/reapps/pull/505), [#482](https://github.com/fundacja-reborn/reapps/issues/482))

## 0.46.0 (2026-11-06)

### 🚀 Features

- **i18n:** add right-to-left (RTL) layout and note content support ([#485](https://github.com/fundacja-reborn/reapps/pull/485), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **i18n:** add Arabic as a beta language ([#489](https://github.com/fundacja-reborn/reapps/pull/489), [#482](https://github.com/fundacja-reborn/reapps/issues/482), [#485](https://github.com/fundacja-reborn/reapps/issues/485))
- **settings:** add a first day of the week setting ([#495](https://github.com/fundacja-reborn/reapps/pull/495), [#493](https://github.com/fundacja-reborn/reapps/issues/493))

### 🩹 Fixes

- **i18n:** validate ICU messages, fix placeholders shown as text ([#488](https://github.com/fundacja-reborn/reapps/pull/488))
- **i18n:** apply the translator's review of Arabic batch 1 ([#494](https://github.com/fundacja-reborn/reapps/pull/494), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **i18n:** apply the translator's review of Arabic batch 2 ([#498](https://github.com/fundacja-reborn/reapps/pull/498), [#482](https://github.com/fundacja-reborn/reapps/issues/482))
- **notes:** render right-to-left notes correctly in PDF export ([#486](https://github.com/fundacja-reborn/reapps/pull/486), [#485](https://github.com/fundacja-reborn/reapps/issues/485))
- **notes:** stop periodic presets without a leading date from duplicating notes ([#496](https://github.com/fundacja-reborn/reapps/pull/496))
- **notes:** use the ISO week year in week-number titles of periodic notes ([#497](https://github.com/fundacja-reborn/reapps/pull/497))

## 0.45.5 (2026-11-04)

### 🩹 Fixes

- **i18n:** tolerate unknown synced locales instead of throwing ([#483](https://github.com/fundacja-reborn/reapps/pull/483), [#482](https://github.com/fundacja-reborn/reapps/issues/482))

## 0.45.4 (2026-11-01)

### 🩹 Fixes

- **deps:** clear 25 Dependabot alerts and the Capacitor proxy CVE ([#471](https://github.com/fundacja-reborn/reapps/pull/471), [#467](https://github.com/fundacja-reborn/reapps/issues/467), [#470](https://github.com/fundacja-reborn/reapps/issues/470), [#458](https://github.com/fundacja-reborn/reapps/issues/458), [#464](https://github.com/fundacja-reborn/reapps/issues/464))
- **deps:** clear 45 Dependabot alerts and the red CI security audit ([#480](https://github.com/fundacja-reborn/reapps/pull/480), [#472](https://github.com/fundacja-reborn/reapps/issues/472), [#478](https://github.com/fundacja-reborn/reapps/issues/478), [#475](https://github.com/fundacja-reborn/reapps/issues/475), [#479](https://github.com/fundacja-reborn/reapps/issues/479))

## 0.45.3 (2026-09-10)

### 🩹 Fixes

- **deps:** clear 30 Dependabot alerts and the red CI security audit ([#464](https://github.com/fundacja-reborn/reapps/pull/464), [#458](https://github.com/fundacja-reborn/reapps/issues/458))
- **notes:** keep folder sync markers after a slow IndexedDB open ([#465](https://github.com/fundacja-reborn/reapps/pull/465))

## 0.45.2 (2026-08-09)

### 🩹 Fixes

- **deps:** clear the CI security audit (9 prod + 3 dev advisories) ([#458](https://github.com/fundacja-reborn/reapps/pull/458), [#454](https://github.com/fundacja-reborn/reapps/issues/454), [#455](https://github.com/fundacja-reborn/reapps/issues/455), [#456](https://github.com/fundacja-reborn/reapps/issues/456), [#457](https://github.com/fundacja-reborn/reapps/issues/457))
- **notes:** pin public URLs in native builds, add verified AAB build script ([#452](https://github.com/fundacja-reborn/reapps/pull/452))

## 0.45.1 (2026-07-29)

### 🩹 Fixes

- **android:** harden release manifest and drop dev auth probe ([#446](https://github.com/fundacja-reborn/reapps/pull/446))
- **notes:** narrow FileProvider paths and drop dead auth cookie code ([#447](https://github.com/fundacja-reborn/reapps/pull/447))
- **ui:** keep dialogs inside the safe area on edge-to-edge shells ([#448](https://github.com/fundacja-reborn/reapps/pull/448))

## 0.45.0 (2026-07-28)

### 🚀 Features

- **notes:** account-scoped backup phrase + overdue-backup reminder ([#440](https://github.com/fundacja-reborn/reapps/pull/440), [#437](https://github.com/fundacja-reborn/reapps/issues/437), [#438](https://github.com/fundacja-reborn/reapps/issues/438))

### 🩹 Fixes

- **deps:** patch 2026-07 security advisory wave across dep tree ([#443](https://github.com/fundacja-reborn/reapps/pull/443))
- **notes:** eliminate native cold-start splash/loading flash ([#433](https://github.com/fundacja-reborn/reapps/pull/433))
- **notes:** native cold-start splash bg + populated first paint ([#434](https://github.com/fundacja-reborn/reapps/pull/434), [#433](https://github.com/fundacja-reborn/reapps/issues/433))
- **notes:** show initial-sync banner only when local DB is empty ([#436](https://github.com/fundacja-reborn/reapps/pull/436))
- **notes:** hold native splash until the shell is ready to paint ([#437](https://github.com/fundacja-reborn/reapps/pull/437), [#433](https://github.com/fundacja-reborn/reapps/issues/433), [#434](https://github.com/fundacja-reborn/reapps/issues/434))

### 🔥 Performance

- **notes:** split note content into a separate IndexedDB store (DB v14) ([#439](https://github.com/fundacja-reborn/reapps/pull/439))

## 0.44.0 (2026-07-08)

### 🚀 Features

- **notes:** sync notes on tab return / app foreground (web) ([#428](https://github.com/fundacja-reborn/reapps/pull/428))
- **notes:** pull on in-app navigation for fresher cross-device data ([#430](https://github.com/fundacja-reborn/reapps/pull/430), [#429](https://github.com/fundacja-reborn/reapps/issues/429))

### 🩹 Fixes

- **notes:** close multi-device reconciliation data-loss paths ([#429](https://github.com/fundacja-reborn/reapps/pull/429))

## 0.43.2 (2026-07-07)

### 🩹 Fixes

- **notes:** keep Cmd/Ctrl+B for bold and gate Live Preview on focus ([#426](https://github.com/fundacja-reborn/reapps/pull/426), [#424](https://github.com/fundacja-reborn/reapps/issues/424), [#425](https://github.com/fundacja-reborn/reapps/issues/425), [#349](https://github.com/fundacja-reborn/reapps/issues/349))

## 0.43.1 (2026-07-04)

### 🩹 Fixes

- **auth:** per-user row caps for folders/tags and data endpoint rate limiting ([#421](https://github.com/fundacja-reborn/reapps/pull/421), [#405](https://github.com/fundacja-reborn/reapps/issues/405), [#501](https://github.com/fundacja-reborn/reapps/issues/501))
- **crypto:** stop logging raw base64 input on decode failure ([#418](https://github.com/fundacja-reborn/reapps/pull/418), [#411](https://github.com/fundacja-reborn/reapps/issues/411))
- **notes:** don't wipe pending edits when push probe runs locked ([#414](https://github.com/fundacja-reborn/reapps/pull/414), [#404](https://github.com/fundacja-reborn/reapps/issues/404))
- **notes:** mark folder reorder/move rows pending atomically with the write ([#415](https://github.com/fundacja-reborn/reapps/pull/415), [#412](https://github.com/fundacja-reborn/reapps/issues/412))
- **notes:** repair folder parent_id cycles at pull ([#416](https://github.com/fundacja-reborn/reapps/pull/416), [#407](https://github.com/fundacja-reborn/reapps/issues/407), [#409](https://github.com/fundacja-reborn/reapps/issues/409), [#415](https://github.com/fundacja-reborn/reapps/issues/415))
- **notes:** folder tree multi-touch latch and stale move-target feedback ([#417](https://github.com/fundacja-reborn/reapps/pull/417))
- **notes:** release persisted SAF grant when auto-backup state is wiped ([#419](https://github.com/fundacja-reborn/reapps/pull/419))
- **notes:** batch pull writes for folders/tags/saved searches via saveMany ([#420](https://github.com/fundacja-reborn/reapps/pull/420))
- **notes:** localize hardcoded Polish import/export error messages ([#422](https://github.com/fundacja-reborn/reapps/pull/422))

## 0.43.0 (2026-07-03)

### 🚀 Features

- **notes:** show progress while deleting a folder with many notes ([#400](https://github.com/fundacja-reborn/reapps/pull/400))
- **notes:** manual folder ordering behind a folder sort menu ([#408](https://github.com/fundacja-reborn/reapps/pull/408), [#401](https://github.com/fundacja-reborn/reapps/issues/401))
- **notes:** long-press touch reorder for folders ([#409](https://github.com/fundacja-reborn/reapps/pull/409), [#106](https://github.com/fundacja-reborn/reapps/issues/106))

### 🩹 Fixes

- **notes:** exclude app data from OS device backups ([#403](https://github.com/fundacja-reborn/reapps/pull/403))
- **notes:** allow moving folders to the top level ([#401](https://github.com/fundacja-reborn/reapps/pull/401), [#407](https://github.com/fundacja-reborn/reapps/pull/407))
- **notes:** surface undecryptable saved searches instead of blank rows ([#410](https://github.com/fundacja-reborn/reapps/pull/410))
- **notes:** surface undecryptable folders, tags and notes in lists ([#411](https://github.com/fundacja-reborn/reapps/pull/411), [#410](https://github.com/fundacja-reborn/reapps/issues/410), [#15](https://github.com/fundacja-reborn/reapps/issues/15))
- **notes:** stop pull orphan-delete racing mid-pull pushes ([#412](https://github.com/fundacja-reborn/reapps/pull/412), [#356](https://github.com/fundacja-reborn/reapps/issues/356))
- **security:** audit 012 W1 auto-backup isolation + S1 typed token gates ([#402](https://github.com/fundacja-reborn/reapps/pull/402))
- **security:** audit 012 S3/S5/S6 cross-account consistency guards ([#404](https://github.com/fundacja-reborn/reapps/pull/404), [#338](https://github.com/fundacja-reborn/reapps/issues/338), [#314](https://github.com/fundacja-reborn/reapps/issues/314))
- **security:** audit 012 S4 challenge token + N1/N2/N8 hardening ([#405](https://github.com/fundacja-reborn/reapps/pull/405))
- **security:** audit 012 N3-N7 client-side hardening batch ([#406](https://github.com/fundacja-reborn/reapps/pull/406), [#405](https://github.com/fundacja-reborn/reapps/issues/405))

## 0.42.1 (2026-07-01)

### 🩹 Fixes

- **notes:** unpark notes whose folder was deleted on the server ([#398](https://github.com/fundacja-reborn/reapps/pull/398))

## 0.42.0 (2026-07-01)

### 🚀 Features

- **notes:** saved-search UX - reveal, edit query, menu highlight ([#396](https://github.com/fundacja-reborn/reapps/pull/396))

## 0.41.0 (2026-06-30)

### 🚀 Features

- **notes:** open smart folders in the main pane like folders ([#394](https://github.com/fundacja-reborn/reapps/pull/394), [#389](https://github.com/fundacja-reborn/reapps/issues/389), [#379](https://github.com/fundacja-reborn/reapps/issues/379), [#384](https://github.com/fundacja-reborn/reapps/issues/384), [#388](https://github.com/fundacja-reborn/reapps/issues/388))

## 0.40.0 (2026-06-30)

### 🚀 Features

- **notes:** add no:folder and no:tag search operators ([#378](https://github.com/fundacja-reborn/reapps/pull/378))
- **notes:** collapsible note list and pinnable outline dock ([#379](https://github.com/fundacja-reborn/reapps/pull/379), [#375](https://github.com/fundacja-reborn/reapps/issues/375), [#376](https://github.com/fundacja-reborn/reapps/issues/376))
- **notes:** shares sidebar master-detail view ([#380](https://github.com/fundacja-reborn/reapps/pull/380))
- **notes:** open source note from share detail ([#381](https://github.com/fundacja-reborn/reapps/pull/381))
- **notes:** align per-note share dialog with share detail panel ([#382](https://github.com/fundacja-reborn/reapps/pull/382))
- **notes:** show snapshot rank and date in active shares list ([#385](https://github.com/fundacja-reborn/reapps/pull/385))
- **notes:** pin saved searches to top level as smart folders ([#389](https://github.com/fundacja-reborn/reapps/pull/389), [#374](https://github.com/fundacja-reborn/reapps/issues/374))

### 🩹 Fixes

- **notes:** unify mobile note-list header into a compact app-bar ([#383](https://github.com/fundacja-reborn/reapps/pull/383))
- **notes:** show multiselect toolbar in search results ([#387](https://github.com/fundacja-reborn/reapps/pull/387), [#374](https://github.com/fundacja-reborn/reapps/issues/374))
- **notes:** restore last folder when entering Folders view ([#388](https://github.com/fundacja-reborn/reapps/pull/388), [#384](https://github.com/fundacja-reborn/reapps/issues/384))
- **notes:** render search-view toolbar above the search box ([#390](https://github.com/fundacja-reborn/reapps/pull/390))
- **ui:** use pointer cursor on dropdown items and share-detail buttons ([#386](https://github.com/fundacja-reborn/reapps/pull/386))

## 0.39.0 (2026-06-29)

### 🚀 Features

- **notes:** render inline markdown in live preview table cells ([#371](https://github.com/fundacja-reborn/reapps/pull/371), [#359](https://github.com/fundacja-reborn/reapps/issues/359))
- **notes:** structural ops in live preview table mini-toolbar ([#372](https://github.com/fundacja-reborn/reapps/pull/372), [#373](https://github.com/fundacja-reborn/reapps/issues/373), [#349](https://github.com/fundacja-reborn/reapps/issues/349))

## 0.38.0 (2026-06-28)

### 🚀 Features

- **notes:** automated encrypted backups to a user folder ([#352](https://github.com/fundacja-reborn/reapps/pull/352))
- **notes:** paginated delta sync with determinate progress ([#356](https://github.com/fundacja-reborn/reapps/pull/356), [#353](https://github.com/fundacja-reborn/reapps/issues/353))
- **notes:** readable first-sync state and merge-duplicates modal ([#358](https://github.com/fundacja-reborn/reapps/pull/358), [#2](https://github.com/fundacja-reborn/reapps/issues/2), [#356](https://github.com/fundacja-reborn/reapps/issues/356))
- **notes:** prevent and consolidate duplicate periodic folders ([#364](https://github.com/fundacja-reborn/reapps/pull/364))
- **notes:** add Behavior settings page (open mode, delete confirmation) ([#366](https://github.com/fundacja-reborn/reapps/pull/366), [#351](https://github.com/fundacja-reborn/reapps/issues/351), [#350](https://github.com/fundacja-reborn/reapps/issues/350))
- **notes:** desktop right-click menus + Ctrl/Cmd+E view toggle ([#368](https://github.com/fundacja-reborn/reapps/pull/368), [#360](https://github.com/fundacja-reborn/reapps/issues/360), [#348](https://github.com/fundacja-reborn/reapps/issues/348))

### 🩹 Fixes

- **notes:** batch initial-sync note writes to stop Android WebView OOM ([#353](https://github.com/fundacja-reborn/reapps/pull/353))
- **notes:** show notes before version-history backfill on cold start ([#354](https://github.com/fundacja-reborn/reapps/pull/354), [#353](https://github.com/fundacja-reborn/reapps/issues/353))
- **notes:** snapshot pre-edit baseline so first edit keeps history ([#357](https://github.com/fundacja-reborn/reapps/pull/357), [#355](https://github.com/fundacja-reborn/reapps/issues/355))
- **notes:** unblock native cross-origin deletes and restores ([#361](https://github.com/fundacja-reborn/reapps/pull/361))
- **notes:** reset note back/forward trail on fresh open ([#363](https://github.com/fundacja-reborn/reapps/pull/363))
- **notes:** restore action menu for notes opened outside list filter ([#365](https://github.com/fundacja-reborn/reapps/pull/365))
- **notes:** discard untouched new note instead of syncing it ([#349](https://github.com/fundacja-reborn/reapps/pull/349), [#369](https://github.com/fundacja-reborn/reapps/pull/369))

## 0.37.1 (2026-06-26)

### 🩹 Fixes

- **whats-new:** scope last-seen baseline per app ([#346](https://github.com/fundacja-reborn/reapps/pull/346))

## 0.37.0 (2026-06-26)

### 🚀 Features

- **backup:** portable cross-account password-encrypted export ([#335](https://github.com/fundacja-reborn/reapps/pull/335))
- **notes:** back/forward navigation between linked notes ([#337](https://github.com/fundacja-reborn/reapps/pull/337))
- **notes:** in-note search with match navigation ([#344](https://github.com/fundacja-reborn/reapps/pull/344))

### 🩹 Fixes

- **backup:** warn that portable import adds a fresh copy ([#340](https://github.com/fundacja-reborn/reapps/pull/340), [#335](https://github.com/fundacja-reborn/reapps/issues/335))
- **notes:** show authored label for internal links in Preview ([#336](https://github.com/fundacja-reborn/reapps/pull/336))
- **notes:** remap internal note links on portable cross-account import ([#343](https://github.com/fundacja-reborn/reapps/pull/343))
- **settings:** localize task file picker, drop notes folder-sync dupe ([#342](https://github.com/fundacja-reborn/reapps/pull/342))
- **task:** interpolate counts in import summary message ([#339](https://github.com/fundacja-reborn/reapps/pull/339))
- **task:** guard cross-account import of account-key encrypted backup ([#338](https://github.com/fundacja-reborn/reapps/pull/338))
- **task:** localize export/import labels in settings UI ([#341](https://github.com/fundacja-reborn/reapps/pull/341))

## 0.36.0 (2026-06-24)

### 🚀 Features

- **notes:** heading anchors + table of contents ([#327](https://github.com/fundacja-reborn/reapps/pull/327))
- **notes:** show the outline toggle in the mobile note header ([#329](https://github.com/fundacja-reborn/reapps/pull/329))

## 0.35.0 (2026-06-23)

### 🚀 Features

- **reapps:** what's new release notes across apps and website ([#324](https://github.com/fundacja-reborn/reapps/pull/324))

## 0.34.1 (2026-06-22)

### 🩹 Fixes

- **notes:** pin Encryption X-Ray overlay to the editor viewport ([#321](https://github.com/fundacja-reborn/reapps/pull/321))

## 0.34.0 (2026-06-21)

### 🚀 Features

- **notes:** convert inter-note links on Markdown import (opt-in) ([#317](https://github.com/fundacja-reborn/reapps/pull/317))
- **notes:** convert Obsidian wikilinks on Markdown import (opt-in) ([#318](https://github.com/fundacja-reborn/reapps/pull/318), [#317](https://github.com/fundacja-reborn/reapps/issues/317))
- **notes:** linked-notes panel (backlinks + outgoing links) ([#319](https://github.com/fundacja-reborn/reapps/pull/319))

## 0.33.0 (2026-06-20)

### 🚀 Features

- **notes:** native folder sync (FolderSource + FolderFs plugin) ([#310](https://github.com/fundacja-reborn/reapps/pull/310))
- **notes:** native folder sync on Android (FolderFs Java/SAF plugin) ([#312](https://github.com/fundacja-reborn/reapps/pull/312))

### 🩹 Fixes

- **auth:** allow entering all 6 2FA digits on iOS native ([#313](https://github.com/fundacja-reborn/reapps/pull/313))
- **notes:** persist native refresh token on local-to-account upgrade ([#306](https://github.com/fundacja-reborn/reapps/pull/306))
- **notes:** layout height tracks window resize ([#3](https://github.com/fundacja-reborn/reapps/pull/3), [#307](https://github.com/fundacja-reborn/reapps/pull/307))
- **notes:** align split preview header with the variable-height editor toolbar ([#308](https://github.com/fundacja-reborn/reapps/pull/308))
- **notes:** pull note versions only for changed notes (native sync speed) ([#309](https://github.com/fundacja-reborn/reapps/pull/309))
- **notes:** keep iOS keyboard off auth & settings password fields ([#311](https://github.com/fundacja-reborn/reapps/pull/311))
- **notes:** account login from local-only mode (state + sync + UX) ([#314](https://github.com/fundacja-reborn/reapps/pull/314))

## 0.32.2 (2026-06-17)

### 🩹 Fixes

- **notes:** gate "Load all images" banner on a render counter, not an HTML scan ([#303](https://github.com/fundacja-reborn/reapps/pull/303))

## 0.32.1 (2026-06-17)

### 🩹 Fixes

- **docker:** align container pnpm to packageManager (11.1.2) ([#301](https://github.com/fundacja-reborn/reapps/pull/301), [#300](https://github.com/fundacja-reborn/reapps/issues/300))
- **notes:** Obsidian-style tag autocomplete keyboard nav + clear input on select ([#298](https://github.com/fundacja-reborn/reapps/pull/298))

## 0.32.0 (2026-06-15)

### 🚀 Features

- **notes:** surface hard push rejections as per-note sync_error ([#288](https://github.com/fundacja-reborn/reapps/pull/288))
- **task:** surface hard push rejections as per-task sync_error ([#293](https://github.com/fundacja-reborn/reapps/pull/293))

### 🩹 Fixes

- **deps:** update dependency esbuild to v0.28.1 [security] ([#291](https://github.com/fundacja-reborn/reapps/pull/291))
- **deps:** update codemirror to v6.43.1 ([#292](https://github.com/fundacja-reborn/reapps/pull/292))
- **deps:** update patch-updates ([#294](https://github.com/fundacja-reborn/reapps/pull/294))
- **notes:** sync large notes blocked by 512K server body limit ([#286](https://github.com/fundacja-reborn/reapps/pull/286))
- **task:** trash-aware detail view + bigger mobile search toggle ([#296](https://github.com/fundacja-reborn/reapps/pull/296))

### 🔥 Performance

- **notes:** cap concurrency of bulk push sync (settleInBatches) ([#287](https://github.com/fundacja-reborn/reapps/pull/287))

## 0.31.1 (2026-06-14)

### 🩹 Fixes

- **notes:** keep whitespace outside emphasis markers when formatting ([#284](https://github.com/fundacja-reborn/reapps/pull/284))

## 0.31.0 (2026-06-14)

### 🚀 Features

- **crypto:** optional local passcode for local-only mode ([#278](https://github.com/fundacja-reborn/reapps/pull/278))
- **notes:** local-only / no-account mode + upgrade to account ([#276](https://github.com/fundacja-reborn/reapps/pull/276))
- **task:** local-only / no-account mode + upgrade to account ([#277](https://github.com/fundacja-reborn/reapps/pull/277), [#276](https://github.com/fundacja-reborn/reapps/issues/276))

### 🩹 Fixes

- **notes:** match folder-sync files to notes by path manifest ([#279](https://github.com/fundacja-reborn/reapps/pull/279))
- **notes:** suppress "Load all images" on code-span image syntax ([#280](https://github.com/fundacja-reborn/reapps/pull/280))

## 0.30.0 (2026-06-13)

### 🚀 Features

- **notes:** folder import targeting and unchanged-note skip ([#270](https://github.com/fundacja-reborn/reapps/pull/270))
- **notes:** live folder sync - one-way local directory mirror ([#271](https://github.com/fundacja-reborn/reapps/pull/271), [#270](https://github.com/fundacja-reborn/reapps/issues/270))
- **notes:** folder sync - nested destination paths ([#273](https://github.com/fundacja-reborn/reapps/pull/273))
- **ui:** add Support heart link to the icon nav in both apps ([#268](https://github.com/fundacja-reborn/reapps/pull/268))

### 🩹 Fixes

- **notes:** left-align "search in content" label when it wraps ([#274](https://github.com/fundacja-reborn/reapps/pull/274))

## 0.29.1 (2026-06-11)

### 🩹 Fixes

- **notes:** stop Safari clipping 2-digit ordered-list markers in preview ([#265](https://github.com/fundacja-reborn/reapps/pull/265), [#262](https://github.com/fundacja-reborn/reapps/issues/262))

## 0.29.0 (2026-06-11)

### 🚀 Features

- **notes:** deep links + native share sheet for shares (Faza 3b) ([#258](https://github.com/fundacja-reborn/reapps/pull/258))
- **notes:** saved searches / smart folders (Travis Tier 2) ([#263](https://github.com/fundacja-reborn/reapps/pull/263))

## 0.28.0 (2026-06-09)

### 🚀 Features

- **notes:** detect + merge multi-device periodic-note duplicates ([#250](https://github.com/fundacja-reborn/reapps/pull/250), [#248](https://github.com/fundacja-reborn/reapps/issues/248))
- **notes:** render horizontal rule (---) in Live Preview ([#251](https://github.com/fundacja-reborn/reapps/pull/251))

### 🩹 Fixes

- **deps:** update codemirror ([#240](https://github.com/fundacja-reborn/reapps/pull/240))
- **deps:** update patch-updates ([#241](https://github.com/fundacja-reborn/reapps/pull/241))
- **notes:** make last code line selectable + add copy button ([#246](https://github.com/fundacja-reborn/reapps/pull/246))

## 0.27.0 (2026-06-07)

### 🚀 Features

- **auth:** extend refresh-token lifetime to 30 days ([#236](https://github.com/fundacja-reborn/reapps/pull/236))

### 🩹 Fixes

- **deps:** bump hono override to 4.12.23 to clear moderate advisories ([#235](https://github.com/fundacja-reborn/reapps/pull/235))

## 0.26.6 (2026-06-04)

### 🩹 Fixes

- **deps:** bump dompurify to 3.4.8 (XSS, GHSA-87xg-pxx2-7hvx) ([#229](https://github.com/fundacja-reborn/reapps/pull/229))
- **task:** quick-add fixes for empty lists, list selector, and submit UX ([#228](https://github.com/fundacja-reborn/reapps/pull/228), [#227](https://github.com/fundacja-reborn/reapps/issues/227))

## 0.26.5 (2026-05-29)

### 🩹 Fixes

- **csp:** zod jitless ([#224](https://github.com/fundacja-reborn/reapps/pull/224))

## 0.26.4 (2026-05-27)

### 🩹 Fixes

- **task:** route notification clicks to PWA window under sub-path ([#222](https://github.com/fundacja-reborn/reapps/pull/222))

## 0.26.3 (2026-05-27)

### 🩹 Fixes

- **task:** push delivery ([#220](https://github.com/fundacja-reborn/reapps/pull/220))

## 0.26.2 (2026-05-27)

### 🩹 Fixes

- **task:** auto-recover push subscription after VAPID key rotation ([#219](https://github.com/fundacja-reborn/reapps/pull/219))

## 0.26.1 (2026-05-27)

### 🩹 Fixes

- **task:** fan out push schedules per user + align cron to wall-clock 5min ([#218](https://github.com/fundacja-reborn/reapps/pull/218))

## 0.26.0 (2026-05-27)

### 🚀 Features

- **task:** push notifications server side ([#216](https://github.com/fundacja-reborn/reapps/pull/216))

## 0.25.2 (2026-05-26)

### 🩹 Fixes

- **notes:** keep caret at click position on plain list content in Live Preview ([#215](https://github.com/fundacja-reborn/reapps/pull/215), [#153](https://github.com/fundacja-reborn/reapps/issues/153))

## 0.25.1 (2026-05-19)

### 🩹 Fixes

- **session:** expired banner rate limit ([#213](https://github.com/fundacja-reborn/reapps/pull/213))
- **ui:** gate share dialogs on active session, fix programmatic re-auth close ([#214](https://github.com/fundacja-reborn/reapps/pull/214))

## 0.25.0 (2026-05-18)

### 🚀 Features

- **ui:** support Windows forced-colors mode for selected states ([#212](https://github.com/fundacja-reborn/reapps/pull/212))

## 0.24.1 (2026-05-18)

### 🩹 Fixes

- **deps:** update patch-updates ([#207](https://github.com/fundacja-reborn/reapps/pull/207))
- **deps:** update minor-updates ([#209](https://github.com/fundacja-reborn/reapps/pull/209))
- **notes:** enlarge action icons in All Notes header on mobile ([#210](https://github.com/fundacja-reborn/reapps/pull/210))

## 0.24.0 (2026-05-17)

### 🚀 Features

- **notes,task:** add Copy markdown / Download .md to share viewer ([#203](https://github.com/fundacja-reborn/reapps/pull/203))

### 🩹 Fixes

- **notes,task:** localize app-loading stall and offline banners ([#202](https://github.com/fundacja-reborn/reapps/pull/202))

## 0.23.4 (2026-05-17)

### 🩹 Fixes

- **notes:** drop interactive-widget=resizes-content to stop IconNav squash ([#201](https://github.com/fundacja-reborn/reapps/pull/201))

## 0.23.3 (2026-05-17)

### 🩹 Fixes

- **notes,task:** inject localized OG meta tags for shared link unfurls ([#200](https://github.com/fundacja-reborn/reapps/pull/200))

## 0.23.2 (2026-05-17)

### 🩹 Fixes

- **notes:** prevent IconNav squash when keyboard opens on mobile list ([#197](https://github.com/fundacja-reborn/reapps/pull/197))
- **notes:** folder UI improvements ([#198](https://github.com/fundacja-reborn/reapps/pull/198))
- **notes:** push pending content before delete for archived notes ([#199](https://github.com/fundacja-reborn/reapps/pull/199))

## 0.23.1 (2026-05-17)

### 🩹 Fixes

- **share:** close manage dialog before opening create dialog ([#196](https://github.com/fundacja-reborn/reapps/pull/196))

## 0.23.0 (2026-05-16)

### 🚀 Features

- **share:** readonly snapshot ([#193](https://github.com/fundacja-reborn/reapps/pull/193), [#149](https://github.com/fundacja-reborn/reapps/issues/149), [#9](https://github.com/fundacja-reborn/reapps/issues/9), [#12](https://github.com/fundacja-reborn/reapps/issues/12), [#13](https://github.com/fundacja-reborn/reapps/issues/13), [#14](https://github.com/fundacja-reborn/reapps/issues/14))

### 🩹 Fixes

- **share:** rate limit and quota ([#194](https://github.com/fundacja-reborn/reapps/pull/194))

## 0.22.4 (2026-05-13)

### 🩹 Fixes

- **notes:** refresh open note view after pull sync ([#192](https://github.com/fundacja-reborn/reapps/pull/192))

## 0.22.3 (2026-05-13)

### 🩹 Fixes

- **notes:** preserve shadow indexes when metadata decrypt fails after login ([#189](https://github.com/fundacja-reborn/reapps/pull/189))
- **session:** expiry rebuild resilience ([#190](https://github.com/fundacja-reborn/reapps/pull/190))

## 0.22.2 (2026-05-13)

### 🩹 Fixes

- **notes:** preserve folder id when navigating from note metadata ([#186](https://github.com/fundacja-reborn/reapps/pull/186))
- **notes:** dim markdown markers on the active line in Live Preview ([#188](https://github.com/fundacja-reborn/reapps/pull/188))

## 0.22.1 (2026-05-12)

### 🩹 Fixes

- **notes:** match periodic notes by encrypted anchor, not by title ([#185](https://github.com/fundacja-reborn/reapps/pull/185))

## 0.22.0 (2026-05-12)

### 🚀 Features

- **notes:** multi select ([#183](https://github.com/fundacja-reborn/reapps/pull/183))

## 0.21.0 (2026-05-11)

### 🚀 Features

- **i18n:** localize service worker update toast across 5 locales ([#180](https://github.com/fundacja-reborn/reapps/pull/180))

### 🩹 Fixes

- **api-client:** three-state onUnauthorized contract with onSessionExpired callback ([#181](https://github.com/fundacja-reborn/reapps/pull/181))
- **deps:** rollback cookie to 0.7.2 and @hono/node-server to 1.19.14 ([#179](https://github.com/fundacja-reborn/reapps/pull/179))
- **i18n:** deep-recursive translation merge so common keys survive app-specific overrides ([#182](https://github.com/fundacja-reborn/reapps/pull/182))

## 0.20.1 (2026-05-11)

### 🩹 Fixes

- **deps:** update minor-updates ([#174](https://github.com/fundacja-reborn/reapps/pull/174))

## 0.20.0 (2026-05-10)

### 🚀 Features

- **auth:** cross-app SSO unlock for shared E2E master key ([#173](https://github.com/fundacja-reborn/reapps/pull/173))

### 🩹 Fixes

- **task:** preserve shadow indexes when metadata decrypt fails after session unlock ([#172](https://github.com/fundacja-reborn/reapps/pull/172))

## 0.19.1 (2026-05-10)

### 🩹 Fixes

- **deps:** update patch-updates ([#159](https://github.com/fundacja-reborn/reapps/pull/159))
- **deps:** update minor-updates ([#161](https://github.com/fundacja-reborn/reapps/pull/161))

## 0.19.0 (2026-05-09)

### 🚀 Features

- **notes:** task lists ([#158](https://github.com/fundacja-reborn/reapps/pull/158), [#147](https://github.com/fundacja-reborn/reapps/issues/147))

## 0.18.1 (2026-05-09)

### 🩹 Fixes

- **notes:** render nested list indentation in live preview ([#153](https://github.com/fundacja-reborn/reapps/pull/153), [#146](https://github.com/fundacja-reborn/reapps/issues/146))
- **notes:** create unfoldered note from periodic view ([#154](https://github.com/fundacja-reborn/reapps/pull/154))
- **notes:** list tab keymap ([#155](https://github.com/fundacja-reborn/reapps/pull/155))
- **notes:** toolbar empty sub-bullet renders as BulletList ([#156](https://github.com/fundacja-reborn/reapps/pull/156))
- **notes:** render PDF export list markers via CSS counters ([#157](https://github.com/fundacja-reborn/reapps/pull/157))

## 0.18.0 (2026-05-09)

### 🚀 Features

- **notes:** periodic notes ([#150](https://github.com/fundacja-reborn/reapps/pull/150))
- **storage:** e2e settings sync ([#151](https://github.com/fundacja-reborn/reapps/pull/151))

## 0.17.0 (2026-05-08)

### 🚀 Features

- **search:** query parser ([#137](https://github.com/fundacja-reborn/reapps/pull/137))
- **search:** query parser ([#138](https://github.com/fundacja-reborn/reapps/pull/138))
- **search:** freetext negation and quoted phrases (Tier 1.5) ([#139](https://github.com/fundacja-reborn/reapps/pull/139))
- **search:** tier 2 boolean or grouping ([#142](https://github.com/fundacja-reborn/reapps/pull/142))
- **task:** search inline ([#141](https://github.com/fundacja-reborn/reapps/pull/141))

### 🩹 Fixes

- **task:** auto-expand completed accordion when active results are empty ([#144](https://github.com/fundacja-reborn/reapps/pull/144))
- **utils:** avoid polynomial ReDoS in has:link evaluator ([#140](https://github.com/fundacja-reborn/reapps/pull/140), [#7](https://github.com/fundacja-reborn/reapps/issues/7))

## 0.16.0 (2026-05-05)

### 🚀 Features

- **notes:** tasks show time in list ([#136](https://github.com/fundacja-reborn/reapps/pull/136), [#135](https://github.com/fundacja-reborn/reapps/issues/135))

## 0.15.2 (2026-05-04)

### 🩹 Fixes

- **DateTimePicker:** update locale handling and date formatters for improved localization ([#134](https://github.com/fundacja-reborn/reapps/pull/134))
- **deps:** update minor-updates ([#130](https://github.com/fundacja-reborn/reapps/pull/130))
- **deps:** update patch-updates ([#128](https://github.com/fundacja-reborn/reapps/pull/128))

## 0.15.1 (2026-05-02)

### 🩹 Fixes

- **auth:** treat transient refresh failures as retryable, not session expiry ([#126](https://github.com/fundacja-reborn/reapps/pull/126))

## 0.15.0 (2026-05-02)

### 🚀 Features

- **task:** configurable notification lead time and date-only reminder hour ([#125](https://github.com/fundacja-reborn/reapps/pull/125))

## 0.14.6 (2026-05-01)

### 🩹 Fixes

- **notes:** make folder and tag DELETE endpoints idempotent ([#123](https://github.com/fundacja-reborn/reapps/pull/123))

## 0.14.5 (2026-05-01)

### 🩹 Fixes

- **notes:** defer all imports to pushPendingItems to satisfy folder FK ([#122](https://github.com/fundacja-reborn/reapps/pull/122))

## 0.14.4 (2026-05-01)

### 🩹 Fixes

- **notes:** make backup import resilient to legacy/null user_id ([#121](https://github.com/fundacja-reborn/reapps/pull/121), [#120](https://github.com/fundacja-reborn/reapps/issues/120))

## 0.14.3 (2026-05-01)

### 🩹 Fixes

- **notes:** accept null in folder_id/parent_id when importing JSON backup ([#120](https://github.com/fundacja-reborn/reapps/pull/120))

## 0.14.2 (2026-04-30)

### 🩹 Fixes

- **notes:** prevent wide code blocks/tables from stretching live preview on mobile ([#117](https://github.com/fundacja-reborn/reapps/pull/117))

## 0.14.1 (2026-04-30)

### 🩹 Fixes

- **notes:** editor mode dialog icon, dark popover contrast, missing register title ([#115](https://github.com/fundacja-reborn/reapps/pull/115))

## 0.14.0 (2026-04-30)

### 🚀 Features

- **notes:** render inline images in Live Preview with click-to-load ([#114](https://github.com/fundacja-reborn/reapps/pull/114))

## 0.13.0 (2026-04-29)

### 🚀 Features

- **notes:** make Live Preview the default editor mode with first-run intro ([#113](https://github.com/fundacja-reborn/reapps/pull/113))

## 0.12.3 (2026-04-29)

### 🩹 Fixes

- **notes:** position dialogs in visual viewport so iPad keyboard does not cover them ([#112](https://github.com/fundacja-reborn/reapps/pull/112))

## 0.12.2 (2026-04-29)

### 🩹 Fixes

- **notes:** also size desktop layout to visual viewport for iPad keyboard ([#111](https://github.com/fundacja-reborn/reapps/pull/111))

## 0.12.1 (2026-04-29)

### 🩹 Fixes

- **notes:** keep editor panel sized to visual viewport on mobile keyboard ([#110](https://github.com/fundacja-reborn/reapps/pull/110))

## 0.12.0 (2026-04-29)

### 🚀 Features

- **notes:** editable tables in live preview (Obsidian-style) ([#109](https://github.com/fundacja-reborn/reapps/pull/109))

## 0.11.0 (2026-04-29)

### 🚀 Features

- **live:** preview code blocks ([#108](https://github.com/fundacja-reborn/reapps/pull/108))

## 0.10.6 (2026-04-28)

### 🩹 Fixes

- **notes:** editor placeholder and caret ([#107](https://github.com/fundacja-reborn/reapps/pull/107))

## 0.10.5 (2026-04-28)

### 🩹 Fixes

- **notes:** restore scrolling in preview, settings, auth, and error pages ([#106](https://github.com/fundacja-reborn/reapps/pull/106), [#105](https://github.com/fundacja-reborn/reapps/issues/105))

## 0.10.4 (2026-04-28)

### 🩹 Fixes

- **notes:** stabilize editor header, split view, and toolbar on iPadOS Safari ([#105](https://github.com/fundacja-reborn/reapps/pull/105))

## 0.10.3 (2026-04-28)

### 🩹 Fixes

- **notes:** force raw markdown in split view editor pane ([#104](https://github.com/fundacja-reborn/reapps/pull/104))

## 0.10.2 (2026-04-28)

### 🩹 Fixes

- **notes:** make Live Preview italic visible, enable strikethrough, match Preview styling ([#103](https://github.com/fundacja-reborn/reapps/pull/103))

## 0.10.1 (2026-04-28)

### 🩹 Fixes

- **notes:** activate edit view when picking editor mode from toolbar ([#102](https://github.com/fundacja-reborn/reapps/pull/102))

## 0.10.0 (2026-04-28)

### 🚀 Features

- **notes:** add Live Preview editor mode with toolbar toggle ([#101](https://github.com/fundacja-reborn/reapps/pull/101))

## 0.9.6 (2026-04-28)

### 🩹 Fixes

- **deps:** update patch-updates ([#100](https://github.com/fundacja-reborn/reapps/pull/100))

## 0.9.5 (2026-04-28)

### 🩹 Fixes

- **crypto:** clear waitForRestore timer when restore wins the race ([#98](https://github.com/fundacja-reborn/reapps/pull/98))

## 0.9.4 (2026-04-27)

### 🩹 Fixes

- **auth:** single-flight 401 refresh and retry across sync paths ([#97](https://github.com/fundacja-reborn/reapps/pull/97))

## 0.9.3 (2026-04-27)

### 🩹 Fixes

- **deps:** update dependency marked to v18 ([#92](https://github.com/fundacja-reborn/reapps/pull/92))
- **deps:** update dependency dotenv to v17 ([#91](https://github.com/fundacja-reborn/reapps/pull/91))
- **deps:** update dependency diff to v9 ([#90](https://github.com/fundacja-reborn/reapps/pull/90))
- **deps:** update dependency zod to v4 ([#93](https://github.com/fundacja-reborn/reapps/pull/93))
- **deps:** update dependency @lucide/svelte to v1 ([#89](https://github.com/fundacja-reborn/reapps/pull/89))
- **deps:** update minor-updates ([#67](https://github.com/fundacja-reborn/reapps/pull/67))
- **types:** use ZodError.issues instead of deprecated .errors ([#95](https://github.com/fundacja-reborn/reapps/pull/95), [#93](https://github.com/fundacja-reborn/reapps/issues/93))
- **types:** pass explicit key schema to z.record() ([#96](https://github.com/fundacja-reborn/reapps/pull/96), [#93](https://github.com/fundacja-reborn/reapps/issues/93))

## 0.9.2 (2026-04-27)

### 🩹 Fixes

- **deps:** update svelte ([#69](https://github.com/fundacja-reborn/reapps/pull/69))
- **deps:** update prisma to v7.8.0 ([#68](https://github.com/fundacja-reborn/reapps/pull/68))

## 0.9.1 (2026-04-27)

### 🩹 Fixes

- **deps:** update patch-updates ([#66](https://github.com/fundacja-reborn/reapps/pull/66))

## 0.9.0 (2026-04-26)

### 🚀 Features

- **notes:** include subfolders in folder-view search ([#62](https://github.com/fundacja-reborn/reapps/pull/62))

## 0.8.4 (2026-04-26)

### 🩹 Fixes

- **notes:** drill-up folder navigation on mobile back gesture ([#61](https://github.com/fundacja-reborn/reapps/pull/61))

## 0.8.3 (2026-04-26)

This was a version bump only, there were no code changes.

## 0.8.2 (2026-04-26)

### 🩹 Fixes

- **notes:** add progress feedback and content sanitization to imports ([#58](https://github.com/fundacja-reborn/reapps/pull/58))

## 0.8.1 (2026-04-26)

### 🩹 Fixes

- **task,notes:** cache-bust app icons via ?v query string ([#57](https://github.com/fundacja-reborn/reapps/pull/57))

## 0.8.0 (2026-04-26)

### 🚀 Features

- **task:** show initial-sync state in main view on fresh login ([#55](https://github.com/fundacja-reborn/reapps/pull/55))

## 0.7.0 (2026-04-26)

### 🚀 Features

- **notes:** show initial-sync state in main view on fresh login ([#53](https://github.com/fundacja-reborn/reapps/pull/53))

## 0.6.5 (2026-04-26)

### 🩹 Fixes

- **notes:** heading wraps correctly in PDF export ([#52](https://github.com/fundacja-reborn/reapps/pull/52), [#2696](https://github.com/fundacja-reborn/reapps/issues/2696), [#3205](https://github.com/fundacja-reborn/reapps/issues/3205), [#1497](https://github.com/fundacja-reborn/reapps/issues/1497), [#51](https://github.com/fundacja-reborn/reapps/issues/51))

## 0.6.4 (2026-04-26)

### 🩹 Fixes

- **deps:** update dependency jspdf to v4 [security] ([#51](https://github.com/fundacja-reborn/reapps/pull/51))

## 0.6.3 (2026-04-26)

### 🩹 Fixes

- **deps:** update dependency postcss to v8.5.10 [security] ([#50](https://github.com/fundacja-reborn/reapps/pull/50))

## 0.6.2 (2026-04-25)

### 🩹 Fixes

- **notes:** repair PDF export on iOS Safari and Android PWA ([#48](https://github.com/fundacja-reborn/reapps/pull/48))

## 0.6.1 (2026-04-25)

### 🩹 Fixes

- **notes:** render PDF export in isolated iframe for PWA + filename ([#47](https://github.com/fundacja-reborn/reapps/pull/47))

## 0.6.0 (2026-04-25)

### 🚀 Features

- **notes:** add PDF export via native print dialog ([#46](https://github.com/fundacja-reborn/reapps/pull/46))

## 0.5.0 (2026-04-25)

### 🚀 Features

- **notes:** show subfolders in folder view ([#45](https://github.com/fundacja-reborn/reapps/pull/45))

## 0.4.1 (2026-04-25)

### 🩹 Fixes

- **notes:** switch to all-notes view when creating from trash + use existing delete_permanently i18n key ([#43](https://github.com/fundacja-reborn/reapps/pull/43))
- **notes:** order folder/tag pushes before notes during folder import ([#44](https://github.com/fundacja-reborn/reapps/pull/44))

## 0.4.0 (2026-04-25)

### 🚀 Features

- **notes:** add per-folder markdown import + clarify root prompt ([#42](https://github.com/fundacja-reborn/reapps/pull/42))

## 0.3.0 (2026-04-25)

### 🚀 Features

- **notes:** add duplicate handling strategies for markdown folder import ([#38](https://github.com/fundacja-reborn/reapps/pull/38))

### 🩹 Fixes

- **deps:** update dependency uuid to v14 ([#35](https://github.com/fundacja-reborn/reapps/pull/35))

## 0.2.0 (2026-04-23)

### 🚀 Features

- **notes:** add back arrow to desktop note header ([#29](https://github.com/fundacja-reborn/reapps/pull/29))

### 🩹 Fixes

- back sync indicator with real connectivity probe ([#31](https://github.com/fundacja-reborn/reapps/pull/31))
- **task:** restore offline session regardless of navigator.onLine ([#30](https://github.com/fundacja-reborn/reapps/pull/30))

## 0.1.4 (2026-04-22)

### 🩹 Fixes

- **notes:** render single newlines as line breaks in markdown preview ([a9efa3d](https://github.com/fundacja-reborn/reapps/commit/a9efa3d))
- **security:** address CodeQL findings ([#26](https://github.com/fundacja-reborn/reapps/pull/26))

## 0.1.3 (2026-04-22)

### 🩹 Fixes

- **auth:** handle 2FA in re-auth flow and serialize refresh across tabs ([aca2cf3](https://github.com/fundacja-reborn/reapps/commit/aca2cf3))
- **notes:** mark sync_status pending on every local mutation ([92eed2a](https://github.com/fundacja-reborn/reapps/commit/92eed2a))
- **notes:** keep sync_status pending when entity mutated during push ([1cb907f](https://github.com/fundacja-reborn/reapps/commit/1cb907f))
- **notes:** serialize per-entity push ops and intent-check delete/restore ([2aa7bac](https://github.com/fundacja-reborn/reapps/commit/2aa7bac))
- **notes:** propagate soft-delete and restore across devices ([5e01b7c](https://github.com/fundacja-reborn/reapps/commit/5e01b7c))

## 0.1.2 (2026-04-21)

### 🩹 Fixes

- **auth:** recover from master key / IDB ciphertext mismatch ([76d2281](https://github.com/fundacja-reborn/reapps/commit/76d2281))
- **release:** sync private workspace manifests in nx release ([dd424be](https://github.com/fundacja-reborn/reapps/commit/dd424be))
- **release:** add --specifier flag and release:patch/minor scripts ([a7ba4b8](https://github.com/fundacja-reborn/reapps/commit/a7ba4b8))
- **release:** detect conventional-commits bump across whole workspace ([3280f6e](https://github.com/fundacja-reborn/reapps/commit/3280f6e))
- **release:** decode spaces in repo path when resolving workspace root ([a2a7751](https://github.com/fundacja-reborn/reapps/commit/a2a7751))

## 0.1.1 (2026-04-21)

### 🩹 Fixes

- prevent ghost tasks after user switch in Task app ([ae70de0](https://github.com/fundacja-reborn/reapps/commit/ae70de0))
- renovate config — replace deprecated options ([20a9efd](https://github.com/fundacja-reborn/reapps/commit/20a9efd))
- prevent offline data loss in IndexedDB on key restore and notes sync ([6549d94](https://github.com/fundacja-reborn/reapps/commit/6549d94))
- suppress DEBUG logs in production browser console ([b7450a8](https://github.com/fundacja-reborn/reapps/commit/b7450a8))
- suppress DEBUG/INFO logs in production browser console ([768a7c1](https://github.com/fundacja-reborn/reapps/commit/768a7c1))
- **gitignore:** add .mailmap to ignore Git identity files ([af3ebca](https://github.com/fundacja-reborn/reapps/commit/af3ebca))
- **notes:** regenerate maskable icon with safe zone and clean up manifests ([e6e83b5](https://github.com/fundacja-reborn/reapps/commit/e6e83b5))
- **pwa:** prevent offline startup loading hangs ([5230411](https://github.com/fundacja-reborn/reapps/commit/5230411))
- **pwa:** switch service worker navigation to cache-first with SPA shell fallback ([3457557](https://github.com/fundacja-reborn/reapps/commit/3457557))
- **task:** stabilize offline auth bootstrap and session expiry handling ([6382f58](https://github.com/fundacja-reborn/reapps/commit/6382f58))
- **task:** resolve PWA offline startup redirect loop and false offline screen ([ccc94fd](https://github.com/fundacja-reborn/reapps/commit/ccc94fd))
- **task:** remove dead server load blocking PWA offline cold start ([db688a6](https://github.com/fundacja-reborn/reapps/commit/db688a6))
- **task:** restore offline session from persisted credentials ([b59b664](https://github.com/fundacja-reborn/reapps/commit/b59b664))
- **task:** eliminate offline cold-start race that redirected to login ([8eb8e40](https://github.com/fundacja-reborn/reapps/commit/8eb8e40))
- **task:** remove redundant onStorageInit from E2E restore path ([5107ddd](https://github.com/fundacja-reborn/reapps/commit/5107ddd))
- **task:** sync pending offline ops on PWA cold start ([161aa21](https://github.com/fundacja-reborn/reapps/commit/161aa21))

## 0.1.0 (2026-04-20)

This was a version bump only, there were no code changes.