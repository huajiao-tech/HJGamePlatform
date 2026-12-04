CREATE TABLE IF NOT EXISTS gp_schema (
  version INT NOT NULL PRIMARY KEY,
  digest CHAR(64) CHARACTER SET ascii NOT NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_runtime (
  environment VARBINARY(16) NOT NULL PRIMARY KEY,
  release_id VARBINARY(128) NOT NULL,
  epoch BIGINT UNSIGNED NOT NULL,
  maintenance BOOLEAN NOT NULL,
  control_not_before BIGINT NOT NULL DEFAULT 0
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_applications (
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  document BLOB NOT NULL,
  PRIMARY KEY(environment,app_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_subjects (
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  uid VARBINARY(200) NOT NULL,
  subject_id VARBINARY(64) NOT NULL,
  PRIMARY KEY(environment,app_id,uid),
  UNIQUE KEY uniq_subject(subject_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_rooms (
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  mg_id VARBINARY(20) NOT NULL,
  room_id VARBINARY(128) NOT NULL,
  internal_id VARBINARY(64) NOT NULL,
  PRIMARY KEY(environment,app_id,mg_id,room_id),
  UNIQUE KEY uniq_internal(internal_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_sessions (
  session_id VARBINARY(64) NOT NULL PRIMARY KEY,
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  ticket_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  state VARCHAR(16) NOT NULL,
  epoch BIGINT UNSIGNED NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  expires_ms BIGINT NOT NULL,
  document BLOB NOT NULL,
  encrypted_token BLOB NOT NULL,
  UNIQUE KEY uniq_ticket(ticket_hash),
  KEY idx_app_sessions(environment,app_id,state)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_nonces (
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  direction VARBINARY(32) NOT NULL,
  nonce VARBINARY(128) NOT NULL,
  expires_ms BIGINT NOT NULL,
  PRIMARY KEY(environment,app_id,direction,nonce),
  KEY idx_nonce_expiry(expires_ms)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_outbox (
  sequence BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id VARBINARY(128) NOT NULL,
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  internal_room VARBINARY(64) NOT NULL,
  kind VARBINARY(32) NOT NULL,
  body LONGBLOB NOT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  created_ms BIGINT NOT NULL,
  next_ms BIGINT NOT NULL,
  delivered_ms BIGINT NOT NULL DEFAULT 0,
  UNIQUE KEY uniq_event(event_id),
  KEY idx_due(state,next_ms),
  KEY idx_room_order(internal_room,sequence)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  environment VARBINARY(16) NOT NULL,
  action VARBINARY(64) NOT NULL,
  target VARBINARY(128) NOT NULL,
  actor VARBINARY(128) NOT NULL,
  reason VARBINARY(512) NOT NULL DEFAULT '',
  created_ms BIGINT NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS gp_rounds (
  match_id VARBINARY(64) NOT NULL PRIMARY KEY,
  internal_room VARBINARY(64) NOT NULL,
  started_ms BIGINT NOT NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_presence (
  connection_id VARBINARY(64) NOT NULL PRIMARY KEY,
  internal_room VARBINARY(64) NOT NULL,
  subject_id VARBINARY(64) NOT NULL,
  expires_ms BIGINT NOT NULL,
  KEY idx_presence_room(internal_room,expires_ms),
  KEY idx_presence_expiry(expires_ms)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_room_counts (
  internal_room VARBINARY(64) NOT NULL PRIMARY KEY,
  player_total INT NOT NULL,
  ob_total INT NOT NULL
) ENGINE=InnoDB;
