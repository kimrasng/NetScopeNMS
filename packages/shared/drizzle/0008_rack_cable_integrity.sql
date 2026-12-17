UPDATE "racks" SET "site" = NULL WHERE btrim("site") = '';
--> statement-breakpoint
UPDATE "racks" SET "room" = NULL WHERE btrim("room") = '';
--> statement-breakpoint
DO $$
DECLARE duplicates text;
BEGIN
  SELECT string_agg(format('%s / %s / %s (%s racks)', coalesce(site, '(no site)'), coalesce(room, '(no room)'), name, n), '; ')
    INTO duplicates
    FROM (SELECT site, room, name, count(*) AS n FROM racks GROUP BY site, room, name HAVING count(*) > 1) d;
  IF duplicates IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate racks must be renamed or merged before upgrading: %', duplicates
      USING HINT = 'See README section "Duplicate racks" for the query and cleanup steps.';
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE "cable_suggestion_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger" varchar(10) NOT NULL,
	"user_id" uuid,
	"edges" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unmatched" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "racks" DROP CONSTRAINT "racks_site_room_name_unique";--> statement-breakpoint
ALTER TABLE "topology_edges" ADD COLUMN "local_port_inferred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cable_suggestion_runs" ADD CONSTRAINT "cable_suggestion_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cable_suggestion_runs_created_idx" ON "cable_suggestion_runs" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "racks" ADD CONSTRAINT "racks_site_room_name_unique" UNIQUE NULLS NOT DISTINCT("site","room","name");