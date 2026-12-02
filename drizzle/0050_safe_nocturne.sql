ALTER TABLE `jobs` ADD `listing_updated_at` integer;--> statement-breakpoint
ALTER TABLE `jobs` ADD `activity_at` integer GENERATED ALWAYS AS (coalesce(listing_updated_at, discovered_at)) VIRTUAL;--> statement-breakpoint
CREATE INDEX `jobs_activity_id_idx` ON `jobs` (`activity_at`,`id`);--> statement-breakpoint
CREATE INDEX `jobs_listing_updated_at_idx` ON `jobs` (`listing_updated_at`);