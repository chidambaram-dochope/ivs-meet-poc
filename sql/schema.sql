CREATE TABLE IF NOT EXISTS users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  email         VARCHAR(190) NOT NULL UNIQUE,
  display_name  VARCHAR(100) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  last_seen     DATETIME NULL,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until  DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS calls (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  caller_id     INT NOT NULL,
  callee_id     INT NOT NULL,
  status        ENUM('ringing','active','declined','missed','ended') NOT NULL DEFAULT 'ringing',
  stage_arn     VARCHAR(255) NULL,
  chat_room_arn VARCHAR(255) NULL,
  created_at    DATETIME NOT NULL,
  started_at    DATETIME NULL,
  ended_at      DATETIME NULL,
  INDEX idx_status (status),
  INDEX idx_caller (caller_id),
  INDEX idx_callee (callee_id),
  CONSTRAINT fk_calls_caller FOREIGN KEY (caller_id) REFERENCES users(id),
  CONSTRAINT fk_calls_callee FOREIGN KEY (callee_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS messages (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  call_id    INT NOT NULL,
  sender_id  INT NOT NULL,
  body       VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL,
  INDEX idx_call (call_id),
  CONSTRAINT fk_msg_call FOREIGN KEY (call_id) REFERENCES calls(id) ON DELETE CASCADE,
  CONSTRAINT fk_msg_sender FOREIGN KEY (sender_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
