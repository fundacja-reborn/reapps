-- Row Level Security, part 1 of 2: the context function and the policies of the
-- content tables (notes, folders, tags, saved searches, versions, task lists,
-- tasks, subtasks, settings). Account, session, share and push tables follow in
-- a later migration.
--
-- The applications declare who a query acts for (packages/database/src/scoped.ts);
-- these policies make the database refuse rows of another account even when a
-- query forgets its user_id filter. They use only what the server already sees
-- (user_id): nothing here reads or needs user content.
--
-- No role names here: a policy without TO applies to every role that is neither
-- the table owner nor a superuser. The runtime role and its grants are set up
-- after the migrations (packages/database/src/provision-role.ts). An application
-- that still connects as the owner is not affected by this migration.
--
-- To take one table out again: ALTER TABLE "<table>" DISABLE ROW LEVEL SECURITY;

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
