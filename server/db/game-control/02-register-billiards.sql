-- Example billiards registration for an isolated test database.
SET NAMES utf8mb4 COLLATE utf8mb4_bin;
INSERT INTO gp_games(mg_id,game_key,document)
VALUES (20000001,'billiards',
JSON_OBJECT(
  'mg_id', '20000001',
  'game_key', 'billiards',
  'name', '桌球',
  'module', 'billiards',
  'module_version', '1',
  'platforms', JSON_ARRAY('android', 'ios', 'harmony'),
  'capabilities', JSON_ARRAY('game.billiards.core'),
  'content_game_id', 'billiards',
  'enabled', JSON_EXTRACT('true', '$'),
  'revision', 1
));
