# Concierge application architecture

This diagram describes the configured TestFlight app in `backend/App.js` and
the Railway API in `backend/main.py`. The Expo Router app under `mobile/` is a
separate client project; it is not the app currently configured for TestFlight.

## Components and integrations

```mermaid
flowchart LR
    user[Customer]

    subgraph ios[TestFlight iOS app — backend/App.js]
        app[Concierge mobile UI]
        authui[Sign up / sign in]
        setup[Provider setup checklist]
        local[(AsyncStorage<br/>provider checklist flags)]
        bookingsui[Booking form and booking list]
        notifications[Push notification handler<br/>calendar invite export]
        app --> authui
        app --> setup
        setup --> local
        app --> bookingsui
        app --> notifications
    end

    subgraph backend[Railway backend — backend/main.py]
        api[FastAPI routes]
        authz[Bearer token verification<br/>Supabase Auth]
        subgate{REQUIRE_SUBSCRIPTION<br/>enabled?}
        create[Booking validation and creation]
        places[Venue enrichment]
        persist[Booking persistence]
        scheduler[APScheduler<br/>scheduled and retry jobs]
        dispatcher{Booking channel}
        voice[Voice call dispatcher]
        browser[Playwright browser worker]
        finalize[Outcome finalization<br/>status and ICS generation]
        vapihook[Vapi webhook handler]
        stripehook[Stripe webhook handler]
        stripeapi[Stripe Checkout API]
    end

    subgraph supabase[Supabase]
        supaauth[Supabase Auth]
        postgrest[PostgREST API<br/>user JWT + publishable key + RLS]
        db[(bookings and profiles tables)]
    end

    google[Google Places API]
    vapi[Vapi voice platform]
    model[OpenAI model<br/>call instructions and tool calls]
    speech[Deepgram transcription<br/>ElevenLabs voice]
    providers[Reservation / booking provider sites<br/>OpenTable, Resy, Mindbody, ForeUP, generic forms]
    stripe[Stripe subscriptions]
    expo[Expo Push API]
    device[Customer device]

    user --> app
    authui <-->|sign up, sign in, refresh session| supaauth
    app -->|HTTPS + Bearer access token| api
    api --> authz
    authz -->|validate access token| supaauth
    app -->|GET /profile, PUT /profile| api
    api -->|caller-scoped profile read / upsert| postgrest
    api --> subgate
    subgate -->|if required, read subscription status| postgrest
    subgate --> create
    create -->|optional venue search and address / phone| google
    create --> persist
    persist -->|owner-scoped insert| postgrest
    persist -->|service-side booking writes| db
    persist -->|scheduled request| scheduler
    scheduler -->|at scheduled time / retry time| dispatcher
    create -->|run now| dispatcher
    dispatcher -->|voice| voice
    dispatcher -->|web| browser
    voice -->|create outbound call| vapi
    vapi <-->|model requests and tool calls| model
    vapi <-->|speech recognition and synthesis| speech
    vapi -->|signed-secret webhook| vapihook
    browser -->|site-specific or generic automation| providers
    voice --> persist
    browser --> finalize
    vapihook --> finalize
    finalize -->|persist final status and booking details| db
    finalize -->|confirmed booking calendar file| app
    finalize -->|booking result push| expo
    expo -->|push notification| device
    device --> notifications
    api --> stripeapi
    stripeapi -->|hosted subscription checkout| stripe
    stripe -->|signed subscription events| stripehook
    stripehook -->|update customer and subscription status| db

    classDef boundary fill:#f4f7fb,stroke:#64748b,stroke-width:1px;
    class ios,backend,supabase boundary;
```

## Booking processing

```mermaid
sequenceDiagram
    actor Customer
    participant App as TestFlight app
    participant Auth as Supabase Auth
    participant API as Railway FastAPI
    participant DB as Supabase tables
    participant Queue as APScheduler
    participant Worker as Voice or browser worker
    participant Google as Google Places
    participant Provider as Vapi or reservation site
    participant Push as Expo Push

    Customer->>App: Sign in and enter booking request
    App->>Auth: Authenticate and obtain user access token
    App->>API: POST /bookings (Bearer token)
    API->>Auth: Validate token and resolve user ID
    opt REQUIRE_SUBSCRIPTION=true
        API->>DB: Read profile subscription_status
        DB-->>API: active or trialing required
    end
    API->>API: Validate, attach owner, encrypt supplied portal password
    opt Missing venue address or maps URL
        API->>Google: Search venue
        Google-->>API: Venue details
    end
    API->>DB: Insert booking using user's JWT and RLS
    alt Scheduled for later
        API->>Queue: Schedule booking ID
        Queue->>DB: Load due booking
    else Run now
        API->>DB: Load booking for dispatcher
    end
    API->>Worker: Dispatch by voice/web channel
    Worker->>Provider: Place call or automate supported booking page
    Provider-->>API: Vapi webhook or browser outcome
    API->>DB: Persist status, notes, confirmation and transcript
    opt Confirmed
        API->>API: Generate ICS calendar data
    end
    API->>Push: Send booking status notification
    Push-->>App: Notify user
    App->>API: GET /bookings to refresh list
    API->>DB: Read only bookings owned by authenticated user
    DB-->>API: Owner-scoped booking rows
    API-->>App: Booking status and details
```

## Important processing and integration boundaries

- **Authentication and ownership:** Supabase Auth issues the user token. The API
  validates it; user-facing profile and booking requests use the caller's JWT
  and Supabase RLS. Background processing and verified webhooks use the
  server-side Supabase service client.
- **Subscription gate:** Booking creation and retry require `active` or
  `trialing` status only when `REQUIRE_SUBSCRIPTION=true`. The backend defaults
  this setting to `false`.
- **Voice path:** The backend creates an outbound Vapi call. Vapi uses the
  configured model, transcription, and voice services; tool-call and end-of-call
  webhooks write the result back to the booking.
- **Web path:** Playwright dispatches to site-specific adapters for Resy,
  OpenTable, Tock, Mindbody, or ForeUP, with a generic form adapter as fallback.
  Scheduled jobs are held in process memory and reconstructed from scheduled
  database rows when the backend starts.
- **Payments:** Stripe is used for Concierge subscription Checkout and status
  webhooks. It is not a vault for venue card-on-file requirements; payment
  details must be entered directly with the provider. The setup checklist in
  the app stores only local readiness flags and does not connect to providers.
- **Billing endpoint to reconcile:** `backend/App.js` currently requests
  `/billing/founding-checkout`, while `backend/main.py` exposes
  `/billing/create-checkout-session`. The app's subscription checkout button
  will need the client and API route aligned before that path is considered
  functional.
- **Separate client:** `mobile/` is a second Expo app with a different UI and
  configuration. This diagram focuses on the `backend/` Expo project currently
  configured for TestFlight.
