-- Row Level Security: the context function and the policies of all 18 tables.
--
-- PLANNED, NOT APPLIED: no migration enables this yet. The integration suite in
-- this directory applies the file to its own throwaway database, so the contexts
-- the applications declare (forUser, forLogin, forRefreshToken, forShareSlug,
-- forJob in ../scoped.ts) are tested against the policies they are meant for.
-- The policies ship as migrations in later steps; this file then goes away.
--
-- No role names here: a policy without TO applies to every role that is neither
-- the table owner nor a superuser. Roles and grants are provisioned separately.

-- Value of the declared context when its kind matches, NULL for another kind,
-- an error when the transaction declared none (a missing context must never read as "no rows").
CREATE FUNCTION reapps_ctx(kind text) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE
  declared text := NULLIF(current_setting('reapps.ctx_kind', true), '');
BEGIN
  IF declared IS NULL THEN
    RAISE EXCEPTION 'reapps: query without a declared context'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF declared = kind THEN
    RETURN NULLIF(current_setting('reapps.ctx_value', true), '');
  END IF;
  RETURN NULL;
END $$;

-- A policy on "Folder" cannot query "Folder" in a subquery (Postgres reports infinite
-- recursion), so the parent check goes through a function. It runs with the caller's
-- rights: the inner read is itself filtered by the "Folder" policy, so it answers
-- "does the current account own this folder".
CREATE FUNCTION reapps_owns_folder(p_id text) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM "Folder" WHERE id = p_id);
END $$;

-- ===================== Group A: content =====================

ALTER TABLE "Folder" ENABLE ROW LEVEL SECURITY;
CREATE POLICY folder_owner ON "Folder" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (
    user_id = (SELECT reapps_ctx('user'))
    AND (parent_id IS NULL OR reapps_owns_folder(parent_id))
  );

ALTER TABLE "Note" ENABLE ROW LEVEL SECURITY;
CREATE POLICY note_owner ON "Note" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (
    user_id = (SELECT reapps_ctx('user'))
    AND (folder_id IS NULL OR EXISTS (
      SELECT 1 FROM "Folder" f WHERE f.id = "Note".folder_id AND f.user_id = "Note".user_id
    ))
  );

ALTER TABLE "NoteVersion" ENABLE ROW LEVEL SECURITY;
CREATE POLICY note_version_owner ON "NoteVersion" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (
    user_id = (SELECT reapps_ctx('user'))
    AND EXISTS (
      SELECT 1 FROM "Note" n WHERE n.id = "NoteVersion".note_id AND n.user_id = "NoteVersion".user_id
    )
  );

ALTER TABLE "Tag" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tag_owner ON "Tag" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));

ALTER TABLE "SavedSearch" ENABLE ROW LEVEL SECURITY;
CREATE POLICY saved_search_owner ON "SavedSearch" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (
    user_id = (SELECT reapps_ctx('user'))
    AND (folder_id IS NULL OR EXISTS (
      SELECT 1 FROM "Folder" f WHERE f.id = "SavedSearch".folder_id AND f.user_id = "SavedSearch".user_id
    ))
  );

ALTER TABLE "TaskList" ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_list_owner ON "TaskList" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));

ALTER TABLE "Task" ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_owner ON "Task" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (
    user_id = (SELECT reapps_ctx('user'))
    AND EXISTS (
      SELECT 1 FROM "TaskList" l WHERE l.id = "Task".task_list_id AND l.user_id = "Task".user_id
    )
  );

-- No user_id column: the owner is the owner of the task.
ALTER TABLE "SubTask" ENABLE ROW LEVEL SECURITY;
CREATE POLICY sub_task_owner ON "SubTask" FOR ALL
  USING (EXISTS (
    SELECT 1 FROM "Task" t WHERE t.id = "SubTask".task_id AND t.user_id = (SELECT reapps_ctx('user'))
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "Task" t WHERE t.id = "SubTask".task_id AND t.user_id = (SELECT reapps_ctx('user'))
  ));

ALTER TABLE "UserSettings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_settings_owner ON "UserSettings" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));

-- ===================== Group B: account, sessions, shares, push =====================

ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_owner ON "User" FOR ALL
  USING (id = (SELECT reapps_ctx('user')))
  WITH CHECK (id = (SELECT reapps_ctx('user')));
-- Sign-in and registration know only the account name they were given.
CREATE POLICY user_login_select ON "User" FOR SELECT
  USING (username = (SELECT reapps_ctx('login')));
CREATE POLICY user_login_insert ON "User" FOR INSERT
  WITH CHECK (username = (SELECT reapps_ctx('login')));

ALTER TABLE "UserSession" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_session_owner ON "UserSession" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));

ALTER TABLE "RefreshToken" ENABLE ROW LEVEL SECURITY;
CREATE POLICY refresh_token_owner ON "RefreshToken" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (
    user_id = (SELECT reapps_ctx('user'))
    AND (session_id IS NULL OR EXISTS (
      SELECT 1 FROM "UserSession" s
      WHERE s.id = "RefreshToken".session_id AND s.user_id = "RefreshToken".user_id
    ))
  );
-- Refresh and sign-out present the token itself; it names the account.
CREATE POLICY refresh_token_by_token ON "RefreshToken" FOR SELECT
  USING (token = (SELECT reapps_ctx('refresh_token')));

ALTER TABLE "RecoveryCode" ENABLE ROW LEVEL SECURITY;
CREATE POLICY recovery_code_owner ON "RecoveryCode" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));

ALTER TABLE "TwoFactorAuth" ENABLE ROW LEVEL SECURITY;
CREATE POLICY two_factor_auth_owner ON "TwoFactorAuth" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));

ALTER TABLE "IdempotencyKey" ENABLE ROW LEVEL SECURITY;
CREATE POLICY idempotency_key_owner ON "IdempotencyKey" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));
-- Lazy cleanup: expired rows of any account, nothing else.
CREATE POLICY idempotency_key_cleanup_select ON "IdempotencyKey" FOR SELECT
  USING ((SELECT reapps_ctx('job')) = 'cleanup' AND expires_at < now());
CREATE POLICY idempotency_key_cleanup_delete ON "IdempotencyKey" FOR DELETE
  USING ((SELECT reapps_ctx('job')) = 'cleanup' AND expires_at < now());

ALTER TABLE "SharedSnapshot" ENABLE ROW LEVEL SECURITY;
CREATE POLICY shared_snapshot_owner ON "SharedSnapshot" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));
-- Public read of one share: the visitor knows the slug.
CREATE POLICY shared_snapshot_by_slug_select ON "SharedSnapshot" FOR SELECT
  USING (slug = (SELECT reapps_ctx('share_slug')));
CREATE POLICY shared_snapshot_by_slug_update ON "SharedSnapshot" FOR UPDATE
  USING (slug = (SELECT reapps_ctx('share_slug')))
  WITH CHECK (slug = (SELECT reapps_ctx('share_slug')));
-- Lazy cleanup: expired shares and shares revoked more than 24 hours ago.
CREATE POLICY shared_snapshot_cleanup_select ON "SharedSnapshot" FOR SELECT
  USING (
    (SELECT reapps_ctx('job')) = 'cleanup'
    AND (expires_at < now() OR revoked_at < now() - interval '24 hours')
  );
CREATE POLICY shared_snapshot_cleanup_delete ON "SharedSnapshot" FOR DELETE
  USING (
    (SELECT reapps_ctx('job')) = 'cleanup'
    AND (expires_at < now() OR revoked_at < now() - interval '24 hours')
  );

ALTER TABLE "UserWebPushSubscription" ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_web_push_subscription_owner ON "UserWebPushSubscription" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (user_id = (SELECT reapps_ctx('user')));
-- Push delivery job: reads the keys, deactivates dead subscriptions.
CREATE POLICY user_web_push_subscription_push_select ON "UserWebPushSubscription" FOR SELECT
  USING ((SELECT reapps_ctx('job')) = 'push');
CREATE POLICY user_web_push_subscription_push_update ON "UserWebPushSubscription" FOR UPDATE
  USING ((SELECT reapps_ctx('job')) = 'push')
  WITH CHECK ((SELECT reapps_ctx('job')) = 'push');

ALTER TABLE "PushSchedule" ENABLE ROW LEVEL SECURITY;
CREATE POLICY push_schedule_owner ON "PushSchedule" FOR ALL
  USING (user_id = (SELECT reapps_ctx('user')))
  WITH CHECK (
    user_id = (SELECT reapps_ctx('user'))
    AND EXISTS (
      SELECT 1 FROM "UserWebPushSubscription" s
      WHERE s.id = "PushSchedule".subscription_id AND s.user_id = "PushSchedule".user_id
    )
  );
-- Push delivery job: due rows of every account, marks them sent or failed, purges old ones.
CREATE POLICY push_schedule_push_select ON "PushSchedule" FOR SELECT
  USING ((SELECT reapps_ctx('job')) = 'push');
CREATE POLICY push_schedule_push_update ON "PushSchedule" FOR UPDATE
  USING ((SELECT reapps_ctx('job')) = 'push')
  WITH CHECK ((SELECT reapps_ctx('job')) = 'push');
CREATE POLICY push_schedule_push_delete ON "PushSchedule" FOR DELETE
  USING ((SELECT reapps_ctx('job')) = 'push');
