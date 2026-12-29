--
-- PostgreSQL database dump
--

\restrict 6DIjSbI0uNV9eOjcXqJiyyihfxhoO5olLWZeYdzphZMg1UlMMezOURm6DCum5yH

-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bookings (
    id text NOT NULL,
    user_name text,
    user_phone text,
    user_email text,
    expo_push_token text,
    booking_type text,
    venue_name text,
    venue_phone text,
    target_date text,
    preferred_time text,
    fallback_window text,
    party_size integer,
    trigger_at text,
    status text,
    attempts integer DEFAULT 0,
    booked_time text,
    confirmation_number text,
    notes text,
    transcript text,
    ics_base64 text,
    created_at timestamp with time zone DEFAULT now(),
    channel text DEFAULT 'voice'::text,
    target_url text,
    portal_username text,
    extra_details text,
    user_id text,
    venue_address text,
    maps_url text,
    vapi_call_id text,
    portal_password text DEFAULT ''::text
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email text,
    stripe_customer_id text,
    subscription_status text DEFAULT 'inactive'::text,
    updated_at timestamp with time zone DEFAULT now(),
    user_name text DEFAULT ''::text,
    user_phone text DEFAULT ''::text,
    user_email text DEFAULT ''::text,
    providers_using jsonb DEFAULT '[]'::jsonb NOT NULL,
    providers_interested jsonb DEFAULT '[]'::jsonb NOT NULL,
    profile_setup_complete boolean DEFAULT false NOT NULL
);


--
-- Name: subscribers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subscribers (
    email text NOT NULL,
    stripe_customer_id text,
    stripe_subscription_id text,
    plan text,
    status text,
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: bookings bookings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: subscribers subscribers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscribers
    ADD CONSTRAINT subscribers_pkey PRIMARY KEY (email);


--
-- Name: bookings_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_status_idx ON public.bookings USING btree (status);


--
-- Name: bookings_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_user_id_idx ON public.bookings USING btree (user_id);


--
-- Name: bookings_vapi_call_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_vapi_call_id_idx ON public.bookings USING btree (vapi_call_id);


--
-- Name: profiles_stripe_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX profiles_stripe_customer_idx ON public.profiles USING btree (stripe_customer_id);


--
-- Name: bookings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

--
-- Name: bookings bookings_insert_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_insert_own ON public.bookings FOR INSERT TO authenticated WITH CHECK ((( SELECT (auth.uid())::text AS uid) = user_id));


--
-- Name: bookings bookings_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_select_own ON public.bookings FOR SELECT TO authenticated USING ((( SELECT (auth.uid())::text AS uid) = user_id));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles profiles_insert_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_insert_own ON public.profiles FOR INSERT TO authenticated WITH CHECK ((( SELECT (auth.uid())::text AS uid) = (id)::text));


--
-- Name: profiles profiles_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_select_own ON public.profiles FOR SELECT TO authenticated USING ((( SELECT (auth.uid())::text AS uid) = (id)::text));


--
-- Name: profiles profiles_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE TO authenticated USING ((( SELECT (auth.uid())::text AS uid) = (id)::text)) WITH CHECK ((( SELECT (auth.uid())::text AS uid) = (id)::text));


--
-- Name: subscribers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.subscribers ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--

\unrestrict 6DIjSbI0uNV9eOjcXqJiyyihfxhoO5olLWZeYdzphZMg1UlMMezOURm6DCum5yH

grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete on table public.profiles to service_role;
grant select, insert, update, delete on table public.bookings to service_role;

grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.bookings to authenticated;

grant usage, select on all sequences in schema public to authenticated, service_role;
