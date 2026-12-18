# concierge-mvp

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the application component,
integration, and booking-processing diagrams.

## Authenticated API

The mobile app signs users in with Supabase Auth and sends the user's access
token as `Authorization: Bearer ...`. The backend rejects requests that do not
have a valid user token; it no longer accepts `APP_API_KEY` or `X-API-Key`.

Configure `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, and
`SUPABASE_PUBLISHABLE_KEY` in the backend environment. Keep the service key
server-side only. The publishable key is intended for client use and is used
with the caller's access token for RLS-scoped database requests.

## Rollout

1. Set `SUPABASE_PUBLISHABLE_KEY` on the backend and run `supabase/schema.sql`
   in the Supabase SQL Editor so the ownership policies are installed.
2. Build and release the updated mobile app. The current backend already accepts
   Supabase Bearer tokens, so the new client can be released before the backend
   change.
3. Deploy the backend change. It stops accepting the shared API key, so older
   mobile builds must be updated before this step.
4. Remove `APP_API_KEY` from the backend environment and
   `EXPO_PUBLIC_APP_API_KEY` from local/EAS environments, then rotate the old
   value because previous mobile builds may have exposed it.

Existing bookings with `user_id = 'admin'` or no owner are intentionally not
visible to signed-in users; reassign them only after verifying their owner.

## iOS TestFlight builds

The Expo app built for TestFlight is in this directory (`App.js`). Its EAS
project ID and iOS bundle identifier are already configured in `app.json`, and
the production profile in `eas.json` uses remote versioning with automatic
build-number increments.

Run these commands from `backend/`:

```sh
npx eas-cli@latest build --platform ios --profile production
npx eas-cli@latest submit --platform ios --profile production
```

The first submission may prompt for Apple Developer/App Store Connect setup.
The separate Expo app in `mobile/` is not the TestFlight project configured
here.

## Stripe subscription enforcement

The backend defaults `REQUIRE_SUBSCRIPTION` to `false` so subscriptions can be
tested before access is restricted. Configure Stripe Checkout and the
`/webhooks/stripe` endpoint first. Subscribe the endpoint to
`checkout.session.completed`, `customer.subscription.updated`, and
`customer.subscription.deleted`.

In Stripe test mode, complete a checkout and verify `/billing/status` reports
`active`; then cancel the test subscription and verify the status is no longer
active. Booking dispatch accepts `active` and `trialing` profiles and rejects
other statuses when enforcement is enabled. Once webhook updates and the
booking gate have been verified, set `REQUIRE_SUBSCRIPTION=true` in the
production backend environment and redeploy. Keep it `false` in environments
where bookings should not require a paid subscription.

## Reservation payment cards

The current Stripe Checkout integration is for Concierge subscriptions. It
does not save a card with a restaurant or reservation provider. A payment method
saved to Concierge's Stripe account cannot be transferred to OpenTable, Resy, or
a venue's payment processor. Do not collect card numbers or CVCs in the app,
backend, AI prompts, or booking logs.

To satisfy a provider's card-on-file requirement, use that provider's
authorized integration or its own supported secure card-entry flow, and
complete card setup before the reservation window. A separate Stripe setup
flow could save a card only for fees charged by Concierge; it would need clear
customer consent and an explicit charge-confirmation process. That separate
flow is not currently implemented.

The TestFlight app shows a per-category provider setup checklist at the first
signed-in session and reminds users before their first booking in a category
if setup was skipped. It stores only local completion flags; users enter login
and payment details directly with providers.

## Mobile configuration

The Expo app uses the current Supabase project by default. To target a different
project, configure `EXPO_PUBLIC_SUPABASE_URL` and
`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` at build time. Do not configure or ship
an API admin key in the mobile app.