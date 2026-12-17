#!/usr/bin/env python3
"""End-to-end booking check against the deployed backend using a real Supabase
user login (the Bearer-token path the mobile app uses, not the admin X-API-Key).

Safe to run against production: the booking is scheduled 7 days out, so no call
is placed, and it is cancelled at the end.

Required env:
  BASE                       e.g. https://concierge-mvp-production.up.railway.app
  SUPABASE_URL               your Supabase project URL
  SUPABASE_PUBLISHABLE_KEY   the publishable/anon key (same one App.js uses)
  TEST_EMAIL, TEST_PASSWORD  a test user created in the app (sign up first)
"""
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

BASE = os.environ.get("BASE", "").rstrip("/")
SB_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SB_KEY = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "")
EMAIL = os.environ.get("TEST_EMAIL", "")
PASSWORD = os.environ.get("TEST_PASSWORD", "")

missing = [n for n, v in [("BASE", BASE), ("SUPABASE_URL", SB_URL), ("SUPABASE_PUBLISHABLE_KEY", SB_KEY),
                          ("TEST_EMAIL", EMAIL), ("TEST_PASSWORD", PASSWORD)] if not v]
if missing:
    sys.exit(f"Missing env vars: {', '.join(missing)}")

failures = 0


def call(method, url, headers=None, body=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw


def check(name, ok, detail=""):
    global failures
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  -> {detail}" if detail and not ok else ""))
    if not ok:
        failures += 1


# 1. Backend health: Supabase-backed storage and keys configured
s, h = call("GET", f"{BASE}/health")
check("health is ok", s == 200 and h.get("status") == "ok", h)
check("storage is supabase (not in-memory)", isinstance(h, dict) and h.get("database") == "supabase", h)
check("user-scoped database access is configured", isinstance(h, dict) and h.get("user_scoped_database"), h)

# 2. Log in as a real user
s, auth = call("POST", f"{SB_URL}/auth/v1/token?grant_type=password",
               {"apikey": SB_KEY}, {"email": EMAIL, "password": PASSWORD})
if s != 200 or "access_token" not in (auth or {}):
    sys.exit(f"FAIL  Supabase login ({s}): {auth}\nCreate the test user by signing up in the app first.")
bearer = {"Authorization": f"Bearer {auth['access_token']}"}
print("PASS  Supabase login")

# 3. Auth boundaries
s, _ = call("GET", f"{BASE}/bookings")
check("no credentials -> 401", s == 401, s)
s, _ = call("GET", f"{BASE}/bookings", {"X-API-Key": "retired-shared-key"})
check("legacy shared API key -> 401", s == 401, s)
s, _ = call("GET", f"{BASE}/bookings", {"Authorization": "Bearer not-a-real-token"})
check("bad token -> 401", s == 401, s)

# 4. Create a booking 7 days out (must NOT place a call)
trigger = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()
payload = {
    "user_name": "Smoke Test", "user_phone": "+15555550100", "user_email": EMAIL,
    "expo_push_token": "", "booking_type": "reservation", "channel": "voice",
    "venue_name": "Blue Bottle Coffee San Francisco", "venue_phone": "+15106613510",
    "target_date": (datetime.now(timezone.utc) + timedelta(days=8)).strftime("%Y-%m-%d"),
    "preferred_time": "7:00 PM", "fallback_window": "6:30 PM - 8:00 PM",
    "party_size": 2, "extra_details": "AUTOMATED SMOKE TEST - do not call",
    "trigger_at": trigger,
}
s, created = call("POST", f"{BASE}/bookings", bearer, payload)
check("create booking -> 200 and scheduled", s == 200 and (created or {}).get("status") == "scheduled", (s, created))
if s != 200:
    sys.exit(f"Stopping: could not create booking ({s}): {created}")
bid = created["booking_id"]

# 5. Read it back as the same user
s, lst = call("GET", f"{BASE}/bookings", bearer)
check("booking appears in the user's list", s == 200 and any(b.get("id") == bid for b in (lst or [])), s)
s, one = call("GET", f"{BASE}/bookings/{bid}", bearer)
check("fetch booking by id", s == 200 and (one or {}).get("id") == bid, (s, one))
check("stored status is scheduled (no call fired)", (one or {}).get("status") == "scheduled", one)

# 6. Cancel and confirm
s, c = call("POST", f"{BASE}/bookings/{bid}/cancel", bearer)
check("cancel booking", s == 200 and (c or {}).get("status") == "cancelled", (s, c))
s, one = call("GET", f"{BASE}/bookings/{bid}", bearer)
check("status is cancelled after cancel", (one or {}).get("status") == "cancelled", one)

print(f"\n{'ALL CHECKS PASSED' if not failures else str(failures) + ' CHECK(S) FAILED'}")
sys.exit(1 if failures else 0)
