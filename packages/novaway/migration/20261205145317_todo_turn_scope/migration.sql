CREATE TABLE `todo_new` (
	`session_id` text NOT NULL,
	`goal_id` text,
	`scope_id` text DEFAULT 'legacy' NOT NULL,
	`content` text NOT NULL,
	`status` text NOT NULL,
	`priority` text NOT NULL,
	`position` integer NOT NULL,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL,
	PRIMARY KEY(`session_id`, `scope_id`, `position`),
	FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `todo_new` (`session_id`, `goal_id`, `scope_id`, `content`, `status`, `priority`, `position`, `time_created`, `time_updated`)
SELECT `session_id`, `goal_id`, CASE WHEN `goal_id` IS NULL THEN 'legacy' ELSE 'goal:' || `goal_id` END,
       `content`, `status`, `priority`, `position`, `time_created`, `time_updated`
FROM `todo`;
--> statement-breakpoint
DROP TABLE `todo`;
--> statement-breakpoint
ALTER TABLE `todo_new` RENAME TO `todo`;
--> statement-breakpoint
CREATE INDEX `todo_session_idx` ON `todo` (`session_id`);
--> statement-breakpoint
CREATE INDEX `todo_session_scope_idx` ON `todo` (`session_id`, `scope_id`);
