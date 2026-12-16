-- 我的任务分组：个人任务 / 系统任务（与本地 AWBotDSH「我的任务」两页签同口径）
ALTER TABLE `my_tasks`
    ADD COLUMN `task_group` VARCHAR(8) NOT NULL DEFAULT 'personal';

CREATE INDEX `my_tasks_assignee_user_id_task_group_status_idx`
    ON `my_tasks`(`assignee_user_id`, `task_group`, `status`);
