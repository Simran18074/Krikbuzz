export const VALID_BUCKETS = ['0-5', '6-10', '11+'];

export function getBucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePredictionBucket(predicted, actual) {
  if (predicted === actual) return 10;
  const idxA = VALID_BUCKETS.indexOf(predicted);
  const idxB = VALID_BUCKETS.indexOf(actual);
  if (idxA !== -1 && idxB !== -1 && Math.abs(idxA - idxB) === 1) return 3;
  return 0;
}

export function placePrediction(db, { matchId, userId, innings, over, bucket }) {
  const innNum = Number(innings);
  const overNum = Number(over);

  if (!VALID_BUCKETS.includes(bucket)) {
    const err = new Error('bucket must be one of 0-5, 6-10, 11+');
    err.status = 400;
    throw err;
  }
  if (!Number.isInteger(innNum) || innNum < 1 || !Number.isInteger(overNum) || overNum < 1) {
    const err = new Error('innings and over must be positive integers');
    err.status = 400;
    throw err;
  }

  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) {
    const err = new Error('Match not found');
    err.status = 404;
    throw err;
  }

  if (match.status === 'completed' || innNum < match.current_innings) {
    const err = new Error('Cannot predict for a finished innings or match');
    err.status = 400;
    throw err;
  }

  // Lock once the over has started (any ball exists for that innings + over)
  const started = db
    .prepare('SELECT 1 FROM balls WHERE match_id = ? AND innings = ? AND over_num = ? LIMIT 1')
    .get(matchId, innNum, overNum);
  if (started) {
    const err = new Error(`Over ${overNum} of innings ${innNum} has already started; predictions are locked`);
    err.status = 400;
    throw err;
  }

  try {
    const info = db
      .prepare(
        'INSERT INTO predictions (match_id, user_id, innings, over_num, bucket) VALUES (?, ?, ?, ?, ?)'
      )
      .run(matchId, userId, innNum, overNum, bucket);

    return db.prepare('SELECT * FROM predictions WHERE id = ?').get(info.lastInsertRowid);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      const err = new Error('You have already submitted a prediction for this over');
      err.status = 409;
      throw err;
    }
    throw e;
  }
}

export function scoreCompletedOver(db, matchId, innings, overNum) {
  const row = db
    .prepare(
      'SELECT COALESCE(SUM(runs_batter + runs_extras), 0) as total_runs FROM balls WHERE match_id = ? AND innings = ? AND over_num = ?'
    )
    .get(matchId, innings, overNum);

  const actualBucket = getBucketForRuns(row.total_runs);
  const pending = db
    .prepare(
      'SELECT id, bucket FROM predictions WHERE match_id = ? AND innings = ? AND over_num = ? AND scored = 0'
    )
    .all(matchId, innings, overNum);

  if (pending.length === 0) return { actualBucket, scoredCount: 0 };

  const update = db.prepare('UPDATE predictions SET points_awarded = ?, scored = 1 WHERE id = ?');
  const tx = db.transaction(() => {
    for (const p of pending) {
      update.run(scorePredictionBucket(p.bucket, actualBucket), p.id);
    }
  });
  tx();

  return { actualBucket, totalRuns: row.total_runs, scoredCount: pending.length };
}

export function getLeaderboard(db, matchId) {
  return db
    .prepare(
      `SELECT u.id as userId, u.name,
              COALESCE(SUM(p.points_awarded), 0) as points,
              COUNT(p.id) as predictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY u.id
       ORDER BY points DESC, predictions ASC, u.name ASC
       LIMIT 50`
    )
    .all(matchId);
}
