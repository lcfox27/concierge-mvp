import os
import json
import uuid
import hmac
import base64
import asyncio
from datetime import datetime, timedelta, timezone
from typing import Optional, Dict, Any
from enum import Enum

import httpx
from fastapi import FastAPI, HTTPException, Request, Depends, Header
from fastapi.responses import Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from ics import Calendar, Event
from dotenv import load_dotenv
from supabase import create_client, Client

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

VAPI_API_KEY = os.getenv("VAPI_API_KEY", "")
VAPI_PHONE_NUMBER_ID = os.getenv("VAPI_PHONE_NUMBER_ID", "")
NGROK_BASE_URL = os.getenv("NGROK_BASE_URL", "https://your-domain.up.railway.app").rstrip("/")
APP_API_KEY = os.getenv("APP_API_KEY", "")
VAPI_WEBHOOK_SECRET = os.getenv("VAPI_WEBHOOK_SECRET", "")

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_KEY = os.getenv("SUPABASE_SERVICE_KEY", "")
supabase: Optional[Client] = (
    create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    if SUPABASE_URL and SUPABASE_SERVICE_KEY
    else None
)

BOOKINGS: Dict[str, Dict[str, Any]] = {}
CALL_TO_BOOKING: Dict[str, str] = {}


# ---------------------------------------------------------------------------
# Timezone & Database Helpers (Non-Blocking)
# ---------------------------------------------------------------------------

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


async def db_list_bookings():
    if supabase:
        res = await asyncio.to_thread(
            lambda: supabase.table("bookings").select("*").order("created_at", desc=True).limit(50).execute()
        )
        return res.data or []
    return sorted(BOOKINGS.values(), key=lambda x: x.get("created_at", ""), reverse=True)


# ---------------------------------------------------------------------------
# Security & Schemas
# ---------------------------------------------------------------------------

def verify_app_api_key(x_api_key: Optional[str] = Header(default=None)):
    if not APP_API_KEY:
        raise HTTPException(status_code=500, detail="Server misconfigured: APP_API_KEY not set")
    if not x_api_key or not hmac.compare_digest(x_api_key, APP_API_KEY):
        raise HTTPException(status_code=401, detail="Unauthorized: Invalid or missing X-API-Key")


def verify_vapi_webhook_secret(x_vapi_secret: Optional[str] = Header(default=None)):
    if not VAPI_WEBHOOK_SECRET:
        raise HTTPException(status_code=500, detail="Server misconfigured: VAPI_WEBHOOK_SECRET not set")
    if not x_vapi_secret or not hmac.compare_digest(x_vapi_secret, VAPI_WEBHOOK_SECRET):
        raise HTTPException(status_code=401, detail="Unauthorized webhook request")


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
    expo_push_token: str
    booking_type: str
    channel: BookingChannel = BookingChannel.VOICE
    venue_name: str
    venue_phone: Optional[str] = ""
    target_url: Optional[str] = ""
    portal_username: Optional[str] = ""
    portal_password: Optional[str] = ""
    target_date: str
    preferred_time: str
    fallback_window: str
    party_size: int = 1
    extra_details: Optional[str] = ""
    trigger_at: Optional[datetime] = None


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
            if run_time and run_time > now_utc:
                schedule_booking_job(row["id"], run_time)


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
        f"6. LOGGING: Call `record_booking_outcome` immediately before saying goodbye."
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
            "server": {
                "url": f"{NGROK_BASE_URL}/webhooks/vapi",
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
# Channel 2: Playwright Web Booking Worker
# ---------------------------------------------------------------------------

async def run_playwright_booking(booking: Dict[str, Any]) -> Dict[str, Any]:
    """
    Headless Playwright runner for web portals / reservation forms.
    Extend site-specific handlers (e.g. Resy, OpenTable, ForeUP, Mindbody) by domain.
    """
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        return {
            "status": "error",
            "notes": "Playwright is not installed on the server. Run `pip install playwright && playwright install chromium`.",
        }

    target_url = (booking.get("target_url") or "").strip()
    if not target_url:
        return {"status": "error", "notes": "Missing target_url for web booking."}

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
            await page.goto(target_url, wait_until="domcontentloaded", timeout=25000)

            if booking.get("portal_username") and booking.get("portal_password"):
                user_input = page.locator('input[type="email"], input[name*="user" i], input[name*="email" i]').first
                pass_input = page.locator('input[type="password"]').first
                if await user_input.count() > 0 and await pass_input.count() > 0:
                    await user_input.fill(booking["portal_username"])
                    await pass_input.fill(booking["portal_password"])
                    await pass_input.press("Enter")
                    await page.wait_for_timeout(2500)

            name_field = page.locator('input[name*="name" i], input[placeholder*="name" i]').first
            email_field = page.locator('input[type="email"], input[name*="email" i]').first
            phone_field = page.locator('input[type="tel"], input[name*="phone" i]').first

            if await name_field.count() > 0:
                await name_field.fill(booking["user_name"])
            if await email_field.count() > 0:
                await email_field.fill(booking["user_email"])
            if await phone_field.count() > 0:
                await phone_field.fill(booking["user_phone"])

            page_title = await page.title()
            return {
                "status": "completed_unconfirmed",
                "notes": f"Loaded '{page_title}' and pre-filled guest fields. Add site-specific selector adapter for auto-submit.",
            }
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
# Outcome Finalization, ICS Generation & Push Notifications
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
    event.description = (
        f"Booked via Concierge AI for {booking['user_name']}.\n"
        f"Confirmation #: {booking.get('confirmation_number', 'N/A')}\n"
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
            extra_data={"booking_id": booking_id, "ics_base64": ics_b64},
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
        "scheduled_jobs": len(scheduler.get_jobs()),
    }


@app.post("/bookings", dependencies=[Depends(verify_app_api_key)])
async def create_booking(req: BookingRequest):
    booking_id = str(uuid.uuid4())
    record = req.model_dump()
    record["channel"] = req.channel.value

    trigger_utc = to_utc(req.trigger_at)
    if trigger_utc:
        record["trigger_at"] = trigger_utc.isoformat()

    record.update({
        "id": booking_id,
        "status": "scheduled",
        "attempts": 0,
        "created_at": datetime.now(timezone.utc).isoformat(),
    })
    await db_save_booking(record)

    if trigger_utc and trigger_utc > datetime.now(timezone.utc):
        schedule_booking_job(booking_id, trigger_utc)
    else:
        await execute_booking(booking_id)

    return {"booking_id": booking_id, "status": record["status"]}


@app.get("/bookings", dependencies=[Depends(verify_app_api_key)])
async def list_bookings():
    return await db_list_bookings()


@app.get("/bookings/{booking_id}", dependencies=[Depends(verify_app_api_key)])
async def get_booking(booking_id: str):
    booking = await db_get_booking(booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")
    return booking


@app.post("/bookings/{booking_id}/cancel", dependencies=[Depends(verify_app_api_key)])
async def cancel_booking(booking_id: str):
    booking = await db_get_booking(booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")

    job_id = f"booking_{booking_id}"
    if scheduler.get_job(job_id):
        scheduler.remove_job(job_id)

    booking["status"] = "cancelled"
    booking["notes"] = "Cancelled by user."
    await db_save_booking(booking)
    return {"booking_id": booking_id, "status": "cancelled"}


@app.post("/bookings/{booking_id}/retry", dependencies=[Depends(verify_app_api_key)])
async def retry_booking(booking_id: str):
    booking = await db_get_booking(booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")

    booking["status"] = "scheduled"
    booking["notes"] = ""
    await db_save_booking(booking)
    await execute_booking(booking_id)
    return {"booking_id": booking_id, "status": booking["status"]}


@app.get("/bookings/{booking_id}/calendar.ics", dependencies=[Depends(verify_app_api_key)])
async def download_booking_ics(booking_id: str):
    booking = await db_get_booking(booking_id)
    if not booking:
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
