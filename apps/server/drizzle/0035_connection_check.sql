CREATE TABLE "connection_check" (
	"name" text PRIMARY KEY NOT NULL,
	"ok" boolean NOT NULL,
	"problem" text,
	"code" text,
	"status" integer,
	"started_at" timestamp with time zone NOT NULL
);
