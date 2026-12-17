# concierge-mvp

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

## Mobile configuration

The Expo app uses the current Supabase project by default. To target a different
project, configure `EXPO_PUBLIC_SUPABASE_URL` and
`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` at build time. Do not configure or ship
an API admin key in the mobile app.