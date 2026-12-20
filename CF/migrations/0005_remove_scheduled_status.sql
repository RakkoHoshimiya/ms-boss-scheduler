-- 排班不再记录具体时间（时间沟通交给群聊），完成状态只保留「待打 / 已完成」。
-- scheduled 列保留以兼容旧库，但应用不再读写；CANCELED 旧数据统一归为 PLANNED。
UPDATE boss_run SET status = 'PLANNED' WHERE status = 'CANCELED';
UPDATE boss_run SET scheduled = NULL WHERE scheduled IS NOT NULL;
