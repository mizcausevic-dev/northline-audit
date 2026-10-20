CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  seed_url text NOT NULL,
  origin text NOT NULL,
  settings jsonb NOT NULL,
  authorization_statement text,
  authorization_confirmed_at timestamptz,
  authorization_confirmed_by uuid REFERENCES users(id),
  verification_token text,
  domain_verified_at timestamptz,
  domain_verified_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_org_idx ON projects (organization_id, created_at DESC);

CREATE TABLE url_inventory (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url text NOT NULL,
  url_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, url_key)
);

CREATE TABLE crawl_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN (
    'queued', 'running', 'cancel_requested', 'cancelled', 'completed', 'completed_limited', 'failed'
  )),
  trigger text NOT NULL CHECK (trigger IN ('manual', 'schedule', 'retry')),
  config jsonb NOT NULL,
  scope_fingerprint text NOT NULL,
  pages_discovered integer NOT NULL DEFAULT 0,
  pages_fetched integer NOT NULL DEFAULT 0,
  pages_failed integer NOT NULL DEFAULT 0,
  pages_skipped integer NOT NULL DEFAULT 0,
  queue_depth integer NOT NULL DEFAULT 0,
  incomplete boolean NOT NULL DEFAULT false,
  incomplete_reason text,
  robots_status text,
  robots_warning text,
  error text,
  job_id text,
  attempts integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crawl_runs_project_idx ON crawl_runs (project_id, created_at DESC);
CREATE INDEX crawl_runs_org_idx ON crawl_runs (organization_id, created_at DESC);

CREATE TABLE crawl_frontier (
  crawl_run_id uuid NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  url_key text NOT NULL,
  requested_url text NOT NULL,
  depth integer NOT NULL,
  discovered_from text,
  state text NOT NULL CHECK (state IN ('queued', 'in_flight', 'done', 'skipped')),
  PRIMARY KEY (crawl_run_id, url_key)
);
CREATE INDEX crawl_frontier_state_idx ON crawl_frontier (crawl_run_id, state, depth);

CREATE TABLE pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crawl_run_id uuid NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  url_key text NOT NULL,
  requested_url text NOT NULL,
  final_url text,
  status_code integer,
  redirect_chain jsonb NOT NULL DEFAULT '[]'::jsonb,
  fetch_ms integer,
  response_headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  title text,
  meta_description text,
  headings jsonb NOT NULL DEFAULT '[]'::jsonb,
  canonical_url text,
  meta_robots text,
  x_robots_tag text,
  content_type text,
  fetch_error text,
  skip_reason text,
  extraction_limitations jsonb NOT NULL DEFAULT '[]'::jsonb,
  parsed boolean NOT NULL DEFAULT false,
  depth integer NOT NULL DEFAULT 0,
  discovered_from text,
  body_sha256 text,
  fetched_at timestamptz,
  UNIQUE (crawl_run_id, url_key)
);
CREATE INDEX pages_run_idx ON pages (crawl_run_id, requested_url);
CREATE INDEX pages_org_idx ON pages (organization_id);

CREATE TABLE page_links (
  id bigserial PRIMARY KEY,
  crawl_run_id uuid NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  from_url text NOT NULL,
  raw_href text NOT NULL,
  to_url text NOT NULL,
  to_url_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('internal', 'external')),
  anchor_text text,
  rel text
);
CREATE INDEX page_links_run_idx ON page_links (crawl_run_id);
CREATE INDEX page_links_to_idx ON page_links (crawl_run_id, to_url_key);

CREATE TABLE page_images (
  id bigserial PRIMARY KEY,
  crawl_run_id uuid NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  page_url text NOT NULL,
  src text NOT NULL,
  resolved_url text,
  alt_attribute_present boolean NOT NULL,
  alt_text text,
  empty_alt boolean NOT NULL DEFAULT false
);
CREATE INDEX page_images_page_idx ON page_images (page_id);

CREATE TABLE issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crawl_run_id uuid NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  rule_id text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  severity_rationale text NOT NULL,
  summary text NOT NULL,
  detection_rule text NOT NULL,
  limitations text NOT NULL,
  fingerprint text NOT NULL,
  affected_urls jsonb NOT NULL,
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (crawl_run_id, fingerprint)
);
CREATE INDEX issues_run_idx ON issues (crawl_run_id, severity);
CREATE INDEX issues_project_fp_idx ON issues (project_id, fingerprint);

CREATE TABLE remediations (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  rule_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('open', 'in_progress', 'fixed', 'accepted')),
  note text,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, fingerprint)
);

CREATE TABLE activity_log (
  id bigserial PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id uuid,
  actor_user_id uuid,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_org_idx ON activity_log (organization_id, created_at DESC);

CREATE TABLE schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cron_expression text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_skip_reason text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX schedules_due_idx ON schedules (enabled, next_run_at);

CREATE TABLE crawl_events (
  id bigserial PRIMARY KEY,
  crawl_run_id uuid NOT NULL REFERENCES crawl_runs(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  level text NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
  message text NOT NULL,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crawl_events_run_idx ON crawl_events (crawl_run_id, id);

CREATE TABLE service_heartbeats (
  service text PRIMARY KEY,
  beat_at timestamptz NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb
);
