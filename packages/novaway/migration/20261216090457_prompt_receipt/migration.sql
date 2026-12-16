CREATE TABLE `prompt_receipt` (
	`message_id` text PRIMARY KEY,
	`session_id` text NOT NULL,
	`digest` text NOT NULL,
	`time_created` integer NOT NULL,
	CONSTRAINT `fk_prompt_receipt_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `prompt_receipt_session_idx` ON `prompt_receipt` (`session_id`);