ALTER TABLE `goal` ADD `paused_at` integer;
--> statement-breakpoint
ALTER TABLE `goal` ADD `paused_duration_ms` integer DEFAULT 0 NOT NULL;
