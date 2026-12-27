# Krikbuzz Live

A real-time, mobile-first cricket match centre with AI commentary, over-by-over predictions, moderated fan chat, grounded match Q&A, offline PWA scorecard, voice Q&A, and wicket notifications.

---

## Setup

### Prerequisites
- Node.js 20+ (tested on Node v22.14.0)
- npm 10+

### 1. Environment Configuration
Copy `.env.example` to `server/.env` (or `.env` in root) and set values as needed:

```bash
cp .env.example server/.env
```

Variables in [`.env.example`](.env.example):
- `PORT` — HTTP & WebSocket port (default `3001`)
- `JWT_SECRET` — Secret used to sign Bearer JWT tokens (change in production)
- `GEMINI_API_KEY` — Optional Google Gemini API key. If omitted, deterministic grounded fallbacks are used for commentary, moderation, Q&A, and innings summaries.
- `DB_PATH` — SQLite database path (default `./data/krikbuzz.db`)
- `SIMULATOR_INTERVAL_MS` — Demo match ball interval in ms (default `2500`, must be `<= 3000`)

### 2. Install, Build & Run

```bash
# Install dependencies
npm --prefix server install
npm --prefix client install

# Build the React PWA frontend
npm run build

# Start the server (serves API + WebSocket + built client + always-live demo match)
npm start
```

Open `http://localhost:3001` (works in an incognito window with no prior state).

### Split Deployment (Backend on Render + Frontend on Vercel)
- **Backend (Render Web Service):**
  - Root Directory: `server`
  - Build Command: `npm install`
  - Start Command: `npm start`
  - Env Vars: `JWT_SECRET=<random-secret>`, optional `GEMINI_API_KEY`
- **Frontend (Vercel):**
  - Root Directory: `client`
  - Build Command: `npm run build`
  - Output Directory: `dist`
  - Env Vars: `VITE_API_URL=https://<your-render-service>.onrender.com`

### 3. Run Tests

```bash
npm test
```

Runs unit tests (`server/tests/unit.test.js`) and full API/WebSocket contract tests (`server/tests/contract.test.js`), including a **50-client concurrent WebSocket fan-out (< 1s)** and **reconnect replay** test.

---

## Test Logins

| Role | Email | Password | Capabilities |
| :--- | :--- | :--- | :--- |
| **Fan** | `fan@krikbuzz.live` | `fan123` | Predict overs, post in fan chat, view leaderboard |
| **Admin** | `admin@krikbuzz.live` | `admin123` | All fan actions + `POST /api/matches/:id/simulate` (`+ Ball` button) |

You can also create new `fan` accounts via the UI (**Sign In -> Sign Up**) or `POST /api/auth/signup`.

---

## Feature Status

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| **M1** | Auth & Roles (`fan`, `admin`) | Implemented | JWT Bearer auth, server-side role checks |
| **M2** | Live Feed & Cricket Scorecard | Implemented | Sequenced balls, legal-ball overs, run rate, batting/bowling stats |
| **M3** | Realtime WS Fan-out & Reconnect Replay | Implemented | `/ws?matchId=<id>&since=<seq>`, < 1s fan-out, ordered replay before live |
| **M4** | Predictions & Leaderboard | Implemented | `0-5`, `6-10`, `11+` buckets; locked on over start; 1/fan/over; `10`/`3`/`0` scoring |
| **M5** | Fan Chat & Moderation | Implemented | Realtime broadcast, 5 msgs / 10s rate limit (`429`), abuse block (`422`) |
| **M6** | AI Commentary & Grounded "Ask the Match" | Implemented | Non-blocking ball commentary; DB-grounded Q&A with refusal guardrails |
| **M7** | Product Quality & Engineering | Implemented | Mobile-first responsive UI, loading/empty/error states, a11y, tests, docs |
| **G1** | Multi-instance WS scaling (Redis pub/sub) | Not implemented | Single-node WS hub; Redis pub/sub design documented in `ARCHITECTURE.md` |
| **G2** | AI Innings Summary (3 highlights) | Implemented | Async summary & 3 highlights generated on innings completion |
| **Bonus** | PWA Offline Scorecard, Voice Ask, Wicket Alerts | Implemented | Service Worker cache, Web Speech API mic, Notification API alerts |

---

## Required Endpoints

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` → `{ "token", "user" }`
- `POST /api/auth/login` `{ email, password }` → `{ "token", "user" }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{ "balls": [...] }`
- `WS /ws?matchId=<id>&since=<seq>` → `{ "type": "ball", "seq": <int>, ... }`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`"0-5"`, `"6-10"`, `"11+"`)
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{ text }`
- `POST /api/matches/:id/ask` `{ question }` → `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` (Admin only)

---

## AI Usage Log

### Runtime AI Features (Inside the App)
- **Ball-by-ball commentary** (`server/src/ai.js` → `generateBallCommentary`): Triggered asynchronously after each ball is persisted and broadcast. Receives only the structured fields of that single delivery.
- **Chat moderation** (`server/src/ai.js` → `moderateChatMessage`): Fast local regex filter followed by Gemini classification (`ALLOW`/`BLOCK`) when `GEMINI_API_KEY` is configured. Returns HTTP `422` on abuse.
- **Ask the match** (`server/src/ai.js` → `answerMatchQuestion`): Queries SQLite for the live scorecard, batters, bowlers, and recent balls, passes that `MATCH_DATA` JSON to Gemini with strict grounding & refusal instructions, and falls back to deterministic SQLite-computed answers when offline/unkeyed.
- **Innings summary** (`server/src/ai.js` → `generateInningsSummary`): Generates 1 summary sentence + 3 highlights from the completed innings' scorecard.

### Development AI Assistance
- Used an AI coding assistant to scaffold the Node/Express/WebSocket backend, React Vite PWA client, unit/contract test suite (including 50-client WS fan-out verification), and architecture documentation, with all code verified via `npm test` and `npm run build`.
