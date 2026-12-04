-- Car photos: up to 8 per car (file ids, the first is the cover). A model's photo (vehicle_models.photo_file_id)
-- stands in for cars without their own; cars with neither show an illustration of their body type and colour.
ALTER TABLE cars.vehicles ADD COLUMN photos jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD CONSTRAINT vehicles_photos_max CHECK (jsonb_typeof(photos) = 'array' AND jsonb_array_length(photos) <= 8);
