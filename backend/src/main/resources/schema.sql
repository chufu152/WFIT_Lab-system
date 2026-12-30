CREATE TABLE IF NOT EXISTS lab_account (
  username VARCHAR(80) COLLATE utf8mb4_bin PRIMARY KEY,
  password_hash VARCHAR(100) NOT NULL,
  role_name VARCHAR(16) NOT NULL,
  CHECK (role_name IN ('ADMIN','TEACHER','STUDENT','WORKER'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS lab_record (
  id CHAR(36) PRIMARY KEY,
  kind VARCHAR(20) NOT NULL,
  owner_name VARCHAR(80) NOT NULL,
  state_name VARCHAR(30) NOT NULL,
  payload JSON NOT NULL,
  version BIGINT NOT NULL DEFAULT 1,
  added_at TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6),
  INDEX by_owner(kind,owner_name),
  INDEX by_state(kind,state_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- MySQL 8.0 没有统一的 ADD COLUMN IF NOT EXISTS 语法，兼容已有数据库。
-- 多实例同时启动时用数据库命名锁串行化版本迁移；锁随脚本会话释放。
SELECT GET_LOCK(CONCAT('wfit_schema:', LEFT(SHA2(DATABASE(), 256), 32)), 60) INTO @wfit_schema_lock;
SET @wfit_version_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lab_record' AND COLUMN_NAME='version'
);
SET @wfit_version_sql = IF(@wfit_schema_lock=1 AND @wfit_version_column=0,
  'ALTER TABLE lab_record ADD COLUMN version BIGINT NOT NULL DEFAULT 1',
  'SELECT 1'
);
PREPARE wfit_version_stmt FROM @wfit_version_sql;
EXECUTE wfit_version_stmt;
DEALLOCATE PREPARE wfit_version_stmt;
DO RELEASE_LOCK(CONCAT('wfit_schema:', LEFT(SHA2(DATABASE(), 256), 32)));
CREATE TABLE IF NOT EXISTS lab_file (
  record_id CHAR(36) PRIMARY KEY,
  ciphertext MEDIUMBLOB NOT NULL,
  FOREIGN KEY(record_id) REFERENCES lab_record(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS lab_mutex (
  lock_key VARCHAR(200) COLLATE utf8mb4_bin PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS lab_idempotency (
  actor_name VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
  scope_name VARCHAR(240) COLLATE utf8mb4_bin NOT NULL,
  request_key VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status_code INT NULL,
  response_json LONGTEXT NULL,
  created_at TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY(actor_name,scope_name,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS lab_progress (
  event_id CHAR(36) PRIMARY KEY,
  record_id CHAR(36) NOT NULL,
  actor_name VARCHAR(80) NOT NULL,
  feedback VARCHAR(4000) NOT NULL,
  created_at TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6),
  INDEX by_record(record_id,created_at,event_id),
  FOREIGN KEY(record_id) REFERENCES lab_record(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- 旧版本的全局锁行仅保留用于兼容既有数据库；当前写入路径不再使用。
CREATE TABLE IF NOT EXISTS lab_lock (id INT PRIMARY KEY) ENGINE=InnoDB;
INSERT IGNORE INTO lab_lock(id) VALUES (1);

CREATE TABLE IF NOT EXISTS lab_disabled (
  username VARCHAR(80) COLLATE utf8mb4_bin PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS lab_session (
  jti CHAR(36) PRIMARY KEY,
  username VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
  role_name VARCHAR(16) NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  INDEX session_expiry(expires_at), INDEX session_user(username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS lab_login_limit (
  bucket VARCHAR(100) COLLATE utf8mb4_bin PRIMARY KEY,
  attempts INT NOT NULL, deadline TIMESTAMP(6) NOT NULL,
  INDEX limit_expiry(deadline)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS lab_maintenance (id INT PRIMARY KEY) ENGINE=InnoDB;
INSERT IGNORE INTO lab_maintenance VALUES(1);

-- Serialize additive migrations across nodes. Fail startup if the lock cannot be acquired.
SELECT GET_LOCK(CONCAT('wfit_indexes:',LEFT(SHA2(DATABASE(),256),32)),60) INTO @idx_lock;
SET @migration = IF(@idx_lock=1,'SELECT 1','SELECT * FROM wfit_migration_lock_failed');
PREPARE migration FROM @migration;
EXECUTE migration;
DEALLOCATE PREPARE migration;
SET @migration=IF(EXISTS(SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lab_idempotency' AND INDEX_NAME='idx_expiry'),'SELECT 1','ALTER TABLE lab_idempotency ADD INDEX idx_expiry(created_at)');
PREPARE migration FROM @migration;
EXECUTE migration;
DEALLOCATE PREPARE migration;
SET @migration=IF(EXISTS(SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lab_record' AND INDEX_NAME='idx_kind_time'),'SELECT 1','ALTER TABLE lab_record ADD INDEX idx_kind_time(kind,added_at DESC,id DESC), ADD INDEX idx_owner_time(kind,owner_name,added_at DESC,id DESC)');
PREPARE migration FROM @migration;
EXECUTE migration;
DEALLOCATE PREPARE migration;
SET @migration=IF(EXISTS(SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lab_record' AND INDEX_NAME='idx_lab'),'SELECT 1','ALTER TABLE lab_record ADD COLUMN room_hash BINARY(32) GENERATED ALWAYS AS (UNHEX(SHA2(JSON_UNQUOTE(JSON_EXTRACT(payload,''$.lab'')),256))) VIRTUAL, ADD INDEX idx_lab(room_hash,kind)');
PREPARE migration FROM @migration;
EXECUTE migration;
DEALLOCATE PREPARE migration;
DO RELEASE_LOCK(CONCAT('wfit_indexes:',LEFT(SHA2(DATABASE(),256),32)));
