ALTER TABLE `goal_budget` ADD `session_tokens_total` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
WITH RECURSIVE `session_tree`(`goal_id`, `session_id`) AS (
  SELECT `goal_id`, `session_id` FROM `goal_budget`
  UNION
  SELECT `session_tree`.`goal_id`, `session`.`id`
  FROM `session` JOIN `session_tree` ON `session`.`parent_id` = `session_tree`.`session_id`
), `session_totals` AS (
  SELECT `session_tree`.`goal_id`, SUM(
    `session`.`tokens_input` + `session`.`tokens_output` + `session`.`tokens_reasoning` +
    `session`.`tokens_cache_read` + `session`.`tokens_cache_write`
  ) AS `tokens_total`
  FROM `session_tree` JOIN `session` ON `session`.`id` = `session_tree`.`session_id`
  GROUP BY `session_tree`.`goal_id`
)
UPDATE `goal_budget`
SET `session_tokens_total` = COALESCE(
  (SELECT `session_totals`.`tokens_total` FROM `session_totals` WHERE `session_totals`.`goal_id` = `goal_budget`.`goal_id`),
  0
);
