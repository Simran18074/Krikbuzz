import test from 'node:test';
import assert from 'node:assert/strict';
import { isLegalDelivery, formatOvers, calculateRunRate, computeScorecard } from '../src/cricket.js';
import { getBucketForRuns, scorePredictionBucket } from '../src/predictions.js';
import { RateLimiter } from '../src/chat.js';

test('cricket legal delivery and overs math', () => {
  assert.equal(isLegalDelivery(null), true);
  assert.equal(isLegalDelivery('bye'), true);
  assert.equal(isLegalDelivery('wide'), false);
  assert.equal(isLegalDelivery('noball'), false);

  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(14), '2.2');

  assert.equal(calculateRunRate(0, 0), '0.00');
  assert.equal(calculateRunRate(12, 6), '12.00');
  assert.equal(calculateRunRate(15, 12), '7.50');
});

test('computeScorecard ignores wides/noballs in legal ball count', () => {
  const match = { id: 'm1', title: 'Test', team_a: 'India', team_b: 'Australia', current_innings: 1, overs_limit: 5, status: 'live' };
  const balls = [
    { seq: 1, innings: 1, over_num: 1, ball_in_over: 1, legal_ball: 1, batsman: 'Rohit', bowler: 'Starc', runs_batter: 4, runs_extras: 0, extra_type: null, is_wicket: 0 },
    { seq: 2, innings: 1, over_num: 1, ball_in_over: 1, legal_ball: 0, batsman: 'Rohit', bowler: 'Starc', runs_batter: 0, runs_extras: 1, extra_type: 'wide', is_wicket: 0 },
    { seq: 3, innings: 1, over_num: 1, ball_in_over: 2, legal_ball: 1, batsman: 'Rohit', bowler: 'Starc', runs_batter: 6, runs_extras: 0, extra_type: null, is_wicket: 0 },
  ];
  const sc = computeScorecard(balls, match);
  assert.equal(sc.active.runs, 11);
  assert.equal(sc.active.legalBalls, 2);
  assert.equal(sc.active.overs, '0.2');
  assert.equal(sc.active.batting[0].runs, 10);
  assert.equal(sc.active.batting[0].balls, 2); // wide does not count as ball faced
});

test('prediction bucket and scoring rules (10 / 3 / 0)', () => {
  assert.equal(getBucketForRuns(0), '0-5');
  assert.equal(getBucketForRuns(5), '0-5');
  assert.equal(getBucketForRuns(6), '6-10');
  assert.equal(getBucketForRuns(10), '6-10');
  assert.equal(getBucketForRuns(11), '11+');

  assert.equal(scorePredictionBucket('6-10', '6-10'), 10);
  assert.equal(scorePredictionBucket('0-5', '6-10'), 3);
  assert.equal(scorePredictionBucket('11+', '6-10'), 3);
  assert.equal(scorePredictionBucket('0-5', '11+'), 0);
});

test('chat rate limiter allows 5 messages per 10 seconds', () => {
  const rl = new RateLimiter(5, 10_000);
  const t0 = 1000;
  for (let i = 0; i < 5; i++) {
    assert.equal(rl.check('u1', t0 + i * 100), true);
  }
  assert.equal(rl.check('u1', t0 + 600), false);
  assert.equal(rl.check('u1', t0 + 10_500), true);
});
