import os
import json
import uuid
import hmac
import base64
import asyncio
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Optional, Dict, Any
from enum import Enum

import httpx
import phonenumbers
import stripe
from cryptography.fernet import Fernet, InvalidToken
from fastapi import FastAPI, HTTPException, Request, Depends, Header
from fastapi.responses import Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from ics import Calendar, Event
from dotenv import load_dotenv
from supabase import create_client, Client

from web_adapters import dispatch_site_adapter

logger = logging.getLogger("concierge.places")

# How late (seconds) a booking may be at startup and still be run immediately.
CATCHUP_GRACE_SECONDS = int(os.getenv("CATCHUP_GRACE_SECONDS", "300"))

load_dotenv(override=True)

app = FastAPI(title="Concierge Voice & Web AI Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

scheduler = AsyncIOScheduler(timezone=timezone.utc)

# ---------------------------------------------------------------------------
# Environment Configuration
# ---------------------------------------------------------------------------

VAPI_API_KEY = os.getenv("VAPI_API_KEY", "")
VAPI_PHONE_NUMBER_ID = os.getenv("VAPI_PHONE_NUMBER_ID", "")
PUBLIC_BASE_URL = os.getenv(
    "PUBLIC_BASE_URL",
    os.getenv("RAILWAY_PUBLIC_DOMAIN", os.getenv("NGROK_BASE_URL", "https://railway.app")),
).rstrip("/")
if PUBLIC_BASE_URL and not PUBLIC_BASE_URL.startswith("http"):
    PUBLIC_BASE_URL = f"https://{PUBLIC_BASE_URL}"
VAPI_WEBHOOK_SECRET = os.getenv("VAPI_WEBHOOK_SECRET", "")

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_KEY = os.getenv("SUPABASE_SERVICE_KEY", "")
SUPABASE_PUBLISHABLE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", os.getenv("SUPABASE_ANON_KEY", ""))
supabase: Optional[Client] = (
    create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    if SUPABASE_URL and SUPABASE_SERVICE_KEY
    else None
)

STRIPE_SECRET_KEY = os.getenv("STRIPE_SECRET_KEY", "")
STRIPE_WEBHOOK_SECRET = os.getenv("STRIPE_WEBHOOK_SECRET", "")
STRIPE_FOUNDING_PRICE_ID = os.getenv("STRIPE_FOUNDING_PRICE_ID", "")
REQUIRE_SUBSCRIPTION = os.getenv("REQUIRE_SUBSCRIPTION", "false").lower() == "true"
if STRIPE_SECRET_KEY:
    stripe.api_key = STRIPE_SECRET_KEY

GOOGLE_PLACES_API_KEY = os.getenv("GOOGLE_PLACES_API_KEY", "")
LOOKUP_PROXY_TOKEN = os.getenv("LOOKUP_PROXY_TOKEN", "")
GOOGLE_PLACES_URL = "https://places.googleapis.com/v1/places:searchText"

FERNET_SECRET_KEY = os.getenv("FERNET_SECRET_KEY", "")
fernet: Optional[Fernet] = None
if FERNET_SECRET_KEY:
    try:
        fernet = Fernet(FERNET_SECRET_KEY.encode("utf-8"))
    except Exception:
        fernet = None

BOOKINGS: Dict[str, Dict[str, Any]] = {}
CALL_TO_BOOKING: Dict[str, str] = {}


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    access_token: str


# ---------------------------------------------------------------------------
# Encryption & Timezone Helpers
# ---------------------------------------------------------------------------

def encrypt_secret(plaintext: Optional[str]) -> str:
    if not plaintext:
        return ""
    if not fernet:
        return plaintext
    if plaintext.startswith("gAAAAA"):
        return plaintext
    return fernet.encrypt(plaintext.encode("utf-8")).decode("utf-8")

def decrypt_secret(ciphertext: Optional[str]) -> str:
    if not ciphertext:
        return ""
    if not fernet:
        return ciphertext
    try:
        return fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")
    except (InvalidToken, Exception):
        return ciphertext

def to_utc(dt_val: Any) -> Optional[datetime]:
    if not dt_val:
        return None
    if isinstance(dt_val, str):
        dt = datetime.fromisoformat(dt_val.replace("Z", "+00:00"))
    elif isinstance(dt_val, datetime):
        dt = dt_val
    else:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)

# ---------------------------------------------------------------------------
# Non-Blocking Database Helpers
# ---------------------------------------------------------------------------

async def db_save_booking(record: Dict[str, Any]):
    BOOKINGS[record["id"]] = record
    if supabase:
        row = {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in record.items()}
        await asyncio.to_thread(lambda: supabase.table("bookings").upsert(row).execute())

async def db_get_booking(booking_id: str) -> Optional[Dict[str, Any]]:
    if supabase:
        res = await asyncio.to_thread(
            lambda: supabase.table("bookings").select("*").eq("id", booking_id).execute()
        )
        if res.data:
            BOOKINGS[booking_id] = res.data[0]
            return res.data[0]
    return BOOKINGS.get(booking_id)

async def db_get_booking_by_call_id(call_id: str) -> Optional[Dict[str, Any]]:
    if call_id in CALL_TO_BOOKING:
        return await db_get_booking(CALL_TO_BOOKING[call_id])
    if supabase:
        res = await asyncio.to_thread(
            lambda: supabase.table("bookings").select("*").eq("vapi_call_id", call_id).execute()
        )
        if res.data:
            booking = res.data[0]
            BOOKINGS[booking["id"]] = booking
            CALL_TO_BOOKING[call_id] = booking["id"]
            return booking
    return None

async def user_db_request(
    user: AuthenticatedUser,
    method: str,
    table: str,
    *,
    params: Optional[Dict[str, str]] = None,
    payload: Optional[Dict[str, Any]] = None,
    prefer: Optional[str] = None,
):
    if not SUPABASE_URL or not SUPABASE_PUBLISHABLE_KEY:
        raise HTTPException(status_code=503, detail="User-scoped Supabase access is not configured")
    headers = {
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": f"Bearer {user.access_token}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.request(
                method,
                f"{SUPABASE_URL.rstrip('/')}/rest/v1/{table}",
                params=params,
                headers=headers,
                json=payload,
            )
    except httpx.HTTPError as error:
        logger.error("User-scoped Supabase request failed (%s %s): %s", method, table, type(error).__name__)
        raise HTTPException(status_code=503, detail="User data is temporarily unavailable") from error
    if response.is_error:
        logger.error(
            "User-scoped Supabase request failed (%s %s): HTTP %s",
            method,
            table,
            response.status_code,
        )
        raise HTTPException(status_code=503, detail="User data request failed")
    if not response.content:
        return None
    try:
        return response.json()
    except ValueError as error:
        logger.error("User-scoped Supabase returned invalid JSON (%s %s)", method, table)
        raise HTTPException(status_code=502, detail="Invalid response from user data store") from error


async def user_db_list_bookings(user: AuthenticatedUser):
    rows = await user_db_request(
        user,
        "GET",
        "bookings",
        params={
            "select": "*",
            "user_id": f"eq.{user.user_id}",
            "order": "created_at.desc",
            "limit": "50",
        },
    )
    sanitized = []
    for row in rows or []:
        item = dict(row)
        if item.get("portal_password"):
            item["portal_password"] = "********"
        sanitized.append(item)
    return sanitized


async def user_db_get_booking(user: AuthenticatedUser, booking_id: str) -> Optional[Dict[str, Any]]:
    rows = await user_db_request(
        user,
        "GET",
        "bookings",
        params={
            "select": "*",
            "id": f"eq.{booking_id}",
            "user_id": f"eq.{user.user_id}",
            "limit": "1",
        },
    )
    return rows[0] if rows else None


async def user_db_insert_booking(user: AuthenticatedUser, record: Dict[str, Any]):
    inserted = await user_db_request(
        user,
        "POST",
        "bookings",
        payload=record,
        prefer="return=representation",
    )
    if not inserted:
        raise HTTPException(status_code=503, detail="Booking was not saved")
    BOOKINGS[record["id"]] = record


async def user_db_get_profile(user: AuthenticatedUser) -> Optional[Dict[str, Any]]:
    rows = await user_db_request(
        user,
        "GET",
        "profiles",
        params={"select": "*", "id": f"eq.{user.user_id}", "limit": "1"},
    )
    return rows[0] if rows else None

async def db_get_profile(user_id: str) -> Optional[Dict[str, Any]]:
    if not supabase:
        raise HTTPException(status_code=503, detail="Profile storage is not configured")
    res = await asyncio.to_thread(
        lambda: supabase.table("profiles").select("*").eq("id", user_id).limit(1).execute()
    )
    return res.data[0] if res.data else None

async def db_upsert_profile(profile_data: Dict[str, Any]):
    if not supabase:
        return
    profile_data["updated_at"] = datetime.now(timezone.utc).isoformat()
    await asyncio.to_thread(lambda: supabase.table("profiles").upsert(profile_data).execute())

# ---------------------------------------------------------------------------
# Security & Auth Dependencies
# ---------------------------------------------------------------------------

async def get_current_user_id(
    authorization: Optional[str] = Header(default=None),
) -> AuthenticatedUser:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized: a valid Bearer token is required")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized: a valid Bearer token is required")
    if not supabase:
        raise HTTPException(status_code=500, detail="Supabase Auth not configured on server")
    try:
        user_resp = await asyncio.to_thread(lambda: supabase.auth.get_user(token))
    except Exception as error:
        raise HTTPException(status_code=401, detail="Invalid or expired user session token") from error
    if not user_resp or not user_resp.user or not user_resp.user.id:
        raise HTTPException(status_code=401, detail="Invalid or expired user session token")
    return AuthenticatedUser(user_id=str(user_resp.user.id), access_token=token)


async def require_active_subscription(
    user: AuthenticatedUser = Depends(get_current_user_id),
) -> AuthenticatedUser:
    if not REQUIRE_SUBSCRIPTION:
        return user
    profile = await user_db_get_profile(user)
    status = (profile or {}).get("subscription_status", "inactive")
    if status not in ("active", "trialing"):
        raise HTTPException(
            status_code=402,
            detail="Active Concierge subscription required to dispatch bookings.",
        )
    return user

def verify_vapi_webhook_secret(x_vapi_secret: Optional[str] = Header(default=None)):
    if not VAPI_WEBHOOK_SECRET:
        raise HTTPException(status_code=500, detail="Server misconfigured: VAPI_WEBHOOK_SECRET not set")
    if not x_vapi_secret or not hmac.compare_digest(x_vapi_secret, VAPI_WEBHOOK_SECRET):
        raise HTTPException(status_code=401, detail="Unauthorized webhook request")

# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------

class BookingCategory(str, Enum):
    RESERVATION = "reservation"
    TEE_TIME = "tee_time"
    FITNESS_CLASS = "fitness_class"
    DOCTOR_APPT = "doctor_appt"
    TICKETS = "tickets"

class BookingChannel(str, Enum):
    VOICE = "voice"
    WEB = "web"

class BookingRequest(BaseModel):
    user_name: str
    user_phone: str
    user_email: str
    expo_push_token: str = ""
    booking_type: str
    channel: BookingChannel = BookingChannel.VOICE
    venue_name: str
    venue_phone: Optional[str] = ""
    venue_address: Optional[str] = ""
    maps_url: Optional[str] = ""
    target_url: Optional[str] = ""
    portal_username: Optional[str] = ""
    portal_password: Optional[str] = ""
    target_date: str
    preferred_time: str
    fallback_window: str
    party_size: int = 1
    extra_details: Optional[str] = ""
    trigger_at: Optional[datetime] = None

PROFILE_PROVIDER_IDS = {
    "resy",
    "opentable",
<<<<<<< HEAD
    "tock",
=======
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
    "yelp",
    "foreup",
    "mindbody",
    "teladoc",
    "zocdoc",
    "ticketsource",
    "ticketmaster",
}

class ProfileUpdate(BaseModel):
    user_name: str = Field(max_length=120)
    user_email: str = Field(max_length=254)
    user_phone: str = Field(max_length=40)
    providers_using: list[str] = Field(default_factory=list, max_length=20)
    providers_interested: list[str] = Field(default_factory=list, max_length=20)

class BusinessPhoneLookupRequest(BaseModel):
    phoneNumber: str
    regionCode: str = "US"

class VenueTextLookupRequest(BaseModel):
    query: str
    regionCode: str = "US"

class CheckoutSessionRequest(BaseModel):
    email: Optional[str] = None
    success_url: str = "railway.app"
    cancel_url: str = "railway.app"


# ---------------------------------------------------------------------------
# Google Places Helpers & Endpoints
# ---------------------------------------------------------------------------

def normalize_phone(phone_number: str, region_code: str = "US") -> Optional[str]:
    try:
        parsed = phonenumbers.parse(phone_number, region_code)
        if not phonenumbers.is_valid_number(parsed):
            return None
        return phonenumbers.format_number(parsed, phonenumbers.PhoneNumberFormat.E164)
    except phonenumbers.NumberParseException:
        return None

async def search_google_places(text_query: str, region_code: str = "US", page_size: int = 5) -> list:
    if not GOOGLE_PLACES_API_KEY:
        return []
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": ",".join([
            "places.displayName",
            "places.formattedAddress",
            "places.googleMapsUri",
            "places.nationalPhoneNumber",
            "places.internationalPhoneNumber",
        ]),
    }
    body = {
        "textQuery": text_query,
        "regionCode": region_code,
        "pageSize": page_size,
    }
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(GOOGLE_PLACES_URL, headers=headers, json=body)
        if resp.status_code >= 400:
            logger.error("Google Places error %s: %s", resp.status_code, resp.text[:500])
            return []
        places = resp.json().get("places", [])
        if not places:
            logger.warning("Google Places returned no results for query=%r region=%r", text_query, region_code)
        return places

@app.post("/lookup-business-by-phone")
async def lookup_business_by_phone(
    request: BusinessPhoneLookupRequest,
    x_proxy_token: Optional[str] = Header(default=None, alias="X-Proxy-Token"),
):
    if not LOOKUP_PROXY_TOKEN:
        raise HTTPException(status_code=500, detail="LOOKUP_PROXY_TOKEN not configured")
    if not x_proxy_token or not hmac.compare_digest(x_proxy_token, LOOKUP_PROXY_TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized")
    requested_phone = normalize_phone(request.phoneNumber, request.regionCode)
    if not requested_phone:
        return {"matched": False, "reason": "The submitted phone number is invalid."}
    places = await search_google_places(requested_phone, request.regionCode, page_size=5)
    exact_matches = []
    for place in places:
        candidates = [place.get("internationalPhoneNumber"), place.get("nationalPhoneNumber")]
        normalized_candidates = {
            norm
            for num in candidates
            if num
            for norm in [normalize_phone(num, request.regionCode)]
            if norm
        }
        if requested_phone in normalized_candidates:
            exact_matches.append(place)
    if len(exact_matches) != 1:
        return {"matched": False, "reason": "No unique business matched that phone number."}
    place = exact_matches[0]
    return {
        "matched": True,
        "businessName": place.get("displayName", {}).get("text"),
        "matchedPhoneNumber": requested_phone,
        "formattedAddress": place.get("formattedAddress"),
        "mapsUrl": place.get("googleMapsUri"),
    }

@app.post("/lookup-venue")
async def lookup_venue(
    request: VenueTextLookupRequest,
    user: AuthenticatedUser = Depends(get_current_user_id),
):
    if not GOOGLE_PLACES_API_KEY:
        raise HTTPException(status_code=500, detail="GOOGLE_PLACES_API_KEY not configured")
    places = await search_google_places(request.query, request.regionCode, page_size=5)
    results = []
    for p in places:
        phone = p.get("internationalPhoneNumber") or p.get("nationalPhoneNumber") or ""
        norm_phone = normalize_phone(phone, request.regionCode) or phone
        results.append({
            "businessName": p.get("displayName", {}).get("text", ""),
            "phoneNumber": norm_phone,
            "formattedAddress": p.get("formattedAddress", ""),
            "mapsUrl": p.get("googleMapsUri", ""),
        })
    return {"results": results}

# ---------------------------------------------------------------------------
# Stripe Subscription Billing & Webhook
# ---------------------------------------------------------------------------

@app.get("/billing/status")
async def get_billing_status(user: AuthenticatedUser = Depends(get_current_user_id)):
    profile = await user_db_get_profile(user)
    status = (profile or {}).get("subscription_status", "inactive")
    return {
        "subscription_status": status,
        "is_active": status in ("active", "trialing"),
        "require_subscription": REQUIRE_SUBSCRIPTION,
    }

@app.post("/billing/create-checkout-session")
async def create_checkout_session(
    req: CheckoutSessionRequest,
    user: AuthenticatedUser = Depends(get_current_user_id),
):
    if not STRIPE_SECRET_KEY or not STRIPE_FOUNDING_PRICE_ID:
        raise HTTPException(status_code=500, detail="Stripe is not configured on the server")
    try:
        session = await asyncio.to_thread(
            lambda: stripe.checkout.Session.create(
                mode="subscription",
                line_items=[{"price": STRIPE_FOUNDING_PRICE_ID, "quantity": 1}],
                client_reference_id=user.user_id,
                customer_email=req.email,
                metadata={"user_id": user.user_id},
                success_url=req.success_url,
                cancel_url=req.cancel_url,
            )
        )
        return {"checkout_url": session.url, "session_id": session.id}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Stripe checkout error: {str(exc)}")

@app.post("/webhooks/stripe")
async def stripe_webhook(
    request: Request,
    stripe_signature: Optional[str] = Header(default=None, alias="Stripe-Signature"),
):
    if not STRIPE_WEBHOOK_SECRET:
        raise HTTPException(status_code=500, detail="STRIPE_WEBHOOK_SECRET not configured")
    raw_body = await request.body()
    try:
        event = stripe.Webhook.construct_event(raw_body, stripe_signature, STRIPE_WEBHOOK_SECRET)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid Stripe webhook signature: {str(exc)}")
    event_type = event["type"]
    data_obj = event["data"]["object"]
    if event_type == "checkout.session.completed":
        user_id = data_obj.get("client_reference_id") or (data_obj.get("metadata") or {}).get("user_id")
        customer_id = data_obj.get("customer")
        email = (data_obj.get("customer_details") or {}).get("email") or data_obj.get("customer_email")
        if user_id:
            await db_upsert_profile({
                "id": user_id,
                "email": email,
                "stripe_customer_id": customer_id,
                "subscription_status": "active",
            })
    elif event_type in ("customer.subscription.updated", "customer.subscription.deleted"):
        customer_id = data_obj.get("customer")
        sub_status = data_obj.get("status", "canceled")
        if supabase and customer_id:
            res = await asyncio.to_thread(
                lambda: supabase.table("profiles").select("*").eq("stripe_customer_id", customer_id).execute()
            )
            if res.data:
                profile = res.data[0]
                profile["subscription_status"] = sub_status
                await db_upsert_profile(profile)
    return {"received": True}

# ---------------------------------------------------------------------------
# Startup & Unified Dispatcher
# ---------------------------------------------------------------------------

def schedule_booking_job(booking_id: str, run_time_utc: datetime):
    scheduler.add_job(
        execute_booking,
        "date",
        run_date=run_time_utc,
        args=[booking_id],
        id=f"booking_{booking_id}",
        replace_existing=True,
    )

@app.on_event("startup")
async def startup_event():
    scheduler.start()
    if supabase:
        res = await asyncio.to_thread(
            lambda: supabase.table("bookings").select("*").eq("status", "scheduled").execute()
        )
        now_utc = datetime.now(timezone.utc)
        for row in res.data or []:
            BOOKINGS[row["id"]] = row
            run_time = to_utc(row.get("trigger_at"))
            if not run_time:
                continue
            if run_time > now_utc:
                schedule_booking_job(row["id"], run_time)
                continue
            # Release time passed while the service was down or redeploying.
            late = (now_utc - run_time).total_seconds()
            if late <= CATCHUP_GRACE_SECONDS:
                logger.warning("Catch-up: running missed booking %s (%.0fs late)", row["id"], late)
                schedule_booking_job(row["id"], now_utc + timedelta(seconds=2))
            else:
                logger.error("Missed booking %s by %.0fs; marking failed", row["id"], late)
                row["status"] = "failed"
                row["notes"] = "Missed its release time while the service was restarting; no call was placed."
                BOOKINGS[row["id"]] = row
                try:
                    await finalize_booking_outcome(row)
                except Exception:
                    logger.exception("Could not finalize missed booking %s", row["id"])

async def execute_booking(booking_id: str):
    booking = await db_get_booking(booking_id)
    if not booking or booking.get("status") == "cancelled":
        return
    channel = (booking.get("channel") or "voice").lower()
    if channel == "web":
        await trigger_web_booking(booking_id)
    else:
        await trigger_vapi_call(booking_id)

# ---------------------------------------------------------------------------
# Channel 1: Vapi Outbound Voice Agent
# ---------------------------------------------------------------------------

def build_category_rules(booking: Dict[str, Any]) -> str:
    btype = booking["booking_type"].lower()
    extra = booking.get("extra_details") or "None provided"
    if "doctor" in btype or "medical" in btype or "dental" in btype:
        return (
            f"CATEGORY RULES (DOCTOR / MEDICAL APPOINTMENT):\n"
            f"- Patient Intake Details (DOB, Insurance, Reason for Visit): {extra}\n"
            f"- Provide DOB, insurance carrier, or reason for visit ONLY if requested by the front desk.\n"
            f"- Never share SSNs or credit card numbers over the phone; note that the patient will bring them to the visit.\n"
            f"- Confirm doctor name, suite/address, and any arrival instructions."
        )
    if "fitness" in btype or "class" in btype:
        return (
            f"CATEGORY RULES (FITNESS CLASS):\n"
            f"- Class / Spot Preferences (Instructor, Bike/Mat #): {extra}\n"
            f"- Confirm spot assignment and studio cancellation policy."
        )
    if "ticket" in btype or "event" in btype:
        return (
            f"CATEGORY RULES (TICKETS / BOX OFFICE):\n"
            f"- Ticket Preferences (Section, Max Price, Presale Code): {extra}\n"
            f"- Ask to place tickets on courtesy hold under {booking['user_name']} if payment is required."
        )
    if "golf" in btype or "tee" in btype:
        return (
            f"CATEGORY RULES (GOLF TEE TIME):\n"
            f"- Preferences (Walking/Cart, Holes): {extra}\n"
            f"- Politely decline if a credit card hold is required over the phone and log it in notes."
        )
    return (
        f"CATEGORY RULES (DINING RESERVATION):\n"
        f"- Seating Preferences: {extra}\n"
        f"- Accept standard cancellation policies unless a card number is demanded over the phone."
    )

def build_vapi_payload(booking: Dict[str, Any]) -> Dict[str, Any]:
    category_rules = build_category_rules(booking)
    system_prompt = (
        f"You are a polite, efficient executive assistant calling on behalf of {booking['user_name']} "
        f"to book a {booking['booking_type']}.\n\n"
        f"BOOKING DETAILS:\n"
        f"- Venue / Clinic: {booking['venue_name']}\n"
        f"- Date: {booking['target_date']}\n"
        f"- Preferred Time: {booking['preferred_time']}\n"
        f"- Fallback Window: {booking['fallback_window']}\n"
        f"- Party / Quantity: {booking['party_size']}\n"
        f"- Guest / Patient Name: {booking['user_name']}\n"
        f"- Callback Phone: {booking['user_phone']}\n"
        f"- Email: {booking['user_email']}\n\n"
        f"{category_rules}\n\n"
        f"GENERAL CALL RULES:\n"
        f"1. AUTOMATED GREETINGS & HOLD: Do NOT speak during automated recordings ('All calls are recorded') or hold music. Wait until a live human greets you.\n"
        f"2. PHONE TREES (IVR): Use the DTMF keypad tool immediately when prompted ('Press 1 for appointments...').\n"
        f"3. OPENING: Once a live human answers, state why you are calling and the requested date/time.\n"
        f"4. NEGOTIATION: If {booking['preferred_time']} is unavailable, ask for the closest slot inside {booking['fallback_window']}.\n"
        f"5. CONFIRMATION: Repeat back the date, time, spelling of {booking['user_name']}, and ask for a confirmation number.\n"
        f"6. LOGGING: Call record_booking_outcome immediately before saying goodbye."
    )
    return {
        "phoneNumberId": VAPI_PHONE_NUMBER_ID,
        "customer": {"number": booking["venue_phone"]},
        "metadata": {"booking_id": booking["id"]},
        "assistant": {
            "name": "Concierge Booking Agent",
            "model": {
                "provider": "openai",
                "model": "gpt-4o-mini",
                "temperature": 0.2,
                "messages": [{"role": "system", "content": system_prompt}],
                "tools": [
                    {"type": "dtmf"},
                    {
                        "type": "function",
                        "function": {
                            "name": "record_booking_outcome",
                            "description": "Record the final result of the booking call.",
                            "parameters": {
                                "type": "object",
                                "properties": {
                                    "status": {
                                        "type": "string",
                                        "enum": ["confirmed", "unavailable", "voicemail", "failed"],
                                    },
                                    "booked_time": {"type": "string"},
                                    "confirmation_number": {"type": "string"},
                                    "notes": {"type": "string"},
                                },
                                "required": ["status"],
                            },
                        },
                    },
                ],
            },
            "voice": {"provider": "11labs", "voiceId": "burt"},
            "transcriber": {"provider": "deepgram", "model": "nova-2", "language": "en-US"},
            "voicemailDetection": {"provider": "vapi"},
            "voicemailMessage": "",
            "maxDurationSeconds": 240,
            # Keeps Vapi from ending the call during IVR menus or hold music, when the agent is silent.
            "silenceTimeoutSeconds": 150,
            "server": {
                "url": f"{PUBLIC_BASE_URL}/webhooks/vapi",
                "headers": {"X-Vapi-Secret": VAPI_WEBHOOK_SECRET},
            },
        },
    }

async def trigger_vapi_call(booking_id: str):
    booking = await db_get_booking(booking_id)
    if not booking or booking.get("status") == "cancelled":
        return
    if not booking.get("venue_phone"):
        booking["status"] = "error"
        booking["notes"] = "Missing venue_phone for voice booking."
        await db_save_booking(booking)
        return
    booking["attempts"] = (booking.get("attempts") or 0) + 1
    booking["status"] = "calling"
    await db_save_booking(booking)
    payload = build_vapi_payload(booking)
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            "https://api.vapi.ai/call",
            headers={"Authorization": f"Bearer {VAPI_API_KEY}", "Content-Type": "application/json"},
            json=payload,
        )
    if resp.status_code >= 400:
        booking["status"] = "error"
        booking["notes"] = f"Vapi API error: {resp.text}"
        await db_save_booking(booking)
        return

    data = resp.json()
    call_id = data.get("id")
    if call_id:
        CALL_TO_BOOKING[call_id] = booking_id
        booking["vapi_call_id"] = call_id
        await db_save_booking(booking)

# ---------------------------------------------------------------------------
# Channel 2: Playwright Web Booking Worker (with Decrypted Credentials)
# ---------------------------------------------------------------------------

async def run_playwright_booking(booking: Dict[str, Any]) -> Dict[str, Any]:
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        return {
            "status": "error",
            "notes": "Playwright is not installed on the server.",
        }
    target_url = (booking.get("target_url") or "").strip()
    if not target_url:
        return {"status": "error", "notes": "Missing target_url for web booking."}
    runtime_booking = dict(booking)
    if runtime_booking.get("portal_password"):
        runtime_booking["portal_password"] = decrypt_secret(runtime_booking["portal_password"])
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        context = await browser.new_context(
            user_agent=(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
            )
        )
        page = await context.new_page()
        try:
            return await dispatch_site_adapter(page, runtime_booking)
        except Exception as exc:
            return {"status": "error", "notes": f"Playwright error: {str(exc)}"}
        finally:
            await browser.close()

async def trigger_web_booking(booking_id: str):
    booking = await db_get_booking(booking_id)
    if not booking or booking.get("status") == "cancelled":
        return
    booking["attempts"] = (booking.get("attempts") or 0) + 1
    booking["status"] = "running_web"
    await db_save_booking(booking)
    outcome = await run_playwright_booking(booking)
    booking.update(outcome)
    await finalize_booking_outcome(booking)

# ---------------------------------------------------------------------------
# Outcome Finalization, ICS Generation (with Address/Maps) & Push Notifications
# ---------------------------------------------------------------------------

def generate_ics_bytes(booking: Dict[str, Any], booked_time: str) -> bytes:
    cal = Calendar()
    event = Event()
    event.name = f"{booking['booking_type'].title()}: {booking['venue_name']} ({booking['party_size']} ppl)"
    try:
        start_dt = datetime.strptime(f"{booking['target_date']} {booked_time}", "%Y-%m-%d %I:%M %p")
    except ValueError:
        start_dt = datetime.strptime(f"{booking['target_date']} {booking['preferred_time']}", "%Y-%m-%d %I:%M %p")
    event.begin = start_dt
    event.duration = timedelta(hours=2 if "dinner" in booking["booking_type"].lower() else 4)
    if booking.get("venue_address"):
        event.location = booking["venue_address"]
    event.description = (
        f"Booked via Concierge AI for {booking['user_name']}.\n"
        f"Confirmation #: {booking.get('confirmation_number', 'N/A')}\n"
        f"Address: {booking.get('venue_address', 'N/A')}\n"
        f"Directions: {booking.get('maps_url', 'N/A')}\n"
        f"Notes: {booking.get('notes', '')}"
    )
    cal.events.add(event)
    return str(cal).encode("utf-8")

async def send_expo_push(expo_token: str, title: str, body: str, extra_data: Dict[str, Any]):
    if not expo_token or not expo_token.startswith("ExponentPushToken"):
        return
    message = {
        "to": expo_token,
        "sound": "default",
        "title": title,
        "body": body,
        "data": extra_data,
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        await client.post("https://exp.host/--/api/v2/push/send", json=message)

async def finalize_booking_outcome(booking: Dict[str, Any]):
    booking_id = booking["id"]
    if booking["status"] == "confirmed":
        booked_t = booking.get("booked_time") or booking["preferred_time"]
        booking["booked_time"] = booked_t
        ics_b64 = base64.b64encode(generate_ics_bytes(booking, booked_t)).decode("utf-8")
        booking["ics_base64"] = ics_b64
        await db_save_booking(booking)
        await send_expo_push(
            booking["expo_push_token"],
            title=f"Booked: {booking['venue_name']}",
            body=f"Confirmed for {booking['party_size']} on {booking['target_date']} at {booked_t}.",
            extra_data={"booking_id": booking_id, "ics_base64": ics_b64, "maps_url": booking.get("maps_url", "")},
        )
    else:
        await db_save_booking(booking)
        await send_expo_push(
            booking["expo_push_token"],
            title=f"Update: {booking['venue_name']}",
            body=booking.get("notes") or f"Could not secure slot ({booking['status']}).",
            extra_data={"booking_id": booking_id},
        )

# ---------------------------------------------------------------------------
# API Endpoints (Mobile App + Webhooks)
# ---------------------------------------------------------------------------

@app.get("/health")
async def health_check():
    return {
        "status": "ok",
        "database": "supabase" if supabase else "in-memory",
        "user_scoped_database": bool(SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY),
        "scheduled_jobs": len(scheduler.get_jobs()),
        "google_places": bool(GOOGLE_PLACES_API_KEY),
        "stripe": bool(STRIPE_SECRET_KEY),
        "encryption": bool(fernet),
    }

@app.get("/profile")
<<<<<<< HEAD
async def get_profile(user: AuthenticatedUser = Depends(get_current_user_id)):
    profile = await db_get_profile(user.user_id) or {}
=======
async def get_profile(user_id: str = Depends(get_current_user_id)):
    profile = await db_get_profile(user_id) or {}
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
    return {
        "user_name": profile.get("user_name") or "",
        "user_email": profile.get("user_email") or "",
        "user_phone": profile.get("user_phone") or "",
        "providers_using": profile.get("providers_using") or [],
        "providers_interested": profile.get("providers_interested") or [],
<<<<<<< HEAD
        "profile_setup_complete": bool(profile.get("profile_setup_complete", False)),
=======
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
    }

@app.put("/profile")
async def update_profile(
    req: ProfileUpdate,
<<<<<<< HEAD
    user: AuthenticatedUser = Depends(get_current_user_id),
=======
    user_id: str = Depends(get_current_user_id),
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
):
    providers_using = list(dict.fromkeys(req.providers_using))
    providers_interested = list(dict.fromkeys(req.providers_interested))
    selected_providers = set(providers_using + providers_interested)
<<<<<<< HEAD
    if selected_providers - PROFILE_PROVIDER_IDS:
        raise HTTPException(status_code=422, detail="Unknown booking provider selected")
    if set(providers_using) & set(providers_interested):
        raise HTTPException(status_code=422, detail="A provider cannot be both in use and only interested")
    if not supabase:
        raise HTTPException(status_code=503, detail="Profile storage is not configured")

    profile = {
        "id": user.user_id,
        "updated_at": datetime.now(timezone.utc).isoformat(),
=======
    invalid_providers = selected_providers - PROFILE_PROVIDER_IDS
    if invalid_providers:
        raise HTTPException(status_code=422, detail="Unknown booking provider selected")
    if set(providers_using) & set(providers_interested):
        raise HTTPException(status_code=422, detail="A provider cannot be both in use and only interested")

    profile = {
        "id": user_id,
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
        "user_name": req.user_name.strip(),
        "user_email": req.user_email.strip(),
        "user_phone": req.user_phone.strip(),
        "providers_using": providers_using,
        "providers_interested": providers_interested,
<<<<<<< HEAD
        "profile_setup_complete": True,
    }
    await db_upsert_profile(profile)
    return {
        "user_name": profile["user_name"],
        "user_email": profile["user_email"],
        "user_phone": profile["user_phone"],
        "providers_using": profile["providers_using"],
        "providers_interested": profile["providers_interested"],
        "profile_setup_complete": True,
    }
=======
    }
    await db_upsert_profile(profile)
    return {key: value for key, value in profile.items() if key != "id"}
>>>>>>> 580a379 (mods for sign in with apple or google & new file)

@app.post("/bookings")
async def create_booking(
    req: BookingRequest,
    user: AuthenticatedUser = Depends(require_active_subscription),
):
    booking_id = str(uuid.uuid4())
    record = req.model_dump()
    record["channel"] = req.channel.value
    record["user_id"] = user.user_id
    if record.get("portal_password"):
        record["portal_password"] = encrypt_secret(record["portal_password"])
    # Auto-enrich address & Google Maps directions if missing
    if GOOGLE_PLACES_API_KEY and (not record.get("venue_address") or not record.get("maps_url")):
        places = await search_google_places(record["venue_name"], page_size=1)
        if places:
            top = places[0]
            record["venue_address"] = record.get("venue_address") or top.get("formattedAddress", "")
            record["maps_url"] = record.get("maps_url") or top.get("googleMapsUri", "")
            if not record.get("venue_phone"):
                raw_p = top.get("internationalPhoneNumber") or top.get("nationalPhoneNumber") or ""
                record["venue_phone"] = normalize_phone(raw_p) or raw_p
    trigger_utc = to_utc(req.trigger_at)
    if trigger_utc:
        record["trigger_at"] = trigger_utc.isoformat()
    record.update({
        "id": booking_id,
        "status": "scheduled",
        "attempts": 0,
        "created_at": datetime.now(timezone.utc).isoformat(),
    })
    await user_db_insert_booking(user, record)
    if trigger_utc and trigger_utc > datetime.now(timezone.utc):
        schedule_booking_job(booking_id, trigger_utc)
    else:
        await execute_booking(booking_id)
    return {
        "booking_id": booking_id,
        "status": record["status"],
        "venue_address": record.get("venue_address", ""),
        "maps_url": record.get("maps_url", ""),
    }

@app.get("/bookings")
async def list_bookings(user: AuthenticatedUser = Depends(get_current_user_id)):
    return await user_db_list_bookings(user)

@app.get("/bookings/{booking_id}")
async def get_booking(booking_id: str, user: AuthenticatedUser = Depends(get_current_user_id)):
    booking = await user_db_get_booking(user, booking_id)
    if not booking or booking.get("user_id") != user.user_id:
        raise HTTPException(status_code=404, detail="Booking not found")
    item = dict(booking)
    if item.get("portal_password"):
        item["portal_password"] = "********"
    return item

@app.post("/bookings/{booking_id}/cancel")
async def cancel_booking(booking_id: str, user: AuthenticatedUser = Depends(get_current_user_id)):
    booking = await user_db_get_booking(user, booking_id)
    if not booking or booking.get("user_id") != user.user_id:
        raise HTTPException(status_code=404, detail="Booking not found")
    job_id = f"booking_{booking_id}"
    if scheduler.get_job(job_id):
        scheduler.remove_job(job_id)
    booking["status"] = "cancelled"
    booking["notes"] = "Cancelled by user."
    await db_save_booking(booking)
    return {"booking_id": booking_id, "status": "cancelled"}

@app.post("/bookings/{booking_id}/retry")
async def retry_booking(booking_id: str, user: AuthenticatedUser = Depends(require_active_subscription)):
    booking = await user_db_get_booking(user, booking_id)
    if not booking or booking.get("user_id") != user.user_id:
        raise HTTPException(status_code=404, detail="Booking not found")
    booking["status"] = "scheduled"
    booking["notes"] = ""
    await db_save_booking(booking)
    await execute_booking(booking_id)
    return {"booking_id": booking_id, "status": booking["status"]}

@app.get("/bookings/{booking_id}/calendar.ics")
async def download_booking_ics(booking_id: str, user: AuthenticatedUser = Depends(get_current_user_id)):
    booking = await user_db_get_booking(user, booking_id)
    if not booking or booking.get("user_id") != user.user_id:
        raise HTTPException(status_code=404, detail="Booking not found")
    booked_t = booking.get("booked_time") or booking["preferred_time"]
    ics_bytes = generate_ics_bytes(booking, booked_t)
    filename = f"booking-{booking_id[:8]}.ics"
    return Response(
        content=ics_bytes,
        media_type="text/calendar",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

@app.post("/webhooks/vapi", dependencies=[Depends(verify_vapi_webhook_secret)])
async def vapi_webhook(request: Request):
    payload = await request.json()
    message = payload.get("message", {})
    msg_type = message.get("type")
    call_obj = message.get("call", {})
    call_id = call_obj.get("id")
    booking: Optional[Dict[str, Any]] = None
    meta_booking_id = (call_obj.get("metadata") or {}).get("booking_id")
    if meta_booking_id:
        booking = await db_get_booking(meta_booking_id)
    elif call_id:
        booking = await db_get_booking_by_call_id(call_id)
    if msg_type == "tool-calls":
        results = []
        tool_calls = message.get("toolCalls") or message.get("toolWithToolCallList") or []
        for entry in tool_calls:
            tool_call = entry.get("toolCall", entry)
            fn = tool_call.get("function", {})
            if fn.get("name") == "record_booking_outcome":
                raw_args = fn.get("arguments", {})
                if isinstance(raw_args, str):
                    try:
                        args = json.loads(raw_args)
                    except json.JSONDecodeError:
                        args = {}
                else:
                    args = raw_args or {}
                if booking:
                    booking.update({
                        "status": args.get("status", "failed"),
                        "booked_time": args.get("booked_time"),
                        "confirmation_number": args.get("confirmation_number"),
                        "notes": args.get("notes"),
                    })
                    await db_save_booking(booking)
                results.append({
                    "toolCallId": tool_call.get("id"),
                    "result": "Outcome logged successfully.",
                })
        return {"results": results}
    if msg_type == "end-of-call-report" and booking:
        ended_reason = message.get("endedReason", "")
        booking["transcript"] = message.get("transcript", "")
        if ended_reason in ["voicemail", "customer-busy", "no-answer"] and (booking.get("attempts") or 0) < 3:
            booking["status"] = "retrying"
            await db_save_booking(booking)
            retry_time = datetime.now(timezone.utc) + timedelta(seconds=20)
            schedule_booking_job(booking["id"], retry_time)
            return {"ok": True, "retrying": True}
        if booking["status"] == "calling":
            booking["status"] = "completed_unconfirmed"
            if not booking.get("notes"):
                booking["notes"] = f"Call ended ({ended_reason or 'hangup'}) before a confirmation was logged."
        await finalize_booking_outcome(booking)
    return {"ok": True}

