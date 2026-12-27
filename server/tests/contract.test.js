import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';

async function startTestServer() {
  const instance = createApp({ dbPath: ':memory:', jwtSecret: 'test-secret', enableSimulator: false });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const addr = instance.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  return { ...instance, baseUrl, wsUrl };
}

async function api(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('full API contract, RBAC, predictions, chat moderation, AI grounding, 50-client WS & reconnect replay', async () => {
  const srv = await startTestServer();
  try {
    // 1. Health
    const health = await api(srv.baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.data, { status: 'ok' });

    // 2. Auth signup & login
    const signup = await api(srv.baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan1@example.com', password: 'secret', name: 'Fan One' },
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.role, 'fan');
    const fanToken = signup.data.token;

    const adminLogin = await api(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@krikbuzz.live', password: 'admin123' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'admin');
    const adminToken = adminLogin.data.token;

    // 3. Admin-only simulate guard
    const fanSim = await api(srv.baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: fanToken,
      body: {},
    });
    assert.equal(fanSim.status, 403);

    // 4. Predictions before over 1 starts
    const pred1 = await api(srv.baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '6-10' },
    });
    assert.equal(pred1.status, 201);

    // Duplicate prediction rejected (409)
    const predDup = await api(srv.baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '0-5' },
    });
    assert.equal(predDup.status, 409);

    // 5. Connect 50 concurrent WebSocket clients and verify < 1s fan-out
    const clients = await Promise.all(
      Array.from({ length: 50 }, () => {
        return new Promise((resolve, reject) => {
          const ws = new WebSocket(`${srv.wsUrl}?matchId=demo&since=0`);
          const received = [];
          ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'ball') received.push(msg);
          });
          ws.on('open', () => resolve({ ws, received }));
          ws.on('error', reject);
        });
      })
    );

    const tStart = Date.now();
    const sim1 = await api(srv.baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: adminToken,
      body: {
        ball: { batsman: 'Virat Kohli', bowler: 'Mitchell Starc', runs_batter: 4, runs_extras: 0 },
      },
    });
    assert.equal(sim1.status, 201);
    assert.equal(sim1.data.ball.seq, 1);

    // Wait up to 900ms for all 50 clients to receive seq=1
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 900;
      const check = setInterval(() => {
        const allGotIt = clients.every((c) => c.received.some((b) => b.seq === 1));
        if (allGotIt) {
          clearInterval(check);
          resolve();
        } else if (Date.now() > deadline) {
          clearInterval(check);
          reject(new Error('50 clients did not receive ball within 900ms'));
        }
      }, 15);
    });
    assert.ok(Date.now() - tStart < 1000);

    for (const c of clients) c.ws.close();

    // Prediction for over 1 must now be locked
    const predLocked = await api(srv.baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '6-10' },
    });
    assert.equal(predLocked.status, 400);

    // 6. Simulate 5 more legal balls (total 6 runs in over 1 -> bucket 6-10 -> 10 pts)
    for (let i = 0; i < 5; i++) {
      await api(srv.baseUrl, '/api/matches/demo/simulate', {
        method: 'POST',
        token: adminToken,
        body: {
          ball: {
            batsman: 'Virat Kohli',
            bowler: 'Mitchell Starc',
            runs_batter: i === 0 ? 2 : 0,
            runs_extras: 0,
          },
        },
      });
    }

    // Check REST balls?since=1
    const ballsRes = await api(srv.baseUrl, '/api/matches/demo/balls?since=1');
    assert.equal(ballsRes.status, 200);
    assert.deepEqual(
      ballsRes.data.balls.map((b) => b.seq),
      [2, 3, 4, 5, 6]
    );

    // Check leaderboard
    const lb = await api(srv.baseUrl, '/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.data.leaderboard[0].points, 10);

    // 7. Reconnect replay via WS (?since=2) receives 3,4,5,6 in order before live 7
    const replayClient = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`${srv.wsUrl}?matchId=demo&since=2`);
      const seqs = [];
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') seqs.push(msg.seq);
      });
      ws.on('open', () => resolve({ ws, seqs }));
      ws.on('error', reject);
    });

    await new Promise((r) => setTimeout(r, 80));
    await api(srv.baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: adminToken,
      body: { ball: { batsman: 'Rohit Sharma', bowler: 'Pat Cummins', runs_batter: 1 } },
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(replayClient.seqs, [3, 4, 5, 6, 7]);
    replayClient.ws.close();

    // 8. Chat moderation (422) and rate limit (429)
    const fan2 = await api(srv.baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan2@example.com', password: 'secret', name: 'Fan Two' },
    });
    const badChat = await api(srv.baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fan2.data.token,
      body: { text: 'you are a stupid loser idiot' },
    });
    assert.equal(badChat.status, 422);

    for (let i = 0; i < 5; i++) {
      const okChat = await api(srv.baseUrl, '/api/matches/demo/chat', {
        method: 'POST',
        token: fanToken,
        body: { text: `Go India! #${i}` },
      });
      assert.equal(okChat.status, 201);
    }
    const rateLimited = await api(srv.baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'One too many' },
    });
    assert.equal(rateLimited.status, 429);

    // 9. Ask the match (grounded + refusal)
    const askTop = await api(srv.baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'Who is the top scorer?' },
    });
    assert.equal(askTop.status, 200);
    assert.match(askTop.data.answer, /Virat Kohli/);
    assert.match(askTop.data.answer, /6 runs/);

    const askUnknown = await api(srv.baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'What is the stadium temperature right now?' },
    });
    assert.equal(askUnknown.status, 200);
    assert.match(askUnknown.data.answer.toLowerCase(), /cannot|not contain|recorded/);
  } finally {
    await srv.close();
  }
});
