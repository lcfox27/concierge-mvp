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
<<<<<<< HEAD
        user = main.AuthenticatedUser(user_id="user-a", access_token="token")
        main.app.dependency_overrides[main.get_current_user_id] = lambda: user
=======
        main.app.dependency_overrides[main.get_current_user_id] = lambda: "user-a"
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
        profile = {
            "id": "user-a",
            "user_name": "Sam Example",
            "user_email": "sam@example.com",
            "user_phone": "+15555550123",
            "providers_using": ["resy"],
            "providers_interested": ["teladoc"],
<<<<<<< HEAD
            "profile_setup_complete": True,
=======
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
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
<<<<<<< HEAD
                "profile_setup_complete": True,
=======
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
            },
        )
        get_profile.assert_awaited_once_with("user-a")

    def test_profile_update_saves_owner_and_validated_preferences(self):
<<<<<<< HEAD
        user = main.AuthenticatedUser(user_id="user-a", access_token="token")
        main.app.dependency_overrides[main.get_current_user_id] = lambda: user
        with patch.object(main, "supabase", object()), patch(
            "main.db_upsert_profile", new=AsyncMock()
        ) as save_profile:
=======
        main.app.dependency_overrides[main.get_current_user_id] = lambda: "user-a"
        with patch("main.db_upsert_profile", new=AsyncMock()) as save_profile:
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
            response = TestClient(main.app).put(
                "/profile",
                json={
                    "user_name": " Sam Example ",
                    "user_email": " sam@example.com ",
                    "user_phone": " +15555550123 ",
<<<<<<< HEAD
                    "providers_using": ["resy", "tock", "resy"],
=======
                    "providers_using": ["resy", "resy"],
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
                    "providers_interested": ["teladoc"],
                },
            )

        self.assertEqual(response.status_code, 200)
<<<<<<< HEAD
        self.assertEqual(response.json()["providers_using"], ["resy", "tock"])
        self.assertEqual(response.json()["user_name"], "Sam Example")
        self.assertNotIn("id", response.json())
        save_profile.assert_awaited_once()
        saved = save_profile.await_args.args[0]
        self.assertEqual(saved["id"], "user-a")
        self.assertEqual(saved["user_email"], "sam@example.com")
        self.assertEqual(saved["user_phone"], "+15555550123")
        self.assertEqual(saved["providers_interested"], ["teladoc"])
        self.assertTrue(saved["profile_setup_complete"])

    def test_profile_update_rejects_unknown_provider(self):
        user = main.AuthenticatedUser(user_id="user-a", access_token="token")
        main.app.dependency_overrides[main.get_current_user_id] = lambda: user
=======
        self.assertEqual(response.json()["providers_using"], ["resy"])
        self.assertEqual(response.json()["user_name"], "Sam Example")
        saved = save_profile.await_args.args[0]
        self.assertEqual(saved["id"], "user-a")
        self.assertEqual(saved["providers_interested"], ["teladoc"])

    def test_profile_update_rejects_unknown_provider(self):
        main.app.dependency_overrides[main.get_current_user_id] = lambda: "user-a"
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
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
<<<<<<< HEAD
        save_profile.assert_not_awaited()

    def test_profile_update_rejects_overlapping_preferences(self):
        user = main.AuthenticatedUser(user_id="user-a", access_token="token")
        main.app.dependency_overrides[main.get_current_user_id] = lambda: user
        with patch("main.db_upsert_profile", new=AsyncMock()) as save_profile:
            response = TestClient(main.app).put(
                "/profile",
                json={
                    "user_name": "Sam Example",
                    "user_email": "sam@example.com",
                    "user_phone": "+15555550123",
                    "providers_using": ["resy"],
                    "providers_interested": ["resy"],
                },
            )

        self.assertEqual(response.status_code, 422)
        save_profile.assert_not_awaited()

    def test_profile_storage_unavailable_returns_service_unavailable(self):
        user = main.AuthenticatedUser(user_id="user-a", access_token="token")
        main.app.dependency_overrides[main.get_current_user_id] = lambda: user
        with patch.object(main, "supabase", None):
            client = TestClient(main.app)
            self.assertEqual(client.get("/profile").status_code, 503)
            response = client.put(
                "/profile",
                json={
                    "user_name": "Sam Example",
                    "user_email": "sam@example.com",
                    "user_phone": "+15555550123",
                },
            )
        self.assertEqual(response.status_code, 503)
=======
        save_profile.assert_not_awaited()
>>>>>>> 580a379 (mods for sign in with apple or google & new file)
