CREATE TABLE people (
  project_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  traits TEXT NOT NULL,
  signed_up_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (project_id, external_id)
);

CREATE TABLE origins (
  project_id TEXT NOT NULL,
  visitor_key TEXT NOT NULL,
  at BIGINT NOT NULL,
  source TEXT NOT NULL,
  channel TEXT NOT NULL,
  campaign TEXT NOT NULL,
  landing TEXT NOT NULL,
  PRIMARY KEY (project_id, visitor_key)
);
