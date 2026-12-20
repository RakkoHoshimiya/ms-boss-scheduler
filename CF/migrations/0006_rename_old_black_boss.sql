-- 把旧昵称「老黑能量车」统一为正式名称「黑魔法师」。
-- 该 BOSS 仍是按月刷新（monthly=1），只改显示名称，不影响车次与席位。
UPDATE boss
   SET name = '黑魔法师',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE name = '老黑能量车';
