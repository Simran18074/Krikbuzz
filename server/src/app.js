import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';

import { createDatabase } from './db.js';
import { signupUser, loginUser, createAuthMiddleware } from './auth.js';
import { computeScorecard } from './cricket.js';
import { placePrediction, getLeaderboard } from './predictions.js';
import { RateLimiter, postChatMessage } from './chat.js';
import { answerMatchQuestion } from './ai.js';
import { createWsHub } from './wsHub.js';
import { recordBall, resetDemoMatch, startDemoSimulator } from './simulator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(options = {}) {
  const dbPath = options.dbPath ?? process.env.DB_PATH ?? './data/krikbuzz.db';
  const jwtSecret = options.jwtSecret ?? process.env.JWT_SECRET ?? 'krikbuzz-dev-secret-change-in-prod';
  const simulatorIntervalMs = options.simulatorIntervalMs ?? Number(process.env.SIMULATOR_INTERVAL_MS || 2500);
  const enableSimulator = options.enableSimulator ?? false;

  const db = createDatabase(dbPath);
  const app = express();
  const server = http.createServer(app);
  const wsHub = createWsHub(server, db);
  const { requireAuth, requireAdmin } = createAuthMiddleware(jwtSecret);
  const chatRateLimiter = new RateLimiter(5, 10_000);

  app.use(cors());
  app.use(express.json());

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Auth
  app.post('/api/auth/signup', (req, res, next) => {
    try {
      const result = signupUser(db, req.body || {}, jwtSecret);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', (req, res, next) => {
    try {
      const result = loginUser(db, req.body || {}, jwtSecret);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Matches
  app.get('/api/matches', (_req, res) => {
    const matches = db.prepare('SELECT * FROM matches ORDER BY created_at DESC').all();
    res.json({ matches });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const sinceRaw = Number(req.query.since ?? 0);
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;

    const balls = db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
      .all(req.params.id, since);

    return res.json({ balls });
  });

  app.get('/api/matches/:id/scorecard', (req, res) => {
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const balls = db.prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq ASC').all(req.params.id);
    const scorecard = computeScorecard(balls, match);
    const summaries = db
      .prepare('SELECT innings, summary, highlights_json FROM innings_summaries WHERE match_id = ? ORDER BY innings ASC')
      .all(req.params.id)
      .map((s) => ({ innings: s.innings, summary: s.summary, highlights: JSON.parse(s.highlights_json) }));

    return res.json({ scorecard, summaries });
  });

  // Predictions & Leaderboard
  app.get('/api/matches/:id/predictions/me', requireAuth, (req, res) => {
    const rows = db
      .prepare('SELECT * FROM predictions WHERE match_id = ? AND user_id = ? ORDER BY innings ASC, over_num ASC')
      .all(req.params.id, req.user.id);
    res.json({ predictions: rows });
  });

  app.post('/api/matches/:id/predictions', requireAuth, (req, res, next) => {
    try {
      const { innings, over, bucket } = req.body || {};
      const prediction = placePrediction(db, {
        matchId: req.params.id,
        userId: req.user.id,
        innings,
        over,
        bucket,
      });
      res.status(201).json({ prediction });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/matches/:id/leaderboard', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const leaderboard = getLeaderboard(db, req.params.id);
    return res.json({ leaderboard });
  });

  // Fan Chat
  app.get('/api/matches/:id/chat', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const messages = db
      .prepare('SELECT * FROM chat_messages WHERE match_id = ? ORDER BY id DESC LIMIT 50')
      .all(req.params.id)
      .reverse();
    return res.json({ messages });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const message = await postChatMessage(db, chatRateLimiter, {
        matchId: req.params.id,
        userId: req.user.id,
        userName: req.user.name,
        text: req.body?.text,
      });
      wsHub.broadcastEvent(req.params.id, { type: 'chat', matchId: req.params.id, message });
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  // Ask the Match
  app.post('/api/matches/:id/ask', async (req, res, next) => {
    try {
      const answer = await answerMatchQuestion(db, req.params.id, req.body?.question);
      res.json({ answer });
    } catch (err) {
      next(err);
    }
  });

  // Admin-only Simulation
  app.post('/api/matches/:id/simulate', requireAuth, requireAdmin, (req, res, next) => {
    try {
      if (req.body?.action === 'reset' && req.params.id === 'demo') {
        resetDemoMatch(db, wsHub);
        return res.json({ ok: true, reset: true });
      }
      const count = Math.min(Math.max(Number(req.body?.count || 1), 1), 30);
      const balls = [];
      for (let i = 0; i < count; i++) {
        balls.push(recordBall(db, wsHub, req.params.id, req.body?.ball || null));
      }
      return res.status(201).json({ ball: balls[balls.length - 1], balls });
    } catch (err) {
      return next(err);
    }
  });

  // Serve built frontend in production
  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
      return res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Error handler
  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({ error: err.message || 'Internal server error' });
  });

  let stopSimulator = null;
  if (enableSimulator) {
    stopSimulator = startDemoSimulator(db, wsHub, simulatorIntervalMs);
  }

  function close() {
    if (stopSimulator) stopSimulator();
    wsHub.close();
    db.close();
    return new Promise((resolve) => server.close(() => resolve()));
  }

  return { app, server, db, wsHub, close };
}
