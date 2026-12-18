import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

import main
from main import AuthenticatedUser, app, get_current_user_id


class ApiSecurityTests(unittest.TestCase):
    def tearDown(self):
        app.dependency_overrides.clear()

    def test_shared_api_key_does_not_authenticate(self):
        response = TestClient(app).get(
            "/bookings",
            headers={"X-API-Key": "retired-shared-key"},
        )

        self.assertEqual(response.status_code, 401)

    def test_booking_with_no_owner_is_not_visible(self):
        app.dependency_overrides[get_current_user_id] = lambda: AuthenticatedUser(
            user_id="user-a",
            access_token="user-token",
        )
        with patch(
            "main.user_db_get_booking",
            new=AsyncMock(return_value={"id": "booking-1", "user_id": None}),
        ):
            response = TestClient(app).get("/bookings/booking-1")

        self.assertEqual(response.status_code, 404)

    def test_booking_owned_by_another_identity_is_not_visible(self):
        app.dependency_overrides[get_current_user_id] = lambda: AuthenticatedUser(
            user_id="user-a",
            access_token="user-token",
        )
        with patch(
            "main.user_db_get_booking",
            new=AsyncMock(return_value={"id": "booking-1", "user_id": "user-b"}),
        ):
            response = TestClient(app).get("/bookings/booking-1")

        self.assertEqual(response.status_code, 404)

    def test_user_database_request_uses_the_users_token(self):
        captured = {}

        class FakeResponse:
            is_error = False
            content = b"[]"
            status_code = 200

            def json(self):
                return []

        class FakeAsyncClient:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return None

            async def request(self, method, url, **kwargs):
                captured.update(method=method, url=url, **kwargs)
                return FakeResponse()

        user = AuthenticatedUser(user_id="user-a", access_token="signed-user-token")
        with (
            patch.object(main, "SUPABASE_URL", "https://project.supabase.co"),
            patch.object(main, "SUPABASE_PUBLISHABLE_KEY", "publishable-key"),
            patch("main.httpx.AsyncClient", return_value=FakeAsyncClient()),
        ):
            result = asyncio.run(main.user_db_request(user, "GET", "bookings"))

        self.assertEqual(result, [])
        self.assertEqual(captured["headers"]["Authorization"], "Bearer signed-user-token")
        self.assertEqual(captured["headers"]["apikey"], "publishable-key")


class ProfileApiTests(unittest.TestCase):
    def tearDown(self):
        app.dependency_overrides.clear()

    def setUp(self):
        self.user = AuthenticatedUser(user_id="user-a", access_token="user-token")
        app.dependency_overrides[get_current_user_id] = lambda: self.user

    def test_profile_response_contains_only_contact_fields(self):
        profile = {
            "id": "user-a",
            "user_name": "Sam Example",
            "user_phone": "+15555550123",
            "stripe_customer_id": "cus-private",
            "subscription_status": "active",
        }
        with patch("main.user_db_get_profile", new=AsyncMock(return_value=profile)):
            response = TestClient(app).get("/profile")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {"user_name": "Sam Example", "user_phone": "+15555550123"},
        )

    def test_profile_update_trims_values_and_returns_only_contact_fields(self):
        profile = {
            "user_name": "Sam Example",
            "user_phone": "+15555550123",
            "stripe_customer_id": "cus-private",
        }
        with patch(
            "main.user_db_upsert_profile",
            new=AsyncMock(return_value=profile),
        ) as save_profile:
            response = TestClient(app).put(
                "/profile",
                json={"user_name": " Sam Example ", "user_phone": " +15555550123 "},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {"user_name": "Sam Example", "user_phone": "+15555550123"},
        )
        save_profile.assert_awaited_once_with(self.user, "Sam Example", "+15555550123")


class StripeSubscriptionWebhookTests(unittest.TestCase):
    def tearDown(self):
        app.dependency_overrides.clear()

    def post_webhook(self, event):
        with (
            patch.object(main, "STRIPE_WEBHOOK_SECRET", "test-webhook-secret"),
            patch(
                "main.stripe.Webhook.construct_event",
                return_value=event,
            ),
        ):
            return TestClient(app).post(
                "/webhooks/stripe",
                content=b"{}",
                headers={"Stripe-Signature": "test-signature"},
            )

    def test_completed_checkout_activates_subscription(self):
        event = {
            "type": "checkout.session.completed",
            "data": {
                "object": {
                    "client_reference_id": "user-a",
                    "customer": "cus-a",
                    "customer_email": "user@example.com",
                }
            },
        }
        with patch("main.db_upsert_profile", new=AsyncMock()) as upsert:
            response = self.post_webhook(event)

        self.assertEqual(response.status_code, 200)
        upsert.assert_awaited_once_with(
            {
                "id": "user-a",
                "email": "user@example.com",
                "stripe_customer_id": "cus-a",
                "subscription_status": "active",
            }
        )

    def test_subscription_update_persists_current_status(self):
        profile = {"id": "user-a", "stripe_customer_id": "cus-a"}

        class FakeQuery:
            def select(self, *_args):
                return self

            def eq(self, *_args):
                return self

            def execute(self):
                return type("Response", (), {"data": [profile]})()

        class FakeSupabase:
            def table(self, *_args):
                return FakeQuery()

        event = {
            "type": "customer.subscription.updated",
            "data": {"object": {"customer": "cus-a", "status": "trialing"}},
        }
        with (
            patch.object(main, "supabase", FakeSupabase()),
            patch("main.db_upsert_profile", new=AsyncMock()) as upsert,
        ):
            response = self.post_webhook(event)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(profile["subscription_status"], "trialing")
        upsert.assert_awaited_once_with(profile)

    def test_subscription_deletion_persists_canceled_status(self):
        profile = {"id": "user-a", "stripe_customer_id": "cus-a"}

        class FakeQuery:
            def select(self, *_args):
                return self

            def eq(self, *_args):
                return self

            def execute(self):
                return type("Response", (), {"data": [profile]})()

        class FakeSupabase:
            def table(self, *_args):
                return FakeQuery()

        event = {
            "type": "customer.subscription.deleted",
            "data": {"object": {"customer": "cus-a", "status": "canceled"}},
        }
        with (
            patch.object(main, "supabase", FakeSupabase()),
            patch("main.db_upsert_profile", new=AsyncMock()) as upsert,
        ):
            response = self.post_webhook(event)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(profile["subscription_status"], "canceled")
        upsert.assert_awaited_once_with(profile)
