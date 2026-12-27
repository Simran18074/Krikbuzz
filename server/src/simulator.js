import { isLegalDelivery } from './cricket.js';
import { scoreCompletedOver } from './predictions.js';
import { generateBallCommentary, generateInningsSummary } from './ai.js';

const TEAM_PLAYERS = {
  India: {
    batters: ['Rohit Sharma', 'Shubman Gill', 'Virat Kohli', 'Suryakumar Yadav', 'Rishabh Pant', 'Hardik Pandya', 'Ravindra Jadeja', 'Axar Patel', 'Kuldeep Yadav', 'Jasprit Bumrah', 'Arshdeep Singh'],
    bowlers: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'],
  },
  Australia: {
    batters: ['Travis Head', 'Mitchell Marsh', 'Steve Smith', 'Glenn Maxwell', 'Marcus Stoinis', 'Tim David', 'Josh Inglis', 'Pat Cummins', 'Mitchell Starc', 'Adam Zampa', 'Josh Hazlewood'],
    bowlers: ['Mitchell Starc', 'Pat Cummins', 'Josh Hazlewood', 'Adam Zampa', 'Glenn Maxwell'],
  },
};

function pickOutcome() {
  const r = Math.random();
  if (r < 0.28) return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.56) return { runsBatter: 1, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.68) return { runsBatter: 2, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.80) return { runsBatter: 4, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.88) return { runsBatter: 6, runsExtras: 0, extraType: null, isWicket: false };
  if (r < 0.92) return { runsBatter: 0, runsExtras: 1, extraType: 'wide', isWicket: false };
  if (r < 0.95) return { runsBatter: 1, runsExtras: 1, extraType: 'noball', isWicket: false };
  const wicketTypes = ['bowled', 'caught', 'lbw', 'caught behind'];
  return {
    runsBatter: 0,
    runsExtras: 0,
    extraType: null,
    isWicket: true,
    wicketType: wicketTypes[Math.floor(Math.random() * wicketTypes.length)],
  };
}

/**
 * Record a delivery (either simulated or explicitly provided), broadcast immediately,
 * score completed overs, and trigger non-blocking AI commentary & innings summaries.
 */
export function recordBall(db, wsHub, matchId, customBall = null) {
  const result = db.transaction(() => {
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
    if (!match) {
      const err = new Error('Match not found');
      err.status = 404;
      throw err;
    }

    if (match.status === 'completed') {
      if (matchId === 'demo') {
        resetDemoMatch(db, wsHub);
      } else {
        const err = new Error('Match is already completed');
        err.status = 400;
        throw err;
      }
    }

    const activeMatch = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
    const innings = customBall?.innings || activeMatch.current_innings;

    const lastRow = db
      .prepare('SELECT COALESCE(MAX(seq), 0) as max_seq FROM balls WHERE match_id = ?')
      .get(matchId);
    const seq = lastRow.max_seq + 1;

    const innStats = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN legal_ball = 1 THEN 1 ELSE 0 END), 0) as legal_balls,
           COALESCE(SUM(is_wicket), 0) as wickets,
           COALESCE(SUM(runs_batter + runs_extras), 0) as runs
         FROM balls WHERE match_id = ? AND innings = ?`
      )
      .get(matchId, innings);

    const legalBallsBefore = innStats.legal_balls;
    const overNum = customBall?.over_num || Math.floor(legalBallsBefore / 6) + 1;

    const outcome = customBall
      ? {
          runsBatter: Number(customBall.runs_batter ?? 0),
          runsExtras: Number(customBall.runs_extras ?? 0),
          extraType: customBall.extra_type || null,
          isWicket: Boolean(customBall.is_wicket),
          wicketType: customBall.wicket_type || null,
        }
      : pickOutcome();

    const legal = isLegalDelivery(outcome.extraType);
    const ballInOver = customBall?.ball_in_over || (legalBallsBefore % 6) + (legal ? 1 : 0) || 1;

    const battingTeam = innings === 1 ? activeMatch.team_a : activeMatch.team_b;
    const bowlingTeam = innings === 1 ? activeMatch.team_b : activeMatch.team_a;
    const batters = TEAM_PLAYERS[battingTeam]?.batters || ['Batter 1', 'Batter 2', 'Batter 3', 'Batter 4'];
    const bowlers = TEAM_PLAYERS[bowlingTeam]?.bowlers || ['Bowler 1', 'Bowler 2', 'Bowler 3'];

    const batterIndex = Math.min(innStats.wickets + (legalBallsBefore % 2), batters.length - 1);
    const batsman = customBall?.batsman || batters[batterIndex];
    const bowler = customBall?.bowler || bowlers[(overNum - 1) % bowlers.length];
    const dismissedPlayer = outcome.isWicket ? customBall?.dismissed_player || batsman : null;

    const info = db
      .prepare(
        `INSERT INTO balls (
          match_id, seq, innings, over_num, ball_in_over, legal_ball,
          batsman, bowler, runs_batter, runs_extras, extra_type,
          is_wicket, wicket_type, dismissed_player, commentary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        matchId,
        seq,
        innings,
        overNum,
        ballInOver,
        legal ? 1 : 0,
        batsman,
        bowler,
        outcome.runsBatter,
        outcome.runsExtras,
        outcome.extraType,
        outcome.isWicket ? 1 : 0,
        outcome.isWicket ? outcome.wicketType || 'caught' : null,
        dismissedPlayer,
        customBall?.commentary || null
      );

    const ball = db.prepare('SELECT * FROM balls WHERE id = ?').get(info.lastInsertRowid);

    const newLegalBalls = legalBallsBefore + (legal ? 1 : 0);
    const newWickets = innStats.wickets + (outcome.isWicket ? 1 : 0);
    const newRuns = innStats.runs + outcome.runsBatter + outcome.runsExtras;

    let overCompleted = false;
    if (legal && newLegalBalls % 6 === 0) {
      overCompleted = true;
      scoreCompletedOver(db, matchId, innings, overNum);
    }

    let inningsEnded = false;
    let matchCompleted = false;

    const maxBalls = activeMatch.overs_limit * 6;
    let target = null;
    if (innings === 2) {
      const firstInn = db
        .prepare('SELECT COALESCE(SUM(runs_batter + runs_extras), 0) as r FROM balls WHERE match_id = ? AND innings = 1')
        .get(matchId);
      target = firstInn.r + 1;
    }

    if (newWickets >= 10 || newLegalBalls >= maxBalls || (target !== null && newRuns >= target)) {
      inningsEnded = true;
      if (innings === 1) {
        db.prepare('UPDATE matches SET current_innings = 2 WHERE id = ?').run(matchId);
      } else {
        matchCompleted = true;
        db.prepare("UPDATE matches SET status = 'completed' WHERE id = ?").run(matchId);
      }
    }

    return { ball, overCompleted, inningsEnded, innings, matchCompleted };
  })();

  // Broadcast immediately (< 1s guarantee; never blocked by LLM)
  wsHub.broadcastBall(matchId, result.ball);

  // Non-blocking AI commentary
  if (!result.ball.commentary) {
    generateBallCommentary(result.ball)
      .then((commentary) => {
        if (!commentary) return;
        db.prepare('UPDATE balls SET commentary = ? WHERE id = ?').run(commentary, result.ball.id);
        wsHub.broadcastEvent(matchId, {
          type: 'commentary',
          matchId,
          seq: result.ball.seq,
          commentary,
        });
      })
      .catch(() => {});
  }

  // Non-blocking AI innings summary (G2)
  if (result.inningsEnded) {
    generateInningsSummary(db, matchId, result.innings)
      .then((summary) => {
        if (summary) {
          wsHub.broadcastEvent(matchId, { type: 'innings_summary', matchId, ...summary });
        }
      })
      .catch(() => {});
  }

  return result.ball;
}

export function resetDemoMatch(db, wsHub) {
  db.transaction(() => {
    db.prepare('DELETE FROM balls WHERE match_id = ?').run('demo');
    db.prepare('DELETE FROM predictions WHERE match_id = ?').run('demo');
    db.prepare('DELETE FROM innings_summaries WHERE match_id = ?').run('demo');
    db.prepare("UPDATE matches SET status = 'live', current_innings = 1 WHERE id = 'demo'").run();
  })();
  wsHub.broadcastEvent('demo', { type: 'match_reset', matchId: 'demo' });
}

export function startDemoSimulator(db, wsHub, intervalMs = 2500) {
  const timer = setInterval(() => {
    try {
      const match = db.prepare("SELECT status FROM matches WHERE id = 'demo'").get();
      if (match?.status === 'completed') {
        resetDemoMatch(db, wsHub);
      } else {
        recordBall(db, wsHub, 'demo');
      }
    } catch {
      // keep simulator alive
    }
  }, intervalMs);

  return () => clearInterval(timer);
}
