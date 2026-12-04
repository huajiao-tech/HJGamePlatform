CREATE TABLE IF NOT EXISTS demo_lobby_state (
    app_id VARBINARY(8) NOT NULL,
    document MEDIUMBLOB NOT NULL,
    PRIMARY KEY (app_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
