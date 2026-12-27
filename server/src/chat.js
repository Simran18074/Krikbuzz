import { moderateChatMessage } from './ai.js';

export class RateLimiter {
  constructor(maxRequests = 5, windowMs = 10_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  check(key, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const timestamps = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (timestamps.length >= this.maxRequests) {
      this.hits.set(key, timestamps);
      return false;
    }
    timestamps.push(now);
    this.hits.set(key, timestamps);
    return true;
  }
}

export async function postChatMessage(db, rateLimiter, { matchId, userId, userName, text }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    const err = new Error('Message text is required');
    err.status = 400;
    throw err;
  }
  if (cleanText.length > 300) {
    const err = new Error('Message must be 300 characters or fewer');
    err.status = 400;
    throw err;
  }

  const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
  if (!match) {
    const err = new Error('Match not found');
    err.status = 404;
    throw err;
  }

  if (!rateLimiter.check(String(userId))) {
    const err = new Error('Rate limit exceeded: max 5 messages per 10 seconds');
    err.status = 429;
    throw err;
  }

  const moderation = await moderateChatMessage(cleanText);
  if (!moderation.allowed) {
    const err = new Error(moderation.reason || 'Message blocked by moderation');
    err.status = 422;
    throw err;
  }

  const info = db
    .prepare('INSERT INTO chat_messages (match_id, user_id, user_name, text) VALUES (?, ?, ?, ?)')
    .run(matchId, userId, userName, cleanText);

  return db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(info.lastInsertRowid);
}
