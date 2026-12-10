-- AlterTable
ALTER TABLE `runs` ADD COLUMN `dry_run` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `day_minutes` INTEGER NULL;
