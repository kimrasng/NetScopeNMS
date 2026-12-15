CREATE TABLE "cables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"port_a_id" uuid NOT NULL,
	"port_b_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'confirmed' NOT NULL,
	"source" varchar(20) DEFAULT 'manual' NOT NULL,
	"cable_type" varchar(30),
	"length_meters" real,
	"color" varchar(30),
	"label_id" varchar(100),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cables_distinct_ports_check" CHECK ("cables"."port_a_id" <> "cables"."port_b_id")
);
--> statement-breakpoint
CREATE TABLE "device_ports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid,
	"rack_unit_id" uuid,
	"interface_id" uuid,
	"paired_port_id" uuid,
	"name" varchar(255) NOT NULL,
	"label" varchar(255),
	"port_type" varchar(30) DEFAULT 'rj45' NOT NULL,
	"side" varchar(10),
	"speed_mbps" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_ports_owner_check" CHECK (("device_ports"."device_id" is not null) <> ("device_ports"."rack_unit_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "rack_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rack_id" uuid NOT NULL,
	"device_id" uuid,
	"kind" varchar(20) DEFAULT 'device' NOT NULL,
	"label" varchar(255),
	"start_unit" integer NOT NULL,
	"height_units" integer DEFAULT 1 NOT NULL,
	"face" varchar(10) DEFAULT 'front' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rack_units_start_check" CHECK ("rack_units"."start_unit" >= 1),
	CONSTRAINT "rack_units_height_check" CHECK ("rack_units"."height_units" >= 1)
);
--> statement-breakpoint
CREATE TABLE "racks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"site" varchar(255),
	"room" varchar(255),
	"total_units" integer DEFAULT 42 NOT NULL,
	"descending_units" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "racks_site_room_name_unique" UNIQUE("site","room","name"),
	CONSTRAINT "racks_total_units_check" CHECK ("racks"."total_units" between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "cables" ADD CONSTRAINT "cables_port_a_id_device_ports_id_fk" FOREIGN KEY ("port_a_id") REFERENCES "public"."device_ports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cables" ADD CONSTRAINT "cables_port_b_id_device_ports_id_fk" FOREIGN KEY ("port_b_id") REFERENCES "public"."device_ports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_ports" ADD CONSTRAINT "device_ports_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_ports" ADD CONSTRAINT "device_ports_rack_unit_id_rack_units_id_fk" FOREIGN KEY ("rack_unit_id") REFERENCES "public"."rack_units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_ports" ADD CONSTRAINT "device_ports_interface_id_interfaces_id_fk" FOREIGN KEY ("interface_id") REFERENCES "public"."interfaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_ports" ADD CONSTRAINT "device_ports_paired_port_id_device_ports_id_fk" FOREIGN KEY ("paired_port_id") REFERENCES "public"."device_ports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rack_units" ADD CONSTRAINT "rack_units_rack_id_racks_id_fk" FOREIGN KEY ("rack_id") REFERENCES "public"."racks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rack_units" ADD CONSTRAINT "rack_units_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cables_port_a_idx" ON "cables" USING btree ("port_a_id");--> statement-breakpoint
CREATE INDEX "cables_port_b_idx" ON "cables" USING btree ("port_b_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cables_confirmed_port_a_unique" ON "cables" USING btree ("port_a_id") WHERE "cables"."status" = 'confirmed';--> statement-breakpoint
CREATE UNIQUE INDEX "cables_confirmed_port_b_unique" ON "cables" USING btree ("port_b_id") WHERE "cables"."status" = 'confirmed';--> statement-breakpoint
CREATE INDEX "device_ports_device_idx" ON "device_ports" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "device_ports_rack_unit_idx" ON "device_ports" USING btree ("rack_unit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_ports_device_name_unique" ON "device_ports" USING btree ("device_id","name") WHERE "device_ports"."device_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "device_ports_rack_unit_name_unique" ON "device_ports" USING btree ("rack_unit_id","name") WHERE "device_ports"."rack_unit_id" is not null;--> statement-breakpoint
CREATE INDEX "rack_units_rack_idx" ON "rack_units" USING btree ("rack_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rack_units_device_unique" ON "rack_units" USING btree ("device_id") WHERE "rack_units"."device_id" is not null;