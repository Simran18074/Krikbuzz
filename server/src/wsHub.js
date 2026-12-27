import { WebSocketServer, WebSocket } from 'ws';

/**
 * Match-scoped WebSocket hub with ordered reconnect replay and live-buffer deduplication.
 */
export function createWsHub(server, db) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  // Map<matchId, Set<ClientState>>
  const rooms = new Map();

  function getRoom(matchId) {
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    return rooms.get(matchId);
  }

  function safeSend(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function formatBallMessage(ball) {
    return {
      type: 'ball',
      ...ball,
      seq: Number(ball.seq),
      legal_ball: Boolean(ball.legal_ball),
      is_wicket: Boolean(ball.is_wicket),
    };
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceRaw = Number(url.searchParams.get('since') || '0');
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;

    const client = {
      ws,
      matchId,
      replaying: true,
      buffer: [],
      lastSentSeq: since,
    };

    const room = getRoom(matchId);
    room.add(client);

    // 1. Replay missed balls from SQLite in strict seq order
    try {
      const missed = db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
        .all(matchId, since);

      for (const ball of missed) {
        if (ws.readyState !== WebSocket.OPEN) break;
        safeSend(ws, formatBallMessage(ball));
        client.lastSentSeq = Math.max(client.lastSentSeq, Number(ball.seq));
      }

      // 2. Drain any live balls that arrived during replay, deduplicating by seq
      client.buffer.sort((a, b) => Number(a.seq) - Number(b.seq));
      for (const liveBall of client.buffer) {
        if (Number(liveBall.seq) > client.lastSentSeq) {
          safeSend(ws, formatBallMessage(liveBall));
          client.lastSentSeq = Math.max(client.lastSentSeq, Number(liveBall.seq));
        }
      }
      client.buffer = [];
      client.replaying = false;
    } catch {
      client.replaying = false;
      client.buffer = [];
    }

    ws.on('close', () => {
      room.delete(client);
      if (room.size === 0) rooms.delete(matchId);
    });

    ws.on('error', () => {
      room.delete(client);
      if (room.size === 0) rooms.delete(matchId);
    });
  });

  function broadcastBall(matchId, ball) {
    const room = rooms.get(matchId);
    if (!room) return;
    const msg = formatBallMessage(ball);
    const json = JSON.stringify(msg);

    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.replaying) {
        client.buffer.push(ball);
      } else if (Number(ball.seq) > client.lastSentSeq) {
        client.ws.send(json);
        client.lastSentSeq = Number(ball.seq);
      }
    }
  }

  function broadcastEvent(matchId, payload) {
    const room = rooms.get(matchId);
    if (!room) return;
    const json = JSON.stringify(payload);
    for (const client of room) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(json);
      }
    }
  }

  function close() {
    for (const client of wss.clients) {
      client.terminate();
    }
    wss.close();
  }

  return { wss, broadcastBall, broadcastEvent, close };
}
