import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

import main


class ProfileApiTests(unittest.TestCase):
    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_profile_requires_authentication(self):
        response = TestClient(main.app).get("/profile")

        self.assertEqual(response.status_code, 401)

    def test_profile_returns_only_the_authenticated_users_preferences(self):
        main.app.dependency_overrides[main.get_current_user_id] = lambda: "user-a"
        profile = {
            "id": "user-a",
            "user_name": "Sam Example",
            "user_email": "sam@example.com",
            "user_phone": "+15555550123",
            "providers_using": ["resy"],
            "providers_interested": ["teladoc"],
            "profile_setup_complete": True,
            "stripe_customer_id": "must-not-leak",
        }
        with patch("main.db_get_profile", new=AsyncMock(return_value=profile)) as get_profile:
            response = TestClient(main.app).get("/profile")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "user_name": "Sam Example",
                "user_email": "sam@example.com",
                "user_phone": "+15555550123",
                "providers_using": ["resy"],
                "providers_interested": ["teladoc"],
                "profile_setup_complete": True,
            },
        )
        get_profile.assert_awaited_once_with("user-a")

    def test_profile_update_saves_owner_and_validated_preferences(self):
        main.app.dependency_overrides[main.get_current_user_id] = lambda: "user-a"
        with patch("main.db_upsert_profile", new=AsyncMock()) as save_profile:
            response = TestClient(main.app).put(
                "/profile",
                json={
                    "user_name": " Sam Example ",
                    "user_email": " sam@example.com ",
                    "user_phone": " +15555550123 ",
                    "providers_using": ["resy", "resy"],
                    "providers_interested": ["teladoc"],
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["providers_using"], ["resy"])
        self.assertEqual(response.json()["user_name"], "Sam Example")
        saved = save_profile.await_args.args[0]
        self.assertEqual(saved["id"], "user-a")
        self.assertEqual(saved["providers_interested"], ["teladoc"])

    def test_profile_update_rejects_unknown_provider(self):
        main.app.dependency_overrides[main.get_current_user_id] = lambda: "user-a"
        with patch("main.db_upsert_profile", new=AsyncMock()) as save_profile:
            response = TestClient(main.app).put(
                "/profile",
                json={
                    "user_name": "Sam Example",
                    "user_email": "sam@example.com",
                    "user_phone": "+15555550123",
                    "providers_using": ["unknown-service"],
                },
            )

        self.assertEqual(response.status_code, 422)
        save_profile.assert_not_awaited()

    def test_venue_lookup_returns_official_website(self):
        main.app.dependency_overrides[main.get_current_user_id] = lambda: "user-a"
        place = {
            "displayName": {"text": "Example Venue"},
            "internationalPhoneNumber": "+15555550123",
            "formattedAddress": "123 Main St",
            "googleMapsUri": "https://maps.example/venue",
            "websiteUri": "https://venue.example",
        }
        with (
            patch("main.GOOGLE_PLACES_API_KEY", "test-key"),
            patch("main.search_google_places", new=AsyncMock(return_value=[place])),
        ):
            response = TestClient(main.app).post(
                "/lookup-venue",
                json={"query": "Example Venue", "regionCode": "US"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["results"][0]["websiteUri"], "https://venue.example")