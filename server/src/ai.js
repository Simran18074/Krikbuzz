import { computeScorecard } from './cricket.js';

const ABUSIVE_PATTERNS = [
  /\b(fuck|shit|bitch|asshole|bastard|dick|cunt|slut|whore)\b/i,
  /\b(kill yourself|kys|die|murder you|idiot|moron|stupid loser)\b/i,
  /\b(hate|slur|scam|spam)\b/i,
];

async function callGemini(prompt, systemInstruction = '') {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } catch {
    return null;
  }
}

export async function generateBallCommentary(ball) {
  const prompt = `Write exactly ONE short, vivid cricket commentary sentence (max 20 words) using ONLY these facts: ${JSON.stringify({
    over: `${ball.over_num}.${ball.ball_in_over}`,
    bowler: ball.bowler,
    batsman: ball.batsman,
    runsBatter: ball.runs_batter,
    runsExtras: ball.runs_extras,
    extraType: ball.extra_type,
    isWicket: Boolean(ball.is_wicket),
    wicketType: ball.wicket_type,
  })}`;

  const aiText = await callGemini(prompt, 'You are a cricket commentator. Never invent players, scores, or events not in the JSON.');
  if (aiText) return aiText.replace(/\s+/g, ' ');

  // Deterministic fallback strictly from ball data
  if (ball.is_wicket) {
    return `OUT! ${ball.bowler} strikes — ${ball.dismissed_player || ball.batsman} is ${ball.wicket_type || 'dismissed'}!`;
  }
  if (ball.extra_type === 'wide') {
    return `Wide ball from ${ball.bowler}, ${ball.runs_extras} extra run(s) added.`;
  }
  if (ball.extra_type === 'noball') {
    return `No-ball by ${ball.bowler}! ${ball.batsman} picks up ${ball.runs_batter} off the bat.`;
  }
  if (ball.runs_batter === 6) {
    return `SIX! ${ball.batsman} launches ${ball.bowler} over the ropes!`;
  }
  if (ball.runs_batter === 4) {
    return `FOUR! Crisp boundary by ${ball.batsman} off ${ball.bowler}.`;
  }
  if (ball.runs_batter === 0) {
    return `Dot ball — ${ball.bowler} keeps ${ball.batsman} quiet.`;
  }
  return `${ball.batsman} takes ${ball.runs_batter} run${ball.runs_batter > 1 ? 's' : ''} off ${ball.bowler}.`;
}

export async function moderateChatMessage(text) {
  for (const rx of ABUSIVE_PATTERNS) {
    if (rx.test(text)) {
      return { allowed: false, reason: 'Message blocked due to abusive or offensive language.' };
    }
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { allowed: true };

  const verdict = await callGemini(
    `Classify this live cricket fan chat message as ALLOW or BLOCK (block hate speech, harassment, profanity, threats, or spam). Reply with only ALLOW or BLOCK.\nMessage: "${text}"`,
    'You are a strict content moderator.'
  );
  if (verdict && verdict.toUpperCase().startsWith('BLOCK')) {
    return { allowed: false, reason: 'Message flagged by AI moderation.' };
  }
  return { allowed: true };
}

export async function answerMatchQuestion(db, matchId, question) {
  const cleanQ = String(question || '').trim();
  if (!cleanQ) {
    const err = new Error('question is required');
    err.status = 400;
    throw err;
  }

  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) {
    const err = new Error('Match not found');
    err.status = 404;
    throw err;
  }

  const balls = db.prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq ASC').all(matchId);
  if (balls.length === 0) {
    return 'No balls have been bowled in this match yet, so there is no stored match data to answer that question.';
  }

  const scorecard = computeScorecard(balls, match);
  const allBatters = scorecard.innings.flatMap((i) =>
    i.batting.map((b) => ({ innings: i.innings, team: i.battingTeam, ...b }))
  );
  const allBowlers = scorecard.innings.flatMap((i) =>
    i.bowling.map((b) => ({ innings: i.innings, team: i.bowlingTeam, ...b }))
  );

  const matchData = {
    title: match.title,
    status: match.status,
    currentInnings: scorecard.currentInnings,
    target: scorecard.target,
    innings: scorecard.innings.map((i) => ({
      innings: i.innings,
      battingTeam: i.battingTeam,
      score: `${i.runs}/${i.wickets}`,
      overs: i.overs,
      runRate: i.runRate,
    })),
    batters: allBatters,
    bowlers: allBowlers,
    recentBalls: balls.slice(-6).map((b) => ({
      seq: b.seq,
      over: `${b.over_num}.${b.ball_in_over}`,
      batsman: b.batsman,
      bowler: b.bowler,
      runs: b.runs_batter + b.runs_extras,
      isWicket: Boolean(b.is_wicket),
    })),
  };

  const aiAnswer = await callGemini(
    `MATCH_DATA:\n${JSON.stringify(matchData)}\n\nQUESTION: ${cleanQ}`,
    'You are Krikbuzz AI. Answer ONLY using MATCH_DATA. Never invent or guess any number, player, or fact not in MATCH_DATA. If MATCH_DATA cannot answer the question (e.g. weather, future outcomes, or unrelated trivia), politely refuse and state that the stored match data does not contain that information.'
  );
  if (aiAnswer) return aiAnswer;

  // Grounded deterministic fallback
  const q = cleanQ.toLowerCase();
  if (q.includes('top scorer') || q.includes('most runs') || q.includes('highest scorer')) {
    const sorted = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
    if (sorted.length === 0) return 'No batting data is recorded yet.';
    const top = sorted[0];
    return `The top scorer so far is ${top.name} (${top.team}) with ${top.runs} runs off ${top.balls} balls.`;
  }
  if (q.includes('wicket') && (q.includes('most') || q.includes('top') || q.includes('leading'))) {
    const sorted = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
    if (sorted.length === 0) return 'No bowling data is recorded yet.';
    const top = sorted[0];
    return `The leading wicket-taker is ${top.name} with ${top.wickets} wicket(s) for ${top.runs} runs in ${top.overs} overs.`;
  }
  if (q.includes('score') || q.includes('run rate') || q.includes('overs') || q.includes('target')) {
    const act = scorecard.active;
    const targetNote = scorecard.target ? ` Target is ${scorecard.target}.` : '';
    return `${act.battingTeam} are ${act.runs}/${act.wickets} in ${act.overs} overs (run rate ${act.runRate}).${targetNote}`;
  }

  return 'I cannot answer that from the stored match data. I can only answer questions about recorded scores, overs, run rates, batters, and bowlers in this match.';
}

export async function generateInningsSummary(db, matchId, inningsNum) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) return null;

  const balls = db.prepare('SELECT * FROM balls WHERE match_id = ? AND innings = ? ORDER BY seq ASC').all(matchId, inningsNum);
  if (balls.length === 0) return null;

  const scorecard = computeScorecard(balls, match);
  const inn = scorecard.innings.find((i) => i.innings === inningsNum);
  if (!inn) return null;

  const topBat = [...inn.batting].sort((a, b) => b.runs - a.runs)[0];
  const topBowl = [...inn.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const totalBoundaries = inn.batting.reduce((acc, b) => acc + b.fours + b.sixes, 0);

  const fallbackHighlights = [
    `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`,
    topBat ? `Top batter: ${topBat.name} scored ${topBat.runs} (${topBat.balls}b).` : 'No batter stats recorded.',
    topBowl ? `Best bowling: ${topBowl.name} took ${topBowl.wickets}/${topBowl.runs} (${topBowl.overs} ov). Total boundaries: ${totalBoundaries}.` : `Total boundaries hit: ${totalBoundaries}.`,
  ];

  let summary = `${inn.battingTeam} finished innings ${inningsNum} on ${inn.runs}/${inn.wickets} (${inn.overs} overs).`;
  let highlights = fallbackHighlights;

  const aiRaw = await callGemini(
    `Summarize innings ${inningsNum} in 1 sentence followed by 3 short bullet highlights using ONLY this data: ${JSON.stringify(inn)}`,
    'Only cite stats present in the JSON.'
  );
  if (aiRaw) {
    const lines = aiRaw.split('\n').map((l) => l.replace(/^[-*•\d.]+\s*/, '').trim()).filter(Boolean);
    if (lines.length >= 4) {
      summary = lines[0];
      highlights = lines.slice(1, 4);
    }
  }

  db.prepare(
    'INSERT OR REPLACE INTO innings_summaries (match_id, innings, summary, highlights_json) VALUES (?, ?, ?, ?)'
  ).run(matchId, inningsNum, summary, JSON.stringify(highlights));

  return { innings: inningsNum, summary, highlights };
}
