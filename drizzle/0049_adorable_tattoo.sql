CREATE TABLE `notification_job_alerts` (
	`job_id` integer NOT NULL,
	`candidate_fingerprint` text NOT NULL,
	`delivery_id` text,
	PRIMARY KEY(`job_id`, `candidate_fingerprint`),
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`delivery_id`) REFERENCES `notification_deliveries`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `notification_job_alerts_delivery_idx` ON `notification_job_alerts` (`delivery_id`);--> statement-breakpoint
ALTER TABLE `notification_deliveries` ADD `title` text;--> statement-breakpoint
ALTER TABLE `notification_deliveries` ADD `body` text;--> statement-breakpoint
ALTER TABLE `notification_deliveries` ADD `destination_path` text;