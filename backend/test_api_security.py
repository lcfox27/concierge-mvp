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
