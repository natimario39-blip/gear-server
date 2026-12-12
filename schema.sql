-- GEAR FURNITURE STUDIO — multi-tenant PostgreSQL schema with Row-Level Security
-- Every business row carries workshop_id. The API connects as role gfs_app (no BYPASSRLS),
-- and at the start of every transaction sets:
--   SELECT set_config('app.workshop_id', '<uuid from verified token>', true);
--   SELECT set_config('app.user_id',     '<uuid from verified token>', true);
-- Platform administration connects as gfs_admin, which has NO privileges on business tables.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gfs_app')   THEN CREATE ROLE gfs_app   NOLOGIN NOBYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gfs_admin') THEN CREATE ROLE gfs_admin NOLOGIN NOBYPASSRLS; END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS gfs;
SET search_path = gfs, public;

CREATE OR REPLACE FUNCTION current_workshop() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.workshop_id', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION current_app_user() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ---------------------------------------------------------------- platform
CREATE TABLE workshops (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text UNIQUE NOT NULL,                 -- human Workshop ID, e.g. WS-000123
  name         text NOT NULL,
  phone        text,
  city         text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone         text UNIQUE,
  email         text UNIQUE,
  full_name     text NOT NULL,
  password_hash text NOT NULL,                       -- argon2id / bcrypt hash produced by the API, never plain text
  is_platform_admin boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE staff_role AS ENUM ('owner','manager','designer','cutter','carpenter','assembler','storekeeper','sales','installer');

CREATE TABLE memberships (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        staff_role NOT NULL,
  active      boolean NOT NULL DEFAULT false,         -- owner activates invited staff
  invited_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workshop_id, user_id)
);

CREATE TYPE license_state AS ENUM ('pending_payment','under_review','active','suspended');
CREATE TABLE licenses (
  workshop_id  uuid PRIMARY KEY REFERENCES workshops(id) ON DELETE CASCADE,
  state        license_state NOT NULL DEFAULT 'pending_payment',
  starts_at    date,
  expires_at   date,
  max_devices  int NOT NULL DEFAULT 5 CHECK (max_devices BETWEEN 1 AND 50),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE pay_status AS ENUM ('submitted','approved','rejected');
CREATE TABLE subscription_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workshop_id  uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  amount_etb   numeric(12,2) NOT NULL CHECK (amount_etb > 0),
  months       int NOT NULL DEFAULT 1 CHECK (months IN (1,3,6,12)),   -- monthly subscription; multi-month prepay allowed
  method       text NOT NULL,                        -- e.g. bank transfer, telebirr (manual until API configured)
  reference    text NOT NULL,
  receipt_file text,                                 -- private storage key
  status       pay_status NOT NULL DEFAULT 'submitted',
  reviewed_by  uuid REFERENCES users(id),
  reviewed_at  timestamptz,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (method, reference)
);

CREATE TABLE devices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workshop_id  uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  fingerprint  text NOT NULL,
  label        text,
  registered_by uuid REFERENCES users(id),
  active       boolean NOT NULL DEFAULT true,
  last_seen    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workshop_id, fingerprint)
);

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workshop_id uuid REFERENCES workshops(id) ON DELETE CASCADE,
  device_id   uuid REFERENCES devices(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);

CREATE TABLE admin_audit (
  id          bigserial PRIMARY KEY,
  admin_id    uuid,
  action      text NOT NULL,
  workshop_id uuid,
  detail      jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);

-- Five-device limit, enforced in the database
CREATE OR REPLACE FUNCTION enforce_device_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = gfs, public AS $$
DECLARE n int; lim int;
BEGIN
  IF NEW.active THEN
    SELECT coalesce(max_devices,5) INTO lim FROM licenses WHERE workshop_id = NEW.workshop_id;
    SELECT count(*) INTO n FROM devices WHERE workshop_id = NEW.workshop_id AND active AND id <> NEW.id;
    IF n >= coalesce(lim,5) THEN RAISE EXCEPTION 'DEVICE_LIMIT: workshop already has % active devices', n USING ERRCODE = 'P0001'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_device_limit BEFORE INSERT OR UPDATE OF active ON devices FOR EACH ROW EXECUTE FUNCTION enforce_device_limit();

-- Effective license check (mirrors core.js licenseState)
CREATE OR REPLACE FUNCTION license_ok(ws uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = gfs, public AS $$
  SELECT EXISTS (SELECT 1 FROM licenses l WHERE l.workshop_id = ws AND l.state = 'active' AND l.expires_at >= current_date)
$$;
CREATE OR REPLACE FUNCTION license_status(ws uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = gfs, public AS $$
  SELECT CASE WHEN l.state = 'suspended' THEN 'Suspended'
              WHEN l.state = 'pending_payment' THEN 'Pending Payment'
              WHEN l.state = 'under_review' THEN 'Under Review'
              WHEN l.expires_at IS NULL OR l.expires_at < current_date THEN 'Expired'   -- missing expiry is never active
              WHEN l.expires_at - current_date <= 7 THEN 'Expiring Soon'
              ELSE 'Active' END
  FROM licenses l WHERE l.workshop_id = ws
$$;

-- Approving a payment activates/renews the license for the number of months paid
CREATE OR REPLACE FUNCTION approve_payment(pid uuid, admin uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = gfs, public AS $$
DECLARE ws uuid; cur date; m int;
BEGIN
  UPDATE subscription_payments SET status='approved', reviewed_by=admin, reviewed_at=now() WHERE id=pid AND status='submitted' RETURNING workshop_id, months INTO ws, m;
  IF ws IS NULL THEN RAISE EXCEPTION 'payment not found or already reviewed'; END IF;
  SELECT CASE WHEN expires_at >= current_date THEN expires_at ELSE current_date END INTO cur FROM licenses WHERE workshop_id=ws;
  INSERT INTO licenses(workshop_id,state,starts_at,expires_at) VALUES (ws,'active',current_date,(current_date + make_interval(months => m))::date)
  ON CONFLICT (workshop_id) DO UPDATE SET state=CASE WHEN licenses.state='suspended' THEN 'suspended'::license_state ELSE 'active' END,  -- paying never lifts a suspension
     starts_at=coalesce(licenses.starts_at,current_date),
     expires_at=(coalesce(cur,current_date) + make_interval(months => m))::date, updated_at=now();
  INSERT INTO admin_audit(admin_id,action,workshop_id,detail) VALUES (admin,'approve_payment',ws,jsonb_build_object('payment',pid,'months',m));
END $$;

-- ---------------------------------------------------------------- business (tenant) tables
CREATE TABLE materials (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  type        text NOT NULL,          -- MDF, PLY, PB, MEL, SW, HDF, LAM
  thickness   numeric(5,1) NOT NULL CHECK (thickness > 0),
  color       text NOT NULL,
  sheet_l     int NOT NULL CHECK (sheet_l > 0),
  sheet_w     int NOT NULL CHECK (sheet_w >= 0),
  linear      boolean NOT NULL DEFAULT false,
  grain       boolean NOT NULL DEFAULT false,
  price_etb   numeric(12,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (workshop_id, id)
);

CREATE TABLE suppliers (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL, phone text, address text,
  PRIMARY KEY (workshop_id, id)
);

CREATE TABLE stock_items (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  sku         text NOT NULL,
  name        text NOT NULL,
  category    text NOT NULL,          -- sheet, hinge, handle, slide, screw, edge, glass, ...
  unit        text NOT NULL DEFAULT 'pcs',
  qty         numeric(14,3) NOT NULL DEFAULT 0,
  reorder_at  numeric(14,3) NOT NULL DEFAULT 0,
  unit_cost   numeric(12,2) NOT NULL DEFAULT 0,
  material_id uuid,
  supplier_id uuid,
  version     int NOT NULL DEFAULT 1,
  PRIMARY KEY (workshop_id, id),
  UNIQUE (workshop_id, sku),
  FOREIGN KEY (workshop_id, material_id) REFERENCES materials(workshop_id, id),
  FOREIGN KEY (workshop_id, supplier_id) REFERENCES suppliers(workshop_id, id)
);

CREATE TABLE stock_movements (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id          bigserial,
  item_id     uuid NOT NULL,
  delta       numeric(14,3) NOT NULL,
  reason      text NOT NULL,          -- purchase, adjustment, project, return
  ref         text,
  user_id     uuid DEFAULT current_app_user(),
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workshop_id, id),
  FOREIGN KEY (workshop_id, item_id) REFERENCES stock_items(workshop_id, id)
);

CREATE TYPE remnant_status AS ENUM ('Available','Reserved','In Production','Used','Damaged','Scrapped');
CREATE TABLE remnant_seq (workshop_id uuid PRIMARY KEY REFERENCES workshops(id) ON DELETE CASCADE, last int NOT NULL DEFAULT 0);

CREATE TABLE remnants (
  workshop_id  uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  serial       text NOT NULL,
  material_id  uuid NOT NULL,
  brand        text,
  length_mm    int NOT NULL CHECK (length_mm > 0),
  width_mm     int NOT NULL CHECK (width_mm > 0),
  grain        text NOT NULL DEFAULT 'length' CHECK (grain IN ('length','width','none')),
  edge_condition text,
  defects      jsonb NOT NULL DEFAULT '[]',   -- [{x,y,w,h,note}]
  photo_file   text,
  rack         text,
  shelf        text,
  source_project uuid,
  parent_id    uuid,
  status       remnant_status NOT NULL DEFAULT 'Available',
  reserved_for uuid,
  measured_verified boolean NOT NULL DEFAULT true,   -- false when only estimated from a photo
  created_at   timestamptz NOT NULL DEFAULT now(),
  version      int NOT NULL DEFAULT 1,
  PRIMARY KEY (workshop_id, id),
  UNIQUE (workshop_id, serial),
  FOREIGN KEY (workshop_id, material_id) REFERENCES materials(workshop_id, id),
  FOREIGN KEY (workshop_id, parent_id) REFERENCES remnants(workshop_id, id)  -- parent must be in the same workshop
);

-- Serial: TYPE-THICKNESS-COLOR-000001, per workshop sequence
CREATE OR REPLACE FUNCTION next_remnant_serial(mat uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE m materials; n int; cc text;
BEGIN
  SELECT * INTO m FROM materials WHERE workshop_id = current_workshop() AND id = mat;
  IF NOT FOUND THEN RAISE EXCEPTION 'material not found in this workshop'; END IF;
  INSERT INTO remnant_seq(workshop_id,last) VALUES (current_workshop(),1)
    ON CONFLICT (workshop_id) DO UPDATE SET last = remnant_seq.last + 1 RETURNING last INTO n;
  cc := upper(left(regexp_replace(m.color,'[^A-Za-z]','','g'),2));
  RETURN m.type || '-' || round(m.thickness)::int || '-' || coalesce(nullif(cc,''),'XX') || '-' || lpad(n::text,6,'0');
END $$;

CREATE TABLE customers (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL, phone text CHECK (phone IS NULL OR phone ~ '^\+251[79][0-9]{8}$'), address text, note text,
  created_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1,
  PRIMARY KEY (workshop_id, id)
);

CREATE TABLE projects (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL, category text NOT NULL,
  customer_id uuid,
  design jsonb NOT NULL,              -- boxes, params, materials (editable geometry)
  analysis jsonb,                     -- last computed cut list / cost snapshot
  stage text NOT NULL DEFAULT 'New Order',
  created_by uuid DEFAULT current_app_user(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (workshop_id, id),
  FOREIGN KEY (workshop_id, customer_id) REFERENCES customers(workshop_id, id)
);

CREATE TABLE stage_tasks (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  stage text NOT NULL,
  assignee uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','done','blocked')),
  progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  started_at timestamptz, completed_at timestamptz, notes text, photos text[] NOT NULL DEFAULT '{}',
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (workshop_id, id),
  FOREIGN KEY (workshop_id, project_id) REFERENCES projects(workshop_id, id) ON DELETE CASCADE
);

CREATE TABLE documents (            -- quotations and invoices
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('quotation','invoice')),
  number text NOT NULL,
  project_id uuid, customer_id uuid,
  lines jsonb NOT NULL, subtotal numeric(14,2) NOT NULL, discount numeric(14,2) NOT NULL DEFAULT 0,
  vat numeric(14,2) NOT NULL DEFAULT 0, total numeric(14,2) NOT NULL, currency text NOT NULL DEFAULT 'ETB',
  status text NOT NULL DEFAULT 'draft', issued_at date NOT NULL DEFAULT current_date,
  PRIMARY KEY (workshop_id, id), UNIQUE (workshop_id, kind, number),
  FOREIGN KEY (workshop_id, project_id) REFERENCES projects(workshop_id, id),
  FOREIGN KEY (workshop_id, customer_id) REFERENCES customers(workshop_id, id)
);

CREATE TABLE customer_payments (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL, project_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount > 0), kind text NOT NULL DEFAULT 'payment' CHECK (kind IN ('deposit','payment','refund')),
  method text, at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workshop_id, id),
  FOREIGN KEY (workshop_id, customer_id) REFERENCES customers(workshop_id, id)
);

CREATE TABLE audit_log (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id bigserial, user_id uuid, tbl text NOT NULL, row_id text, action text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workshop_id, id)
);

-- Offline sync: client mutations are applied with optimistic version checks.
CREATE TABLE sync_conflicts (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  id bigserial, tbl text NOT NULL, row_id uuid NOT NULL, client_version int, server_version int,
  client_data jsonb, server_data jsonb, resolved boolean NOT NULL DEFAULT false, at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workshop_id, id)
);

-- Version bump + conflict rejection: an UPDATE must carry version = current version; it is then incremented.
CREATE OR REPLACE FUNCTION bump_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version <> OLD.version THEN
    RAISE EXCEPTION 'SYNC_CONFLICT: % row % is at version %, client sent %', TG_TABLE_NAME, OLD.id, OLD.version, NEW.version USING ERRCODE = '40001';
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_log(workshop_id,user_id,tbl,row_id,action)
  VALUES (coalesce(NEW.workshop_id,OLD.workshop_id), current_app_user(), TG_TABLE_NAME, coalesce(NEW.id,OLD.id)::text, TG_OP);
  RETURN coalesce(NEW,OLD);
END $$;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['stock_items','remnants','customers','projects','stage_tasks'] LOOP
    EXECUTE format('CREATE TRIGGER trg_ver_%1$s BEFORE UPDATE ON %1$I FOR EACH ROW EXECUTE FUNCTION bump_version()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['materials','stock_items','remnants','customers','projects','stage_tasks','documents','customer_payments'] LOOP
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION audit_row()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- Row-Level Security
-- Reads: own workshop only. Writes: own workshop AND an effective license.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['materials','suppliers','stock_items','stock_movements','remnant_seq','remnants','customers','projects',
                           'stage_tasks','documents','customer_payments','audit_log','sync_conflicts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_read ON %I FOR SELECT TO gfs_app USING (workshop_id = current_workshop())', t);
    EXECUTE format('CREATE POLICY tenant_insert ON %I FOR INSERT TO gfs_app WITH CHECK (workshop_id = current_workshop() AND license_ok(workshop_id))', t);
    EXECUTE format('CREATE POLICY tenant_update ON %I FOR UPDATE TO gfs_app USING (workshop_id = current_workshop()) WITH CHECK (workshop_id = current_workshop() AND license_ok(workshop_id))', t);
    EXECUTE format('CREATE POLICY tenant_delete ON %I FOR DELETE TO gfs_app USING (workshop_id = current_workshop() AND license_ok(workshop_id))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO gfs_app', t);
  END LOOP;
END $$;
-- audit rows are written by triggers; the app may read but not alter history
REVOKE UPDATE, DELETE ON audit_log FROM gfs_app;

-- Platform tables: the workshop app may see its own workshop, membership, license, devices
ALTER TABLE workshops ENABLE ROW LEVEL SECURITY;  ALTER TABLE workshops FORCE ROW LEVEL SECURITY;
CREATE POLICY ws_self ON workshops FOR SELECT TO gfs_app USING (id = current_workshop());
CREATE POLICY ws_admin ON workshops FOR ALL TO gfs_admin USING (true) WITH CHECK (true);
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY; ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY mem_self ON memberships FOR ALL TO gfs_app USING (workshop_id = current_workshop()) WITH CHECK (workshop_id = current_workshop());
CREATE POLICY mem_admin ON memberships FOR SELECT TO gfs_admin USING (true);
ALTER TABLE licenses ENABLE ROW LEVEL SECURITY; ALTER TABLE licenses FORCE ROW LEVEL SECURITY;
CREATE POLICY lic_self ON licenses FOR SELECT TO gfs_app USING (workshop_id = current_workshop());
CREATE POLICY lic_admin ON licenses FOR ALL TO gfs_admin USING (true) WITH CHECK (true);
ALTER TABLE devices ENABLE ROW LEVEL SECURITY; ALTER TABLE devices FORCE ROW LEVEL SECURITY;
CREATE POLICY dev_self ON devices FOR ALL TO gfs_app USING (workshop_id = current_workshop()) WITH CHECK (workshop_id = current_workshop());
CREATE POLICY dev_admin ON devices FOR ALL TO gfs_admin USING (true) WITH CHECK (true);
ALTER TABLE subscription_payments ENABLE ROW LEVEL SECURITY; ALTER TABLE subscription_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY pay_self_r ON subscription_payments FOR SELECT TO gfs_app USING (workshop_id = current_workshop());
CREATE POLICY pay_self_i ON subscription_payments FOR INSERT TO gfs_app WITH CHECK (workshop_id = current_workshop() AND status = 'submitted');
CREATE POLICY pay_admin ON subscription_payments FOR ALL TO gfs_admin USING (true) WITH CHECK (true);

GRANT USAGE ON SCHEMA gfs TO gfs_app, gfs_admin;
GRANT SELECT ON workshops, licenses TO gfs_app;
GRANT SELECT, INSERT, UPDATE ON memberships, devices TO gfs_app;
GRANT SELECT, INSERT ON subscription_payments TO gfs_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA gfs TO gfs_app;
-- Super Admin: platform tables only. No grant on projects, customers, remnants, inventory, documents.
GRANT SELECT, INSERT, UPDATE ON workshops, licenses, devices, subscription_payments TO gfs_admin;
GRANT SELECT ON memberships TO gfs_admin;
GRANT SELECT, INSERT ON admin_audit TO gfs_admin;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA gfs TO gfs_admin;
GRANT EXECUTE ON FUNCTION approve_payment(uuid,uuid), license_status(uuid) TO gfs_admin;
REVOKE EXECUTE ON FUNCTION approve_payment(uuid,uuid) FROM PUBLIC;

-- ---------------------------------------------------------------- API server support
-- The API logs in as gfs_api (not a superuser, not the table owner). For workshop data it must
-- SET LOCAL ROLE gfs_app with app.workshop_id, so Row-Level Security always applies.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gfs_api') THEN CREATE ROLE gfs_api NOLOGIN NOBYPASSRLS; END IF;
END $$;
-- Deployment: ALTER ROLE gfs_api LOGIN PASSWORD '<strong password>';
GRANT gfs_app, gfs_admin TO gfs_api;
GRANT USAGE ON SCHEMA gfs TO gfs_api;

CREATE TABLE password_resets (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  used       boolean NOT NULL DEFAULT false,
  attempts   int NOT NULL DEFAULT 0
);
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, password_resets TO gfs_api;
GRANT SELECT, UPDATE ON admin_audit TO gfs_api;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA gfs TO gfs_api;

-- Offline sync store: one JSON document per app record, versioned for conflict detection.
CREATE TABLE sync_records (
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  coll        text NOT NULL,
  id          text NOT NULL,
  version     int NOT NULL DEFAULT 1,
  data        jsonb,
  deleted     boolean NOT NULL DEFAULT false,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workshop_id, coll, id)
);
CREATE INDEX sync_records_since ON sync_records (workshop_id, updated_at);
CREATE TRIGGER trg_ver_sync BEFORE UPDATE ON sync_records FOR EACH ROW EXECUTE FUNCTION bump_version();
ALTER TABLE sync_records ENABLE ROW LEVEL SECURITY; ALTER TABLE sync_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON sync_records FOR SELECT TO gfs_app USING (workshop_id = current_workshop());
CREATE POLICY tenant_insert ON sync_records FOR INSERT TO gfs_app WITH CHECK (workshop_id = current_workshop() AND license_ok(workshop_id));
CREATE POLICY tenant_update ON sync_records FOR UPDATE TO gfs_app USING (workshop_id = current_workshop()) WITH CHECK (workshop_id = current_workshop() AND license_ok(workshop_id));
GRANT SELECT, INSERT, UPDATE ON sync_records TO gfs_app;
-- names (never password hashes) are readable while acting for a workshop or as platform admin
GRANT SELECT (id, full_name, phone, email, is_platform_admin) ON users TO gfs_app, gfs_admin;

-- ---------------------------------------------------------------------------------------------
-- Hosted databases (Neon, Supabase, RDS…) give a table OWNER that is not a superuser, so FORCE
-- ROW LEVEL SECURITY also applies to it. The SECURITY DEFINER functions above (licence checks,
-- device limit, payment approval) run as that owner and must see every row of the tables they
-- manage. The API never logs in as the owner (it uses gfs_api), so this does not weaken the
-- workshop boundary. On a superuser-owned database these policies are simply unused.
DO $$
DECLARE t text; me text := current_user;
BEGIN
  FOREACH t IN ARRAY ARRAY['licenses', 'devices', 'subscription_payments', 'workshops', 'memberships'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'gfs' AND tablename = t AND policyname = 'owner_definer') THEN
      EXECUTE format('CREATE POLICY owner_definer ON gfs.%I TO %I USING (true) WITH CHECK (true)', t, me);
    END IF;
  END LOOP;
END $$;
