# Authentication and Provider Integration Plan

## Current implementation

- Supabase email/password sign-in remains available.
- Apple and Google buttons use Supabase OAuth through Expo WebBrowser and the app callback `conciergemvp://auth/callback`.
- The signed-in profile stores name, contact email, phone, and provider selections (`using` or `interested`).
- The mobile booking form loads and updates contact details from the signed-in profile, with a per-user device cache as a fallback.
- Web bookings can suggest the venue's official website as an editable starting URL; this does not establish which reservation or ticket provider the venue accepts.
- Portal credentials are optional per booking and are not saved to the account profile.
- Provider selections are preferences only. They do not connect accounts or send user data to those providers.
- Concierge does not collect provider passwords or payment-card numbers in this onboarding flow.

## Apple and Google setup

Configure these values outside source control:

1. In Supabase Authentication, enable Apple and Google providers.
2. Use the Supabase project's OAuth callback URL in the provider consoles: `https://dlzazepetcujlejyallw.supabase.co/auth/v1/callback`.
3. For Apple, configure Sign in with Apple for the app's bundle ID `com.lcfox27.conciergemvp` and the required Services ID, Team ID, Key ID, and signing key in Supabase. Follow Supabase's current Apple provider instructions for the exact Apple portal fields.
4. For Google, create OAuth credentials for the app and add the Supabase callback URL as an authorized redirect URI. Store the client ID and secret in Supabase, not in the app.
5. In Supabase Authentication URL Configuration, allow `conciergemvp://auth/callback` as a redirect URL.
6. Test sign-in on an EAS development build and TestFlight. The app already declares the `conciergemvp` scheme; a new native build is required to exercise the OAuth return path.

Never commit Apple private keys, Google client secrets, Supabase service keys, or OAuth access/refresh tokens. Apple Hide My Email may return a relay address; let the customer confirm the contact email used for bookings. Decide how to link an existing email/password account to an OAuth identity before encouraging users to switch methods, to avoid duplicate accounts.

## Face ID

Face ID is a local app-unlock or sensitive-action confirmation step, not an identity provider. Add it only after OAuth is configured:

- Use an Expo-supported local-authentication API to ask for a biometric check.
- Keep Supabase as the authority for account identity and authorization; a biometric success must not mint or extend a server session.
- Protect any locally retained session material with platform secure storage and provide a password/provider fallback.
- Do not require biometrics for every booking by default; make the lock an opt-in privacy control.

## Provider-scoped integration plan

Treat each service as an independent integration (`resy`, `teladoc`, `foreup`, `mindbody`, and others), not as one shared provider login. For each one:

1. Verify the vendor's official API, OAuth/partner program, supported scopes, terms, and permitted automation. Do not assume a public API or OAuth flow exists.
2. Show the customer the exact data and action requested, the provider name, and a clear Connect/Cancel choice. Save consent time, provider, requested scopes, and connection status. Allow disconnect and data deletion.
3. Request only the minimum permissions required for the selected booking. Keep tokens separated by user and provider; encrypt server-side tokens, restrict worker access to the matching booking, and never place credentials in prompts, transcripts, logs, analytics, or booking results.
4. Build and verify one provider adapter at a time, beginning with a low-sensitivity dining flow such as Resy. Test success, unavailable slot, sign-in-required, cancellation, retry, and token revocation before adding another provider.
5. For providers without an authorized API, prefer a user-supervised handoff to the provider's app or hosted site. Do not automate credential entry where vendor terms do not allow it.

Teladoc involves health information. Before any integration, complete privacy, security, and legal review; minimize data collection and do not send health details to voice/model vendors unless the required agreements and safeguards are in place.

## Payment data

Do not create a Concierge card vault or pass card numbers/CVV through the app, backend, AI, or browser automation. Customers should add payment methods directly with the provider, or complete the provider's own hosted checkout or wallet flow when supported. Concierge Stripe remains for Concierge subscription charges only.
