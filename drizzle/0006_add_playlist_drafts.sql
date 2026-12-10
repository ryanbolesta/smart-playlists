CREATE TABLE `playlist_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`rules_json` text NOT NULL,
	`created_at` text NOT NULL
);
