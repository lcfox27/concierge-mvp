# Concierge MVP — Project Handoff

Snapshot: 2026-12-22

This guide summarizes the repository layout, app/server flows, branches, deployment state, and practical next steps. It intentionally contains no environment values or credentials.

## At a glance

- The repository currently contains **two Expo apps**. They have different bundle IDs and EAS project IDs; they are not interchangeable.
- The existing TestFlight app is the Expo project in `backend/`, bundle ID `com.lcfox27.conciergemvp`. Build it from that directory to update the existing App Store Connect app.
- `mobile/` is a newer, separate Expo Router app with bundle ID `com.lcfox27.mobile`.
- The Python API is also in `backend/`. The root `main.py` is a legacy duplicate and should not be mistaken for the current Railway service.
- Railway health was checked on 2026-12-22 after the Supabase publishable key was added. It reported the database and encryption enabled and `user_scoped_database: true`.
- The authenticated `/profile` HTTP 500 has not yet been confirmed fixed in the app after that redeploy.
- The checked-out branch is `feat/onboarding-social-auth`. It is not merged into `origin/main`. The checked-out `backend/main.py` is behind the user-scoped version on `origin/main`; verify the Railway deploy commit and reconcile this before deploying backend code from this branch.

## Repository map

| Path | Responsibility |
| --- | --- |
| `backend/App.js` | Existing React Native app used by the original TestFlight bundle. Contains sign-in, profile/onboarding, voice and web booking forms, bookings list, and notifications. |
| `backend/app.json`, `backend/eas.json` | Native app identity and EAS build/submit profiles for the existing app. |
| `backend/main.py` | FastAPI service source in the backend project. The current feature checkout and `origin/main` differ here; see “Deployment and branch cautions.” |
| `backend/web_adapters.py` | Playwright site adapters. Routes Resy, OpenTable, Tock, Mindbody, and ForeUP domains to specialized flows, with a generic-form fallback. |
| `backend/Dockerfile`, `backend/requirements.txt` | Railway/container setup, Python dependencies, and Playwright Chromium installation. |
| `backend/test_profile_api.py`, `backend/test_api_security.py` | Backend API/profile/security tests (which test files exist depends on branch). |
| `backend/assets/` | Icons and app artwork for the existing Expo app. |
| `mobile/src/app/` | Expo Router entry points and route layout for the newer app. |
| `mobile/src/screens/ConciergeAppScreen.tsx` | Newer app booking form, session handling, venue lookup, API requests, and booking dashboard. |
| `mobile/src/components/AuthScreen.tsx`, `mobile/src/lib/supabase.ts` | Newer app's email/password UI and Supabase client/session persistence. |
| `mobile/app.json`, `mobile/eas.json` | Separate native identity and EAS project for `com.lcfox27.mobile`. |
| `mobile/assets/` | Newer app's images, icons, and tab artwork. |
| `supabase/schema.sql` | Checked-in database setup script. The currently applied SQL in Supabase has additional user-scoped RLS policies; keep the checked-in script synchronized with the database. |
| `docs/` | Architecture and provider/authentication notes. |
| `scripts/` | Manual test/support scripts, including booking-flow testing. |
| `main.py`, `App.backup.js` | Older root-level snapshots; treat as historical unless intentionally restoring that version. |

`backend/` is a slightly confusing name: it contains both the existing Expo client (`App.js`) and the Python API (`main.py`).

## How a booking moves through the system

```text
Expo app signs in with Supabase Auth
        │
        ├─ sends Authorization: Bearer <user session token>
        ▼
Railway FastAPI validates the session
        │
        ├─ user-scoped Supabase REST calls use the publishable key + user's JWT
        │  and rely on Supabase RLS for row ownership
        ▼
POST /bookings stores the request and dispatches by channel
        │
        ├─ voice ──> Vapi outbound call ──> webhook updates booking status
        │
        └─ web ────> Playwright Chromium ──> web_adapters.py site adapter
        ▼
Supabase booking/profile data ──> app booking list, notifications, calendar export
```

### Main API responsibilities

- `GET/PUT /profile`: load and save a user's contact/profile fields.
- `POST /lookup-venue`: Google Places lookup used to suggest venue details. The feature branch additionally returns the official website as an editable suggestion; that is **not** proof of which reservation/ticket portal the venue accepts.
- `POST /bookings`: saves a booking, then dispatches voice or web execution.
- `GET /bookings` and booking-specific cancel/retry/calendar routes: retrieve and manage the user's bookings.
- `/billing/*`, `/webhooks/stripe`, and `/webhooks/vapi`: optional subscription and provider webhook flows.
- `/health`: reports backend configuration flags. After the Railway setting change, the observed `user_scoped_database` flag was `true`.

Voice and web bookings share the authenticated booking API and storage path. The backend chooses the worker based on `channel`; web automation is best-effort and may return an unconfirmed/manual-follow-up status. Portal credentials are optional per booking, encrypted by the backend when Fernet is configured, and are not intended as a saved account-wide portal login.

## The two Expo apps — choose the right one

| App | Source directory | iOS bundle ID | EAS project | Intended use |
| --- | --- | --- | --- | --- |
| Existing TestFlight app | `backend/` | `com.lcfox27.conciergemvp` | `9ed7c47b-fb86-4819-9434-309406d6b432` | Continue updating the existing TestFlight listing. |
| Newer app | `mobile/` | `com.lcfox27.mobile` | `d56cbebc-4124-4f73-8b8b-d638ab5e7f7e` | Separate/new app listing; do not use it for an update to the existing bundle ID. |

For the existing TestFlight app:

```bash
cd backend
npx eas-cli build --platform ios --profile production
npx eas-cli submit --platform ios --latest
```

The backend app currently has public Supabase configuration in its app source. The newer `mobile/` app reads `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_SUPABASE_URL`, and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from its build environment. Never put `SUPABASE_SERVICE_KEY` or other server secrets in an Expo client or EAS public variables.

## Git branches and their roles

Branch status below reflects the local refs inspected on 2026-12-22. Check GitHub before assuming an unmerged branch is still active or should be merged.

| Branch | Current tip / role | Relationship to `origin/main` |
| --- | --- | --- |
| `main` | Local stable branch at `a7b8cd8`, technical architecture documentation. | Local `main` is two commits behind `origin/main` (`c56db04`). Sync it before using it as a release base. |
| `feat/onboarding-social-auth` | Current branch (`c061071`). Adds the separate newer `mobile/` app/auth work, profile loading/saving, and venue website suggestion changes. | Not merged into `origin/main`; the current checkout is on this branch. |
| `feat/profile-autofill` | Provider setup/profile onboarding changes, mostly in the existing app source, plus package/lint changes. | Not merged at its current tip. |
| `fix/app-lint-baseline` | Branch tip changes the Supabase SQL file despite the branch name. Review its exact diff before using. | Not merged at its current tip. |
| `fix/per-user-api-auth` | Core per-user JWT/RLS security work was merged through PR #12; the branch tip also has later architecture/README commits. | The security implementation is in `origin/main`; the branch tip is not identical to main. |
| `fix/profile-api-production-route` | Adds/repairs profile API routes and tests. | Merged through PR #15. |
| `ui-1-simpler-form` | Simplifies the booking form and adds mobile lint setup. | Merged into main. |
| `app-name` | App display-name metadata change. | Merged into main. |

### Deployment caution: local backend code differs from production branch

The checked-out `feat/onboarding-social-auth` version of `backend/main.py` uses a service-client auth flow and contains an `APP_API_KEY` fallback. `origin/main:backend/main.py` instead defines `AuthenticatedUser`, validates the bearer session, and uses `user_db_request` with `SUPABASE_PUBLISHABLE_KEY` for user-scoped REST operations. This matches the Railway health field that was checked after the key was added.

Before deploying backend code from the feature branch, merge/rebase the intended mainline changes and inspect the resulting `backend/main.py`. Otherwise a deploy could replace the secured user-scoped implementation with the older checkout version. Also avoid deploying the root-level `main.py` by mistake.

## Supabase and configuration

- Railway backend uses `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, and `SUPABASE_PUBLISHABLE_KEY` (with `SUPABASE_ANON_KEY` as a code fallback on the user-scoped mainline).
- Other backend integrations read Vapi, Google Places, lookup-proxy, Stripe, and Fernet configuration. `PUBLIC_BASE_URL` can fall back to Railway's public domain; `REQUIRE_SUBSCRIPTION` and `CATCHUP_GRACE_SECONDS` have defaults.
- The user confirmed the Supabase SQL already applied includes booking/profile tables, user ownership RLS policies, and profile fields. The checked-in `supabase/schema.sql` currently does not fully mirror those manually applied policies; synchronize it before provisioning another environment.
- `backend/.env` and `mobile/.env` are local/ignored configuration files. Do not include them in archives, tickets, screenshots, or handoff messages. Share variable **names** and set secret values through Railway/Supabase/EAS secret stores.

## Progress, validation, and open items

### Completed / verified

- Railway `/health` was checked after redeployment and reported `database: supabase`, `user_scoped_database: true`, and `encryption: true`.
- Mobile lint and TypeScript checks passed for the feature changes.
- The focused backend unittest run passed five profile/venue tests.
- A voice booking for a golf tee time at Diversey Driving Range was reported as a successful manual test by the project owner.

### Still to verify

1. Sign in to the existing app and retest `GET /profile`; the reported authenticated HTTP 500 was not verified after the Railway redeploy. If it persists, inspect the Railway runtime exception for that request.
2. Run an authenticated voice booking and web booking against the current deployed API to confirm both use the same user-scoped insert path.
3. Confirm the EAS build is created from `backend/` and has bundle ID `com.lcfox27.conciergemvp`.
4. Update the checked-in `supabase/schema.sql` to match the RLS policies and grants actually applied in Supabase.
5. Reconcile `feat/onboarding-social-auth` with current `origin/main` before merging or deploying backend changes.
6. Treat venue URL suggestion as an official-website hint only. Provider-specific reservation/ticket discovery needs an authoritative venue/provider data source and separate validation.

## Suggested working order for the next contributor

1. Confirm the intended release target is the existing `backend/` Expo app.
2. Sync `main` with `origin/main`, then inspect the current branch diff and preserve the per-user API implementation.
3. Reproduce the authenticated profile request and inspect Railway logs if it still fails.
4. Align the checked-in SQL with the currently applied RLS schema.
5. Validate a voice and web booking end-to-end, including persisted status and user ownership.
6. Build and submit the existing app from `backend/`; test on TestFlight after processing.
