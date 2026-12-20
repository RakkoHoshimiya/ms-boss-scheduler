-- 原初世界周常 BOSS：贝罗娜（Bellona）与瓦尔德里克斯（Baldrix / 人马）
-- 两者均为周 CD（monthly=0）、最多 3 人、非融合车。
-- 本迁移只补充游戏内容，不包含任何玩家/账号/车次数据。

INSERT INTO boss_group (created_at, updated_at, name, note, sort_order)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       '原初世界',
       NULL,
       COALESCE((SELECT MAX(sort_order) FROM boss_group), 0) + 1
 WHERE NOT EXISTS (SELECT 1 FROM boss_group WHERE name = '原初世界');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       3,
       1,
       '贝罗娜',
       '周常 BOSS，最多 3 人',
       COALESCE((SELECT MAX(sort_order) FROM boss
                  WHERE group_id = (SELECT id FROM boss_group WHERE name = '原初世界')), 0) + 1,
       'H',
       (SELECT id FROM boss_group WHERE name = '原初世界'),
       'bellona',
       'E,N,H',
       NULL,
       0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '贝罗娜');

INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier,
                  group_id, icon_key, tiers, combo_key, monthly)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       3,
       1,
       '瓦尔德里克斯',
       '人马；周常 BOSS，最多 3 人',
       COALESCE((SELECT MAX(sort_order) FROM boss
                  WHERE group_id = (SELECT id FROM boss_group WHERE name = '原初世界')), 0) + 1,
       'H',
       (SELECT id FROM boss_group WHERE name = '原初世界'),
       'baldrix',
       'N,H',
       NULL,
       0
 WHERE NOT EXISTS (SELECT 1 FROM boss WHERE name = '瓦尔德里克斯');
