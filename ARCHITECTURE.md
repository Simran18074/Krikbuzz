# Krikbuzz Live — Architecture

## 1. System Diagram

```mermaid
flowchart LR
  Client["Mobile-First React PWA\n(Scoreboard, Feed, Predict, Chat, Ask, SW Cache)"]
  Express["Express REST API\n(/api/auth, /matches, /predictions, /chat, /ask, /simulate)"]
  WSHub["WebSocket Hub\n(/ws?matchId=...&since=...)"]
  Sim["Demo Ball Simulator\n(Every 2.5s, loops forever)"]
  DB[("SQLite (WAL Mode)\nusers, matches, balls,\npredictions, chat, summaries")]
  AI["AI Module (ai.js)\nGemini 2.0 Flash + Grounded Fallback"]

  Client -- "HTTPS / REST" --> Express
  Client <-- "WebSocket (seq replay + live)" --> WSHub
  Express --> DB
  Express --> AI
  Sim -- "recordBall()" --> DB
  Sim -- "Immediate (<50ms) broadcast" --> WSHub
  Sim -. "Async non-blocking commentary & summary" .-> AI
  AI -. "Update commentary + broadcast" .-> WSHub
  WSHub -- "Query missed balls (seq > since)" --> DB
```

---

## 2. Data Model (SQLite)

- **`users`**: `id` (PK), `email` (UNIQUE), `password_hash`, `name`, `role` (`'fan' | 'admin'`), `created_at`
- **`matches`**: `id` (PK, e.g. `'demo'`), `title`, `team_a`, `team_b`, `status` (`'live' | 'completed'`), `current_innings`, `overs_limit`, `created_at`
- **`balls`**: `id` (PK), `match_id` (FK), `seq` (INT), `innings`, `over_num`, `ball_in_over`, `legal_ball` (0/1), `batsman`, `bowler`, `runs_batter`, `runs_extras`, `extra_type`, `is_wicket`, `wicket_type`, `dismissed_player`, `commentary`, `created_at`
  - **Constraints & Indexes**: `UNIQUE(match_id, seq)`, `INDEX idx_balls_match_seq ON balls(match_id, seq)`
- **`predictions`**: `id` (PK), `match_id` (FK), `user_id` (FK), `innings`, `over_num`, `bucket` (`'0-5' | '6-10' | '11+'`), `points_awarded`, `scored`, `created_at`
  - **Constraints**: `UNIQUE(match_id, user_id, innings, over_num)` (prevents double predictions per over)
- **`chat_messages`**: `id` (PK), `match_id` (FK), `user_id` (FK), `user_name`, `text`, `created_at`
- **`innings_summaries`**: `id` (PK), `match_id` (FK), `innings`, `summary`, `highlights_json`, `created_at`
  - **Constraints**: `UNIQUE(match_id, innings)`

---

## 3. Key Flows & Guarantees

### Reconnect Replay Without Gaps or Duplicates
1. Client tracks `lastSeqRef` for the highest `seq` received.
2. On reconnect, client opens `/ws?matchId=demo&since=<lastSeq>`.
3. Server registers the socket with `replaying = true` and a per-socket `buffer = []`. Any live ball broadcast during replay is pushed to `buffer`.
4. Server queries `SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC` and sends missed balls in order, updating `lastSentSeq`.
5. Server drains `buffer` for `seq > lastSentSeq` in order, then flips `replaying = false`.

### Grounded AI & Non-Blocking Commentary
- **Latency isolation**: `recordBall()` commits the delivery to SQLite and calls `wsHub.broadcastBall()` synchronously before firing `generateBallCommentary()` in the background. LLM latency never delays the `< 1s` ball delivery SLA.
- **Anti-hallucination**: `answerMatchQuestion()` computes exact scorecard/batting/bowling totals from SQLite into `MATCH_DATA` JSON and instructs Gemini to answer exclusively from `MATCH_DATA` or refuse.

---

## 4. Trade-offs & Scaling to 100,000 Fans

| Decision | Trade-off | Path to 100,000 Fans |
| :--- | :--- | :--- |
| **SQLite (WAL mode)** | Zero external setup, single-file durability, fast local reads; single-writer bottleneck | Migrate to **PostgreSQL** for writes + **Redis** in-memory ring buffer for recent balls (`since=<seq>`) |
| **Single-node `ws` hub** | Simple, sub-50ms fan-out for hundreds/thousands of clients; bounded by 1 process's RAM/CPU | Shard WS servers behind a load balancer and fan out balls via **Redis Pub/Sub**, serializing JSON once per match |
| **In-memory chat rate limiter** | Fast `O(1)` sliding window per user; resets on restart and per-node | Move sliding-window counters to **Redis** (`ZREMRANGEBYSCORE` / `ZCARD`) |
| **Per-ball / per-question LLM** | Rich live commentary & Q&A; hits API RPM limits at high QPS | Keep fast local regex moderation pre-filter, cache common Q&A answers per `seq`, and generate commentary once per ball (already 1x per ball, not per fan) |
