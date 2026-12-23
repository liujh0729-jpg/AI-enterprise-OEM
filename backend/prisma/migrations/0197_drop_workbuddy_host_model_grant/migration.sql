-- Bot 主机·平台模型授权下线：删除遗留表 workbuddy_host_model_grants（生产代码已无引用）。
-- 历史数据须先导出备份：backend/scripts/export-workbuddy-host-model-grants.ts
-- 该表无外键指向，也无其它表引用它；索引随表一并删除。
DROP TABLE IF EXISTS `workbuddy_host_model_grants`;
