-- 基线 BOSS 目录：保留原有 15 个 BOSS，供新部署与线上新增 BOSS 共用。
-- 只包含游戏内容（分组/BOSS），不包含任何玩家、账号、角色或车次数据。

INSERT INTO boss_group (created_at, updated_at, name, note, sort_order)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '原初世界', NULL, 1
 WHERE NOT EXISTS (SELECT 1 FROM boss_group WHERE name = '原初世界');

INSERT INTO boss_group (created_at, updated_at, name, note, sort_order)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '神秘河', NULL, 2
 WHERE NOT EXISTS (SELECT 1 FROM boss_group WHERE name = '神秘河');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '神选者塞伦', NULL, 1, 'H', (SELECT id FROM boss_group WHERE name = '原初世界'), 'seren', 'N,H,EX', NULL, 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '神选者塞伦');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '监视者卡尔洛斯', '', 2, 'EX', (SELECT id FROM boss_group WHERE name = '原初世界'), 'kalos', 'E,N,C,EX', NULL, 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '监视者卡尔洛斯');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 3, 1, '最初的对抗者', NULL, 3, 'N', (SELECT id FROM boss_group WHERE name = '原初世界'), 'adversary', 'E,N,H,EX', NULL, 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '最初的对抗者');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '卡琳', NULL, 4, 'EX', (SELECT id FROM boss_group WHERE name = '原初世界'), 'kaling', 'E,N,H,EX', NULL, 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '卡琳');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 3, 1, '灿烂的凶星', '', 5, 'N', (SELECT id FROM boss_group WHERE name = '原初世界'), 'evilstar', 'N,H', NULL, 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '灿烂的凶星');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 3, 1, '林波', NULL, 6, 'N', (SELECT id FROM boss_group WHERE name = '原初世界'), 'limbo', 'N,H', NULL, 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '林波');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '斯乌', '', 1, 'EX', (SELECT id FROM boss_group WHERE name = '神秘河'), 'lotus', 'N,H,EX', NULL, 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '斯乌');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '戴米安', NULL, 2, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'damien', 'N,H', 'mystic-7', 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '戴米安');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '绿水灵王', NULL, 3, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'slimeking', 'N,H,C', 'mystic-7', 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '绿水灵王');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '老黑能量车', NULL, 4, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'blackmage', 'H,EX', NULL, 1
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '老黑能量车');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '路西德', NULL, 5, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'lucid', 'E,N,H', 'mystic-7', 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '路西德');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '威尔', NULL, 6, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'will', 'E,N,H', 'mystic-7', 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '威尔');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '至暗魔晶', NULL, 7, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'gloom', 'N,C,H', 'mystic-7', 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '至暗魔晶');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '觉醒希拉', NULL, 8, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'hilla', 'N,H', 'mystic-7', 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '觉醒希拉');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 6, 1, '敦凯尔', NULL, 9, 'H', (SELECT id FROM boss_group WHERE name = '神秘河'), 'darknell', 'N,H', 'mystic-7', 0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '敦凯尔');

-- 新部署时 0003 先建了原初世界并把两个新 BOSS 放在 1/2；这里把新 BOSS 挪到原有 BOSS 之后。
UPDATE boss SET sort_order = (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM boss
  WHERE group_id = (SELECT id FROM boss_group WHERE name = '原初世界'))
 WHERE name = '贝罗娜'
   AND sort_order <= (SELECT COALESCE(MAX(sort_order), 0) FROM boss
     WHERE group_id = (SELECT id FROM boss_group WHERE name = '原初世界') AND name NOT IN ('贝罗娜', '瓦尔德里克斯'));
UPDATE boss SET sort_order = (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM boss
  WHERE group_id = (SELECT id FROM boss_group WHERE name = '原初世界'))
 WHERE name = '瓦尔德里克斯'
   AND sort_order <= (SELECT COALESCE(MAX(sort_order), 0) FROM boss
     WHERE group_id = (SELECT id FROM boss_group WHERE name = '原初世界') AND name <> '瓦尔德里克斯');
