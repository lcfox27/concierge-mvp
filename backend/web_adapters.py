import re
from datetime import datetime
from typing import Dict, Any, List, Optional
from urllib.parse import urlparse, parse_qs, urlencode, urlunparse
from playwright.async_api import Page


def _parse_time_to_minutes(time_str: str) -> Optional[int]:
    """Converts strings like '7:30 PM', '19:30', or '7:30pm' into minutes from midnight."""
    cleaned = time_str.strip().upper().replace(".", "")
    for fmt in ("%I:%M %p", "%I:%M%p", "%H:%M", "%I %p", "%I%p"):
        try:
            dt = datetime.strptime(cleaned, fmt)
            return dt.hour * 60 + dt.minute
        except ValueError:
            continue
    return None


def _parse_window_minutes(preferred_time: str, fallback_window: str) -> tuple[int, int]:
    """Builds a [min_minutes, max_minutes] target range from preferred_time and fallback_window."""
    pref_mins = _parse_time_to_minutes(preferred_time) or (19 * 60)
    parts = re.split(r"\s*(?:-|to|–|—)\s*", fallback_window.strip(), flags=re.IGNORECASE)
    if len(parts) == 2:
        start_m = _parse_time_to_minutes(parts[0])
        end_m = _parse_time_to_minutes(parts[1])
        if start_m is not None and end_m is not None:
            return (min(start_m, pref_mins), max(end_m, pref_mins))
    return (pref_mins - 60, pref_mins + 60)


def _pick_closest_slot(slot_texts: List[str], preferred_time: str, fallback_window: str) -> Optional[int]:
    """Returns the index of the slot text whose time is closest to preferred_time inside fallback_window."""
    pref_mins = _parse_time_to_minutes(preferred_time)
    if pref_mins is None:
        return 0 if slot_texts else None

    min_m, max_m = _parse_window_minutes(preferred_time, fallback_window)
    best_idx = None
    best_diff = 10**9

    for idx, text in enumerate(slot_texts):
        match = re.search(r"(\d{1,2}:\d{2}\s*(?:AM|PM|am|pm)?)", text)
        if not match:
            continue
        slot_mins = _parse_time_to_minutes(match.group(1))
        if slot_mins is None:
            continue
        if min_m <= slot_mins <= max_m:
            diff = abs(slot_mins - pref_mins)
            if diff < best_diff:
                best_diff = diff
                best_idx = idx
    return best_idx


async def handle_resy(page: Page, booking: Dict[str, Any]) -> Dict[str, Any]:
    """Resy adapter: injects date & party_size params, selects closest slot, and handles checkout."""
    parsed = urlparse(booking["target_url"])
    qs = parse_qs(parsed.query)
    qs["date"] = [booking["target_date"]]
    qs["seats"] = [str(booking["party_size"])]
    target_url = urlunparse(parsed._replace(query=urlencode(qs, doseq=True)))

    await page.goto(target_url, wait_until="networkidle", timeout=30000)

    if booking.get("portal_username") and booking.get("portal_password"):
        login_btn = page.locator('button:has-text("Log in"), a:has-text("Log in")').first
        if await login_btn.count() > 0:
            await login_btn.click()
            await page.wait_for_timeout(1200)
            email_in = page.locator('input[name="email"], input[type="email"]').first
            pass_in = page.locator('input[name="password"], input[type="password"]').first
            if await email_in.count() > 0 and await pass_in.count() > 0:
                await email_in.fill(booking["portal_username"])
                await pass_in.fill(booking["portal_password"])
                await pass_in.press("Enter")
                await page.wait_for_timeout(2500)

    slots = page.locator('button[data-test-id*="reservation-button"], button.ReservationButton')
    count = await slots.count()
    if count == 0:
        return {
            "status": "unavailable",
            "notes": f"No Resy time slots visible for {booking['target_date']} (party of {booking['party_size']}).",
        }

    slot_texts = [await slots.nth(i).inner_text() for i in range(count)]
    best_idx = _pick_closest_slot(slot_texts, booking["preferred_time"], booking["fallback_window"])
    if best_idx is None:
        return {
            "status": "unavailable",
            "notes": f"Resy slots found ({', '.join(slot_texts[:5])}), but none inside {booking['fallback_window']}.",
        }

    chosen_text = slot_texts[best_idx].strip().replace("\n", " ")
    await slots.nth(best_idx).click()
    await page.wait_for_timeout(2500)

    reserve_btn = page.locator('button:has-text("Reserve Now"), button:has-text("Complete Reservation")').first
    if await reserve_btn.count() > 0 and not booking.get("portal_password"):
        return {
            "status": "completed_unconfirmed",
            "booked_time": chosen_text,
            "notes": f"Held Resy slot ({chosen_text}) at checkout; sign-in or card confirmation required.",
        }

    if await reserve_btn.count() > 0:
        await reserve_btn.click()
        await page.wait_for_timeout(3500)
        return {
            "status": "confirmed",
            "booked_time": chosen_text,
            "notes": f"Booked Resy slot ({chosen_text}) via automated web concierge.",
        }

    return {
        "status": "completed_unconfirmed",
        "booked_time": chosen_text,
        "notes": f"Selected Resy slot ({chosen_text}); verify checkout drawer.",
    }


async def handle_opentable(page: Page, booking: Dict[str, Any]) -> Dict[str, Any]:
    """OpenTable adapter: passes dateTime & covers params, picks closest slot, and fills guest form."""
    parsed = urlparse(booking["target_url"])
    qs = parse_qs(parsed.query)
    pref_mins = _parse_time_to_minutes(booking["preferred_time"]) or (19 * 60)
    hh, mm = divmod(pref_mins, 60)
    qs["dateTime"] = [f"{booking['target_date']}T{hh:02d}:{mm:02d}:00"]
    qs["covers"] = [str(booking["party_size"])]
    target_url = urlunparse(parsed._replace(query=urlencode(qs, doseq=True)))

    await page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
    await page.wait_for_timeout(2000)

    slots = page.locator('[data-test="time-slot"], a[data-auto="timeslot"], button[data-test*="time-slot"]')
    count = await slots.count()
    if count == 0:
        return {
            "status": "unavailable",
            "notes": f"No OpenTable slots found on {booking['target_date']} for {booking['party_size']} guests.",
        }

    slot_texts = [await slots.nth(i).inner_text() for i in range(count)]
    best_idx = _pick_closest_slot(slot_texts, booking["preferred_time"], booking["fallback_window"])
    if best_idx is None:
        return {
            "status": "unavailable",
            "notes": f"OpenTable slots ({', '.join(slot_texts[:5])}) fell outside {booking['fallback_window']}.",
        }

    chosen_text = slot_texts[best_idx].strip().replace("\n", " ")
    await slots.nth(best_idx).click()
    await page.wait_for_timeout(2500)

    parts = booking["user_name"].strip().split(" ", 1)
    first_name = parts[0]
    last_name = parts[1] if len(parts) > 1 else "Guest"

    first_in = page.locator('input[name="firstName"], input[id*="firstName"]').first
    last_in = page.locator('input[name="lastName"], input[id*="lastName"]').first
    phone_in = page.locator('input[name="phoneNumber"], input[type="tel"]').first
    email_in = page.locator('input[name="email"], input[type="email"]').first

    if await first_in.count() > 0:
        await first_in.fill(first_name)
    if await last_in.count() > 0:
        await last_in.fill(last_name)
    if await phone_in.count() > 0:
        await phone_in.fill(booking["user_phone"])
    if await email_in.count() > 0:
        await email_in.fill(booking["user_email"])

    cc_field = page.locator('input[name*="card" i], iframe[title*="card" i]').first
    if await cc_field.count() > 0:
        return {
            "status": "completed_unconfirmed",
            "booked_time": chosen_text,
            "notes": f"Filled OpenTable form for {chosen_text}; credit card guarantee required to finish.",
        }

    complete_btn = page.locator('button:has-text("Complete reservation"), button[data-test="complete-reservation"]').first
    if await complete_btn.count() > 0:
        await complete_btn.click()
        await page.wait_for_timeout(3500)
        conf_el = page.locator('[data-test="confirmation-number"], :text-matches("Confirmation #", "i")').first
        conf_num = (await conf_el.inner_text()).strip() if await conf_el.count() > 0 else ""
        return {
            "status": "confirmed",
            "booked_time": chosen_text,
            "confirmation_number": conf_num,
            "notes": f"Booked OpenTable reservation for {chosen_text}.",
        }

    return {
        "status": "completed_unconfirmed",
        "booked_time": chosen_text,
        "notes": f"Pre-filled OpenTable details for {chosen_text}; manual submit required.",
    }


async def handle_tock(page: Page, booking: Dict[str, Any]) -> Dict[str, Any]:
    """
    Tock (exploretock.com) adapter: appends date, size, and time query params to the venue search URL,
    selects the closest available offering inside fallback_window, and pauses safely before deposit payment.
    """
    parsed = urlparse(booking["target_url"])
    qs = parse_qs(parsed.query)
    pref_mins = _parse_time_to_minutes(booking["preferred_time"]) or (19 * 60)
    hh, mm = divmod(pref_mins, 60)
    qs["date"] = [booking["target_date"]]
    qs["size"] = [str(booking["party_size"])]
    qs["time"] = [f"{hh:02d}:{mm:02d}"]
    target_url = urlunparse(parsed._replace(query=urlencode(qs, doseq=True)))

    await page.goto(target_url, wait_until="networkidle", timeout=30000)

    if booking.get("portal_username") and booking.get("portal_password"):
        login_btn = page.locator('button:has-text("Log in"), a:has-text("Log in")').first
        if await login_btn.count() > 0:
            await login_btn.click()
            await page.wait_for_timeout(1200)
            email_in = page.locator('input[name="email"], input[type="email"]').first
            pass_in = page.locator('input[name="password"], input[type="password"]').first
            if await email_in.count() > 0 and await pass_in.count() > 0:
                await email_in.fill(booking["portal_username"])
                await pass_in.fill(booking["portal_password"])
                await pass_in.press("Enter")
                await page.wait_for_timeout(2500)

    slots = page.locator('button[data-testid*="search-result-time"], button.Consumer-resultsListItemTime, button:has-text("PM"), button:has-text("AM")')
    count = await slots.count()
    if count == 0:
        return {
            "status": "unavailable",
            "notes": f"No Tock experiences/tables available on {booking['target_date']} for {booking['party_size']} guests.",
        }

    slot_texts = [await slots.nth(i).inner_text() for i in range(count)]
    best_idx = _pick_closest_slot(slot_texts, booking["preferred_time"], booking["fallback_window"])
    if best_idx is None:
        return {
            "status": "unavailable",
            "notes": f"Tock times found ({', '.join(slot_texts[:5])}), but none inside {booking['fallback_window']}.",
        }

    chosen_text = slot_texts[best_idx].strip().replace("\n", " ")
    await slots.nth(best_idx).click()
    await page.wait_for_timeout(2500)

    # Tock frequently requires prepaid tickets/deposits; pause cleanly at checkout for human-in-the-loop review
    pay_btn = page.locator('button:has-text("Complete purchase"), button:has-text("Complete reservation"), input[name*="card" i]').first
    if await pay_btn.count() > 0:
        return {
            "status": "completed_unconfirmed",
            "booked_time": chosen_text,
            "notes": f"Held Tock slot ({chosen_text}) in cart; payment/deposit confirmation required in Tock.",
        }

    return {
        "status": "completed_unconfirmed",
        "booked_time": chosen_text,
        "notes": f"Selected Tock slot ({chosen_text}); verify checkout screen.",
    }


async def handle_mindbody(page: Page, booking: Dict[str, Any]) -> Dict[str, Any]:
    """
    Mindbody (mindbodyonline.com) fitness class adapter: logs into studio account (if supplied),
    filters by date/instructor/class notes, and clicks 'Book' on the closest class time.
    """
    await page.goto(booking["target_url"], wait_until="domcontentloaded", timeout=30000)
    await page.wait_for_timeout(2000)

    if booking.get("portal_username") and booking.get("portal_password"):
        sign_in = page.locator('button:has-text("Sign In"), a:has-text("Sign In"), button:has-text("Log In")').first
        if await sign_in.count() > 0:
            await sign_in.click()
            await page.wait_for_timeout(1200)
        user_in = page.locator('input[type="email"], input[name*="username" i], input[name*="email" i]').first
        pass_in = page.locator('input[type="password"]').first
        if await user_in.count() > 0 and await pass_in.count() > 0:
            await user_in.fill(booking["portal_username"])
            await pass_in.fill(booking["portal_password"])
            await pass_in.press("Enter")
            await page.wait_for_timeout(3000)

    # Locate class schedule rows containing both a time and a Book / Sign Up button
    class_rows = page.locator('tr:has(button:has-text("Book"), a:has-text("Sign Up")), div[class*="schedule" i]:has(button:has-text("Book"))')
    count = await class_rows.count()
    if count == 0:
        return {
            "status": "unavailable",
            "notes": f"No open Mindbody classes found on {booking['target_date']} at {booking['venue_name']}.",
        }

    row_texts = [await class_rows.nth(i).inner_text() for i in range(count)]
    best_idx = _pick_closest_slot(row_texts, booking["preferred_time"], booking["fallback_window"])
    if best_idx is None:
        return {
            "status": "unavailable",
            "notes": f"Mindbody classes found, but none inside {booking['fallback_window']}.",
        }

    chosen_row = class_rows.nth(best_idx)
    row_summary = " ".join((await chosen_row.inner_text()).split())[:80]
    time_match = re.search(r"(\d{1,2}:\d{2}\s*(?:AM|PM|am|pm)?)", row_summary)
    chosen_time = time_match.group(1) if time_match else booking["preferred_time"]

    book_btn = chosen_row.locator('button:has-text("Book"), a:has-text("Sign Up"), button:has-text("Reserve")').first
    if await book_btn.count() > 0:
        await book_btn.click()
        await page.wait_for_timeout(2500)

        confirm_btn = page.locator('button:has-text("Confirm"), button:has-text("Complete Booking"), button:has-text("Make a Single Reservation")').first
        if await confirm_btn.count() > 0 and booking.get("portal_password"):
            await confirm_btn.click()
            await page.wait_for_timeout(3000)
            return {
                "status": "confirmed",
                "booked_time": chosen_time,
                "notes": f"Booked Mindbody class ({row_summary}).",
            }

        return {
            "status": "completed_unconfirmed",
            "booked_time": chosen_time,
            "notes": f"Selected Mindbody class ({row_summary}); studio login or pass confirmation required.",
        }

    return {
        "status": "unavailable",
        "notes": f"Class found ({row_summary}), but no active Book button was available.",
    }


async def handle_foreup(page: Page, booking: Dict[str, Any]) -> Dict[str, Any]:
    """ForeUP Golf Tee Time adapter: logs into golfer portal, filters player count & date, and books closest slot."""
    await page.goto(booking["target_url"], wait_until="domcontentloaded", timeout=30000)
    await page.wait_for_timeout(1500)

    if booking.get("portal_username") and booking.get("portal_password"):
        login_trigger = page.locator('button:has-text("Login"), a:has-text("Login")').first
        if await login_trigger.count() > 0:
            await login_trigger.click()
            await page.wait_for_timeout(1000)
        user_in = page.locator('input[name="email"], input[id="login_email"], input[type="email"]').first
        pass_in = page.locator('input[name="password"], input[id="login_password"], input[type="password"]').first
        if await user_in.count() > 0 and await pass_in.count() > 0:
            await user_in.fill(booking["portal_username"])
            await pass_in.fill(booking["portal_password"])
            await pass_in.press("Enter")
            await page.wait_for_timeout(2500)

    players_btn = page.locator(f'a[data-value="{booking["party_size"]}"], button:has-text("{booking["party_size"]} Players")').first
    if await players_btn.count() > 0:
        await players_btn.click()
        await page.wait_for_timeout(1200)

    date_input = page.locator('input#date-field, input[name="date"]').first
    if await date_input.count() > 0:
        try:
            dt_obj = datetime.strptime(booking["target_date"], "%Y-%m-%d")
            formatted_date = dt_obj.strftime("%m-%d-%Y")
        except ValueError:
            formatted_date = booking["target_date"]
        await date_input.fill(formatted_date)
        await date_input.press("Enter")
        await page.wait_for_timeout(2000)

    tee_tiles = page.locator('.booking-slot, .time-tile, li.time')
    count = await tee_tiles.count()
    if count == 0:
        return {
            "status": "unavailable",
            "notes": f"No ForeUP tee times available on {booking['target_date']} for {booking['party_size']} golfers.",
        }

    slot_texts = [await tee_tiles.nth(i).inner_text() for i in range(count)]
    best_idx = _pick_closest_slot(slot_texts, booking["preferred_time"], booking["fallback_window"])
    if best_idx is None:
        return {
            "status": "unavailable",
            "notes": f"ForeUP tee times found, but none inside {booking['fallback_window']}.",
        }

    chosen_text = slot_texts[best_idx].strip().split("\n")[0]
    await tee_tiles.nth(best_idx).click()
    await page.wait_for_timeout(2000)

    book_btn = page.locator('button:has-text("Book Time"), button.book-time-button').first
    if await book_btn.count() > 0:
        await book_btn.click()
        await page.wait_for_timeout(3000)
        return {
            "status": "confirmed",
            "booked_time": chosen_text,
            "notes": f"Reserved ForeUP tee time at {chosen_text} for {booking['party_size']} golfers.",
        }

    return {
        "status": "completed_unconfirmed",
        "booked_time": chosen_text,
        "notes": f"Selected ForeUP tee time ({chosen_text}); verify golfer login or payment terms.",
    }


async def handle_generic_form(page: Page, booking: Dict[str, Any]) -> Dict[str, Any]:
    """Fallback adapter for general web booking/contact forms."""
    await page.goto(booking["target_url"], wait_until="domcontentloaded", timeout=25000)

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
        "notes": f"Loaded '{page_title}' and pre-filled guest contact fields.",
    }


async def dispatch_site_adapter(page: Page, booking: Dict[str, Any]) -> Dict[str, Any]:
    """Routes target_url to the matching site-specific Playwright adapter."""
    domain = urlparse(booking.get("target_url", "")).netloc.lower()
    if "resy.com" in domain:
        return await handle_resy(page, booking)
    if "opentable.com" in domain:
        return await handle_opentable(page, booking)
    if "exploretock.com" in domain or "tock" in domain:
        return await handle_tock(page, booking)
    if "mindbodyonline.com" in domain or "mindbody" in domain:
        return await handle_mindbody(page, booking)
    if "foreupsoftware.com" in domain or "foreup" in domain:
        return await handle_foreup(page, booking)
    return await handle_generic_form(page, booking)
