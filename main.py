import os
import uuid
import hmac
import base64
from datetime import datetime, timedelta
from typing import Optional, Dict, Any
import httpx
from fastapi import FastAPI, HTTPException, Request, Depends, Header
from fastapi.middleware.cors import CORSMiddleware
from enum import Enum
from pydantic import BaseModel, Field 
from typing import Optional, Dict, Any
from datetime import datetime
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from ics import Calendar, Event
from dotenv import load_dotenv
from supabase import create_client, Client

load_dotenv()

app = FastAPI(title="Concierge Voice AI Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

scheduler = AsyncIOScheduler()

VAPI_API_KEY = os.getenv("VAPI_API_KEY", "your_vapi_private_key")
VAPI_PHONE_NUMBER_ID = os.getenv("VAPI_PHONE_NUMBER_ID", "your_vapi_phone_id")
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


def db_save_booking(record: Dict[str, Any]):
    BOOKINGS[record["id"]] = record
    if supabase:
        row = {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in record.items()}
        supabase.table("bookings").upsert(row).execute()


def db_get_booking(booking_id: str) -> Optional[Dict[str, Any]]:
    if supabase:
        res = supabase.table("bookings").select("*").eq("id", booking_id).execute()
        if res.data:
            BOOKINGS[booking_id] = res.data[0]
            return res.data[0]
    return BOOKINGS.get(booking_id)


def db_list_bookings():
    if supabase:
        res = supabase.table("bookings").select("*").order("created_at", desc=True).limit(50).execute()
        return res.data or []
    return sorted(BOOKINGS.values(), key=lambda x: x.get("created_at", ""), reverse=True)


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

class BookingRequest(BaseModel):
    user_name: str
    user_phone: str
    user_email: str
    expo_push_token: str
    booking_type: str
    venue_name: str
    venue_phone: str
    target_date: str
    preferred_time: str
    fallback_window: str
    party_size: int
    trigger_at: Optional[datetime] = None
    id: str
    category: BookingCategory
    target_name: str               # e.g., "Barry's Bootcamp", "Dr. Smith", "Bavette's"
    target_url: Optional[str] = None
    target_phone: Optional[str] = None
    execute_at: datetime           # Exact drop/opening time for APScheduler
    preferred_time_start: str      # e.g., "07:00" or "18:30"
    preferred_time_end: str
    user_contact: Dict[str, str]   # {"name": "...", "email": "...", "phone": "..."}
    metadata: Dict[str, Any] = Field(default_factory=dict)


@app.on_event("startup")
async def startup_event():
    scheduler.start()
    if supabase:
        res = supabase.table("bookings").select("*").eq("status", "scheduled").execute()
        for row in res.data or []:
            BOOKINGS[row["id"]] = row
            if row.get("trigger_at"):
                run_time = datetime.fromisoformat(row["trigger_at"]).replace(tzinfo=None)
                if run_time > datetime.now():
                    scheduler.add_job(trigger_vapi_call, "date", run_date=run_time, args=[row["id"]])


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
    booking = db_get_booking(booking_id)
    if not booking:
        return

    booking["attempts"] = (booking.get("attempts") or 0) + 1
    booking["status"] = "calling"
    db_save_booking(booking)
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
            db_save_booking(booking)
            return

        data = resp.json()
        call_id = data.get("id")
        if call_id:
            CALL_TO_BOOKING[call_id] = booking_id


def generate_ics_base64(booking: Dict[str, Any], booked_time: str) -> str:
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
    return base64.b64encode(str(cal).encode("utf-8")).decode("utf-8")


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


@app.get("/health")
async def health_check():
    return {"status": "ok", "database": "supabase" if supabase else "in-memory"}


@app.post("/bookings", dependencies=[Depends(verify_app_api_key)])
async def create_booking(req: BookingRequest):
    booking_id = str(uuid.uuid4())
    record = req.model_dump()
    if record.get("trigger_at") and isinstance(record["trigger_at"], datetime):
        record["trigger_at"] = record["trigger_at"].isoformat()
    record.update({
        "id": booking_id,
        "status": "scheduled",
        "attempts": 0,
        "created_at": datetime.now().isoformat(),
    })
    db_save_booking(record)

    if req.trigger_at:
        run_time = req.trigger_at.replace(tzinfo=None)
        if run_time > datetime.now():
            scheduler.add_job(trigger_vapi_call, "date", run_date=run_time, args=[booking_id])
        else:
            await trigger_vapi_call(booking_id)
    else:
        await trigger_vapi_call(booking_id)

    return {"booking_id": booking_id, "status": record["status"]}


@app.get("/bookings", dependencies=[Depends(verify_app_api_key)])
async def list_bookings():
    return db_list_bookings()


@app.get("/bookings/{booking_id}", dependencies=[Depends(verify_app_api_key)])
async def get_booking(booking_id: str):
    booking = db_get_booking(booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")
    return booking


@app.post("/webhooks/vapi", dependencies=[Depends(verify_vapi_webhook_secret)])
async def vapi_webhook(request: Request):
    payload = await request.json()
    message = payload.get("message", {})
    msg_type = message.get("type")
    call_id = message.get("call", {}).get("id")
    booking_id = CALL_TO_BOOKING.get(call_id)

    if msg_type == "tool-calls":
        results = []
        for tool_call in message.get("toolCalls", []):
            if tool_call.get("function", {}).get("name") == "record_booking_outcome":
                args = tool_call["function"].get("arguments", {})
                if booking_id:
                    booking = db_get_booking(booking_id)
                    if booking:
                        booking.update(
                            {
                                "status": args.get("status", "failed"),
                                "booked_time": args.get("booked_time"),
                                "confirmation_number": args.get("confirmation_number"),
                                "notes": args.get("notes"),
                            }
                        )
                        db_save_booking(booking)
                results.append({"toolCallId": tool_call["id"], "result": "Outcome logged successfully."})
        return {"results": results}

    if msg_type == "end-of-call-report" and booking_id:
        booking = db_get_booking(booking_id)
        if not booking:
            return {"ok": True}

        ended_reason = message.get("endedReason", "")
        booking["transcript"] = message.get("transcript", "")

        if ended_reason in ["voicemail", "customer-busy", "no-answer"] and (booking.get("attempts") or 0) < 3:
            booking["status"] = "retrying"
            db_save_booking(booking)
            retry_time = datetime.now() + timedelta(seconds=20)
            scheduler.add_job(trigger_vapi_call, "date", run_date=retry_time, args=[booking_id])
            return {"ok": True, "retrying": True}

        if booking["status"] == "calling":
            booking["status"] = "completed_unconfirmed"
            if not booking.get("notes"):
                booking["notes"] = f"Call ended ({ended_reason or 'hangup'}) before a confirmation was logged."

        if booking["status"] == "confirmed":
            booked_t = booking.get("booked_time") or booking["preferred_time"]
            booking["booked_time"] = booked_t
            ics_b64 = generate_ics_base64(booking, booked_t)
            booking["ics_base64"] = ics_b64
            db_save_booking(booking)
            await send_expo_push(
                booking["expo_push_token"],
                title=f"Booked: {booking['venue_name']}",
                body=f"Confirmed for {booking['party_size']} on {booking['target_date']} at {booked_t}.",
                extra_data={"booking_id": booking_id, "ics_base64": ics_b64},
            )
        else:
            db_save_booking(booking)
            await send_expo_push(
                booking["expo_push_token"],
                title=f"Update: {booking['venue_name']}",
                body=booking.get("notes") or f"Could not secure slot ({booking['status']}).",
                extra_data={"booking_id": booking_id},
            )

    return {"ok": True}
