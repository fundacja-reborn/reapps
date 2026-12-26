-- Row Level Security, part 2 of 2: the policies of the account, session, share
-- and push tables. With this migration every application table has row security
-- and at least one policy; the context function they call (reapps_ctx) came with
-- part 1 (20261226120000_row_security_content).
--
-- Most rows here belong to one account, like the content tables. Four paths have
-- no signed-in account yet or work across accounts, so they get a narrow policy
-- of their own instead of a role that bypasses row security:
--   login          sign-in and registration: the one account with that name
--   refresh_token  refresh and sign-out: the one row of the presented token
--   share_slug     public read of a share: the one row with that slug
--   job            push delivery (push tables) and lazy cleanup (expired rows only)
-- The applications declare these contexts in packages/database/src/scoped.ts.
--
-- The policies use only what the server already sees (ids, the account name, the
-- token, the slug, timestamps): nothing here reads or needs user content.
--
-- No role names here: a policy without TO applies to every role that is neither
-- the table owner nor a superuser. The runtime role and its grants are set up
-- after the migrations (packages/database/src/provision-role.ts), and from this
-- point on it is granted only tables that have a policy.
--
-- To take one table out again: ALTER TABLE "<table>" DISABLE ROW LEVEL SECURITY;
-- (the policies stay, so the runtime role keeps its access to the table).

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
