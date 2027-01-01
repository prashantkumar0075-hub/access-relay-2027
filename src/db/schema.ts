/** Runs once per version, and can be run again safely. */
export const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sub text NOT NULL UNIQUE,
  email text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspace (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  ssojet_tenant_id text UNIQUE,
  sample boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS membership (
  workspace_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','operator','auditor')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

-- People an owner removed. They do not come back through their organisation, only by a new invite.
CREATE TABLE IF NOT EXISTS removed_member (
  workspace_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE IF NOT EXISTS invite (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','operator','auditor')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One agency working for one client. The client joins with a one-time code.
CREATE TABLE IF NOT EXISTS connection (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  client_id uuid REFERENCES workspace ON DELETE CASCADE,
  code_hash text UNIQUE,
  code_expires_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (client_id IS NULL OR client_id <> agency_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS connection_live_pair ON connection (agency_id, client_id) WHERE ended_at IS NULL AND client_id IS NOT NULL;

-- The agency's people who are given access to client systems. They need no login here.
CREATE TABLE IF NOT EXISTS person (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  name text NOT NULL,
  title text NOT NULL,
  left_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS handover (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connection ON DELETE CASCADE,
  agency_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES workspace ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES person ON DELETE CASCADE,
  person_name text NOT NULL,
  system text NOT NULL,
  access_level text NOT NULL,
  reason text NOT NULL,
  risk text NOT NULL CHECK (risk IN ('standard','high')),
  due_on timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('requested','approved','active','recalled','returned','closed','declined','withdrawn')),
  revision integer NOT NULL DEFAULT 1,
  grant_ref text,
  removal_ref text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS handover_agency ON handover (agency_id, status);
CREATE INDEX IF NOT EXISTS handover_client ON handover (client_id, status);
CREATE INDEX IF NOT EXISTS handover_person ON handover (person_id);

CREATE TABLE IF NOT EXISTS handover_event (
  handover_id uuid NOT NULL REFERENCES handover ON DELETE CASCADE,
  seq integer NOT NULL,
  at text NOT NULL,
  side text NOT NULL CHECK (side IN ('agency','client')),
  company text NOT NULL,
  actor text NOT NULL,
  actor_email text NOT NULL,
  actor_user_id uuid REFERENCES app_user ON DELETE SET NULL,
  action text NOT NULL,
  note text NOT NULL,
  prev text NOT NULL,
  digest text NOT NULL,
  PRIMARY KEY (handover_id, seq)
);

-- A repeated request with the same key returns the first answer instead of acting twice.
CREATE TABLE IF NOT EXISTS idempotency (
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  key text NOT NULL,
  fingerprint text NOT NULL,
  response text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS server_key (
  name text PRIMARY KEY,
  value text NOT NULL
);

-- Records are only ever added, also for the table's owner.
CREATE OR REPLACE FUNCTION refuse_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A deleted user account clears its link and nothing else.
  IF TG_OP = 'UPDATE' AND NEW.actor_user_id IS NULL AND to_jsonb(NEW) - 'actor_user_id' = to_jsonb(OLD) - 'actor_user_id' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'handover_event is append-only';
END $$;
DROP TRIGGER IF EXISTS handover_event_append_only ON handover_event;
CREATE TRIGGER handover_event_append_only BEFORE UPDATE OR DELETE ON handover_event FOR EACH ROW EXECUTE FUNCTION refuse_event_change();
DROP TRIGGER IF EXISTS handover_event_keep ON handover_event;
CREATE TRIGGER handover_event_keep BEFORE TRUNCATE ON handover_event FOR EACH STATEMENT EXECUTE FUNCTION refuse_event_change();

-- Row-level security. Requests made for a workspace run as access_relay_app, which
-- owns nothing, so a query that forgets its WHERE clause still sees one company only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'access_relay_app') THEN
    CREATE ROLE access_relay_app NOLOGIN;
  END IF;
  EXECUTE format('GRANT access_relay_app TO %I', current_user);
END $$;

CREATE OR REPLACE FUNCTION current_workspace() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.workspace', true), '')::uuid $$;

GRANT USAGE ON SCHEMA public TO access_relay_app;
GRANT SELECT ON app_user, workspace, membership, invite, connection, person, handover, handover_event TO access_relay_app;
GRANT INSERT, UPDATE ON invite, connection, person, handover TO access_relay_app;
GRANT INSERT ON handover_event TO access_relay_app;
GRANT UPDATE, DELETE ON membership TO access_relay_app;
GRANT DELETE ON invite TO access_relay_app;
GRANT INSERT ON removed_member TO access_relay_app;

ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE removed_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE invite ENABLE ROW LEVEL SECURITY;
ALTER TABLE connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE person ENABLE ROW LEVEL SECURITY;
ALTER TABLE handover ENABLE ROW LEVEL SECURITY;
ALTER TABLE handover_event ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_members ON membership;
CREATE POLICY own_members ON membership TO access_relay_app USING (workspace_id = current_workspace());
DROP POLICY IF EXISTS own_users ON app_user;
CREATE POLICY own_users ON app_user TO access_relay_app USING (EXISTS (SELECT 1 FROM membership m WHERE m.user_id = app_user.id));
DROP POLICY IF EXISTS own_invites ON invite;
CREATE POLICY own_invites ON invite TO access_relay_app USING (workspace_id = current_workspace());
DROP POLICY IF EXISTS own_removed ON removed_member;
CREATE POLICY own_removed ON removed_member TO access_relay_app USING (workspace_id = current_workspace());
DROP POLICY IF EXISTS own_people ON person;
CREATE POLICY own_people ON person TO access_relay_app USING (workspace_id = current_workspace());
DROP POLICY IF EXISTS either_side ON connection;
CREATE POLICY either_side ON connection TO access_relay_app USING (current_workspace() IN (agency_id, client_id));
DROP POLICY IF EXISTS self_and_partners ON workspace;
CREATE POLICY self_and_partners ON workspace TO access_relay_app
  USING (id = current_workspace() OR EXISTS (SELECT 1 FROM connection c WHERE workspace.id IN (c.agency_id, c.client_id)));
DROP POLICY IF EXISTS either_side ON handover;
CREATE POLICY either_side ON handover TO access_relay_app USING (current_workspace() IN (agency_id, client_id));
DROP POLICY IF EXISTS either_side ON handover_event;
CREATE POLICY either_side ON handover_event TO access_relay_app USING (EXISTS (SELECT 1 FROM handover h WHERE h.id = handover_id));
`
