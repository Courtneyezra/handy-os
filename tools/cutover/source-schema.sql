-- Relevant columns of the old schema. All rows are invented by the test.
CREATE TABLE service_clients (id varchar PRIMARY KEY, display_name text, primary_phone varchar,
  primary_email varchar, phones jsonb, emails jsonb, archived_at timestamp);
CREATE TABLE service_properties (id varchar PRIMARY KEY, client_id varchar, address text,
  postcode varchar(10), dedupe_key varchar NOT NULL, place_id varchar, coordinates jsonb, access_notes text);
CREATE TABLE users (id varchar PRIMARY KEY, first_name varchar, last_name varchar, email varchar,
  phone varchar(20), role varchar(20) NOT NULL, is_active boolean NOT NULL);
CREATE TABLE handyman_profiles (id varchar PRIMARY KEY, user_id varchar NOT NULL,
  latitude text, longitude text, radius_miles integer NOT NULL DEFAULT 10);
CREATE TABLE handyman_skills (id varchar PRIMARY KEY, handyman_id varchar NOT NULL,
  category_slug varchar(50), service_id varchar);
CREATE TABLE productized_services (id varchar PRIMARY KEY, category varchar(50));
CREATE TABLE handyman_availability (id varchar PRIMARY KEY, handyman_id varchar NOT NULL,
  day_of_week integer, start_time varchar(5), end_time varchar(5), is_active boolean NOT NULL DEFAULT true);
CREATE TABLE contractor_availability_dates (id varchar PRIMARY KEY, contractor_id varchar NOT NULL,
  date timestamp NOT NULL, is_available boolean NOT NULL DEFAULT true, start_time varchar(5), end_time varchar(5));
CREATE TABLE comms_opt_outs (id varchar PRIMARY KEY, phone_key varchar, email_key varchar, e164 varchar,
  scope varchar(12) NOT NULL DEFAULT 'marketing', created_at timestamp NOT NULL DEFAULT now(), revoked_at timestamp);
CREATE TABLE personalized_quotes (id varchar PRIMARY KEY, client_id varchar, property_id varchar,
  address text, postcode varchar, customer_name varchar NOT NULL, phone varchar NOT NULL, email varchar,
  job_description text, base_price integer, materials_cost_with_markup_pence integer DEFAULT 0,
  deposit_amount_pence integer, is_draft boolean DEFAULT false, expires_at timestamp,
  completed_at timestamp, refunded_at timestamp, rejection_reason text, pricing_line_items jsonb, deferred_line_items jsonb,
  deposit_paid_at timestamp, selected_date timestamp);
CREATE TABLE contractor_booking_requests (id varchar PRIMARY KEY, quote_id varchar, property_id varchar,
  contractor_id varchar NOT NULL, assigned_contractor_id varchar, customer_name varchar NOT NULL,
  customer_phone varchar, customer_email varchar, description text, status varchar(20) NOT NULL DEFAULT 'pending',
  scheduled_date timestamp, scheduled_slot varchar, scheduled_dates jsonb, duration_days integer NOT NULL DEFAULT 1);
CREATE TABLE invoices (id varchar PRIMARY KEY, quote_id varchar, client_id varchar, property_id varchar,
  customer_address text, customer_name varchar NOT NULL, customer_phone varchar, customer_email varchar,
  invoice_number varchar(50) NOT NULL, total_amount integer NOT NULL, deposit_paid integer DEFAULT 0,
  balance_due integer NOT NULL, status varchar(20) NOT NULL DEFAULT 'draft', due_date timestamp,
  created_at timestamp DEFAULT now());
