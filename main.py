import os
import uuid
import base64
from datetime import datetime, timedelta
from typing import Optional, Dict, Any
import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from ics import Calendar, Event
from dotenv import load_dotenv

load_dotenv()

app = FastAPI(title="Concierge Voice AI Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Tighten to your domain in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

scheduler = AsyncIOScheduler()

# Environment variables
VAPI_API_KEY = os.getenv("VAPI_API_KEY", "your_vapi_private_key")
VAPI_PHONE_NUMBER_ID = os.getenv("VAPI_PHONE_NUMBER_ID", "your_vapi_phone_id")
NGROK_BASE_URL = os.getenv("NGROK_BASE_URL", "https://your-domain.ngrok-free.app")

# In-memory store for MVP testing (swap for Supabase/Postgres in production)
BOOKINGS: Dict[str, Dict[str, Any]] = {}
CALL_TO_BOOKING: Dict[str, str] = {}


class BookingRequest(BaseModel):
    user_name: str
    user_phone: str
    user_email: str
    expo_push_token: str
    booking_type: str  # e.g., "dinner reservation" or "golf tee time"
    venue_name: str
    venue_phone: str  # E.164 format e.g., "+13122450909"
    target_date: str  # e.g., "2026-12-12"
    preferred_time: str  # e.g., "07:30 AM"
    fallback_window: str  # e.g., "07:00 AM to 09:00 AM"
    party_size: int
    trigger_at: Optional[datetime] = None  # None = call immediately


@app.on_event("startup")
async def startup_event():
    scheduler.start()


def build_vapi_payload(booking: Dict[str, Any]) -> Dict[str, Any]:
    system_prompt = (
        f"You are a polite, efficient executive assistant calling on behalf of {booking['user_name']} "
        f"to book a {booking['booking_type']}.\n\n"
        f"BOOKING DETAILS:\n"
        f"- Venue: {booking['venue_name']}\n"
        f"- Date: {booking['target_date']}\n"
        f"- Preferred Time: {booking['preferred_time']}\n"
        f"- Acceptable Fallback Window: {booking['fallback_window']}\n"
        f"- Party Size: {booking['party_size']}\n"
        f"- Guest Name: {booking['user_name']}\n"
        f"- Guest Callback Phone: {booking['user_phone']}\n"
        f"- Guest Email: {booking['user_email']}\n\n"
        f"RULES:\n"
        f"1. Once a human answers, say: 'Hi! I am calling to book a {booking['booking_type']} for "
        f"{booking['party_size']} on {booking['target_date']} around {booking['preferred_time']} under {booking['user_name']}.'\n"
        f"2. If you hear an automated IVR menu, use the DTMF keypad tool to press the matching digit immediately.\n"
        f"3. If placed on hold, remain completely silent and wait. Do not speak over hold music.\n"
        f"4. If {booking['preferred_time']} is unavailable, ask for the closest slot inside {booking['fallback_window']}.\n"
        f"5. If a credit card hold is required over the phone, politely decline, log it in notes, and end the call.\n"
        f"6. Once secured, repeat back the exact date, time, party size, and spelling of {booking['user_name']}.\n"
        f"7. Call `record_booking_outcome` immediately with the final result before saying goodbye."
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
                            "description": "Record the final result of the reservation or tee time call.",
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
            "serverUrl": f"{NGROK_BASE_URL}/webhooks/vapi",
        },
    }


async def trigger_vapi_call(booking_id: str):
    booking = BOOKINGS.get(booking_id)
    if not booking:
        return

    booking["attempts"] += 1
    booking["status"] = "calling"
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
            return

        data = resp.json()
        call_id = data.get("id")
        if call_id:
            CALL_TO_BOOKING[call_id] = booking_id


def generate_ics_base64(booking: Dict[str, Any], booked_time: str) -> str:
    cal = Calendar()
    event = Event()
    event.name = f"{booking['booking_type'].title()}: {booking['venue_name']} ({booking['party_size']} ppl)"
    start_dt = datetime.strptime(f"{booking['target_date']} {booked_time}", "%Y-%m-%d %I:%M %p")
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
    if not expo_token.startswith("ExponentPushToken"):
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


@app.post("/bookings")
async def create_booking(req: BookingRequest):
    booking_id = str(uuid.uuid4())
    record = req.model_dump()
    record.update({"id": booking_id, "status": "scheduled", "attempts": 0})
    BOOKINGS[booking_id] = record

    if req.trigger_at:
        run_time = req.trigger_at.replace(tzinfo=None)
        if run_time > datetime.now():
            scheduler.add_job(trigger_vapi_call, "date", run_date=run_time, args=[booking_id])
        else:
            await trigger_vapi_call(booking_id)
    else:
        await trigger_vapi_call(booking_id)

    return {"booking_id": booking_id, "status": record["status"]}


@app.get("/bookings")
async def list_bookings():
    return list(BOOKINGS.values())

@app.get("/bookings/{booking_id}")
async def get_booking(booking_id: str):
    if booking_id not in BOOKINGS:
        raise HTTPException(status_code=404, detail="Booking not found")
    return BOOKINGS[booking_id]


@app.post("/webhooks/vapi")
async def vapi_webhook(request: Request):
    payload = await request.json()
    message = payload.get("message", {})
    msg_type = message.get("type")
    call_id = message.get("call", {}).get("id")
    booking_id = CALL_TO_BOOKING.get(call_id)

    # 1. Handle mid-call function tool invocation
    if msg_type == "tool-calls":
        results = []
        for tool_call in message.get("toolCalls", []):
            if tool_call.get("function", {}).get("name") == "record_booking_outcome":
                args = tool_call["function"].get("arguments", {})
                if booking_id and booking_id in BOOKINGS:
                    BOOKINGS[booking_id].update(
                        {
                            "status": args.get("status", "failed"),
                            "booked_time": args.get("booked_time"),
                            "confirmation_number": args.get("confirmation_number"),
                            "notes": args.get("notes"),
                        }
                    )
                results.append({"toolCallId": tool_call["id"], "result": "Outcome logged successfully."})
        return {"results": results}

    # 2. Handle post-call report, automatic retry, and push notification
    if msg_type == "end-of-call-report" and booking_id and booking_id in BOOKINGS:
        booking = BOOKINGS[booking_id]
        ended_reason = message.get("endedReason", "")
        booking["transcript"] = message.get("transcript", "")

        # Retry up to 3 times (every 20s) if line was busy or hit voicemail right at open
        if ended_reason in ["voicemail", "customer-busy", "no-answer"] and booking["attempts"] < 3:
            booking["status"] = "retrying"
            retry_time = datetime.now() + timedelta(seconds=20)
            scheduler.add_job(trigger_vapi_call, "date", run_date=retry_time, args=[booking_id])
            return {"ok": True, "retrying": True}

        if booking["status"] == "confirmed" and booking.get("booked_time"):
            ics_b64 = generate_ics_base64(booking, booking["booked_time"])
            booking["ics_base64"] = ics_b64
            await send_expo_push(
                booking["expo_push_token"],
                title=f"Booked: {booking['venue_name']}",
                body=f"Confirmed for {booking['party_size']} on {booking['target_date']} at {booking['booked_time']}.",
                extra_data={"booking_id": booking_id, "ics_base64": ics_b64},
            )
        else:
            await send_expo_push(
                booking["expo_push_token"],
                title=f"Update: {booking['venue_name']}",
                body=booking.get("notes") or f"Could not secure slot ({booking['status']}).",
                extra_data={"booking_id": booking_id},
            )

    return {"ok": True}
