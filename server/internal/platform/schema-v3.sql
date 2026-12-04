CREATE TABLE IF NOT EXISTS gp_room_lifecycle (
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  mg_id VARBINARY(20) NOT NULL,
  room_id VARBINARY(128) NOT NULL,
  generation BIGINT UNSIGNED NOT NULL,
  state VARCHAR(16) NOT NULL,
  closed_response BLOB NOT NULL,
  updated_ms BIGINT NOT NULL,
  PRIMARY KEY(environment,app_id,mg_id,room_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS gp_server_request_receipts (
  environment VARBINARY(16) NOT NULL,
  app_id VARBINARY(64) NOT NULL,
  path VARBINARY(128) NOT NULL,
  request_id VARBINARY(128) NOT NULL,
  body_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  response BLOB NOT NULL,
  created_ms BIGINT NOT NULL,
  PRIMARY KEY(environment,app_id,path,request_id)
) ENGINE=InnoDB;
