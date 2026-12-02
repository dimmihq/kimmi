CREATE TABLE sourcemaps (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  release TEXT NOT NULL,
  name TEXT NOT NULL,
  base TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  data BYTEA NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE (project_id, release, name)
);
CREATE INDEX sourcemaps_base ON sourcemaps(project_id, base);
