/**
 * Pure cricket scoring & statistics helpers.
 */

export function isLegalDelivery(extraType) {
  return extraType !== 'wide' && extraType !== 'noball';
}

export function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function calculateRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return '0.00';
  return ((runs * 6) / legalBalls).toFixed(2);
}

/**
 * Compute full scorecard from ordered balls of a match.
 */
export function computeScorecard(balls, match) {
  const inningsMap = new Map();

  for (const b of balls) {
    if (!inningsMap.has(b.innings)) {
      inningsMap.set(b.innings, {
        innings: b.innings,
        battingTeam: b.innings === 1 ? match.team_a : match.team_b,
        bowlingTeam: b.innings === 1 ? match.team_b : match.team_a,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        extras: 0,
        batters: new Map(),
        bowlers: new Map(),
        overRuns: new Map(),
        overLegalBalls: new Map(),
      });
    }

    const inn = inningsMap.get(b.innings);
    const totalBallRuns = (b.runs_batter || 0) + (b.runs_extras || 0);
    const legal = Boolean(b.legal_ball);

    inn.runs += totalBallRuns;
    inn.extras += b.runs_extras || 0;
    if (legal) inn.legalBalls += 1;
    if (b.is_wicket) inn.wickets += 1;

    inn.overRuns.set(b.over_num, (inn.overRuns.get(b.over_num) || 0) + totalBallRuns);
    inn.overLegalBalls.set(b.over_num, (inn.overLegalBalls.get(b.over_num) || 0) + (legal ? 1 : 0));

    // Batter stats (wides do not count as a ball faced)
    if (!inn.batters.has(b.batsman)) {
      inn.batters.set(b.batsman, {
        name: b.batsman,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: null,
      });
    }
    const bat = inn.batters.get(b.batsman);
    bat.runs += b.runs_batter || 0;
    if (b.extra_type !== 'wide') {
      bat.balls += 1;
    }
    if (b.runs_batter === 4) bat.fours += 1;
    if (b.runs_batter === 6) bat.sixes += 1;

    if (b.is_wicket) {
      const outName = b.dismissed_player || b.batsman;
      if (!inn.batters.has(outName)) {
        inn.batters.set(outName, {
          name: outName,
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          out: true,
          dismissal: b.wicket_type || 'out',
        });
      } else {
        const outBat = inn.batters.get(outName);
        outBat.out = true;
        outBat.dismissal = b.wicket_type || 'out';
      }
    }

    // Bowler stats
    if (!inn.bowlers.has(b.bowler)) {
      inn.bowlers.set(b.bowler, {
        name: b.bowler,
        legalBalls: 0,
        runs: 0,
        wickets: 0,
      });
    }
    const bowl = inn.bowlers.get(b.bowler);
    if (legal) bowl.legalBalls += 1;
    // Byes/legbyes don't count against bowler, wides/noballs/batter runs do
    if (b.extra_type !== 'bye' && b.extra_type !== 'legbye') {
      bowl.runs += totalBallRuns;
    }
    if (b.is_wicket && b.wicket_type !== 'run out') {
      bowl.wickets += 1;
    }
  }

  const inningsList = Array.from(inningsMap.values())
    .sort((a, b) => a.innings - b.innings)
    .map((inn) => ({
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      overs: formatOvers(inn.legalBalls),
      runRate: calculateRunRate(inn.runs, inn.legalBalls),
      extras: inn.extras,
      batting: Array.from(inn.batters.values()),
      bowling: Array.from(inn.bowlers.values()).map((bw) => ({
        ...bw,
        overs: formatOvers(bw.legalBalls),
        economy: calculateRunRate(bw.runs, bw.legalBalls),
      })),
    }));

  const currentInnNumber = match.current_innings || (inningsList.length > 0 ? inningsList[inningsList.length - 1].innings : 1);
  const activeInn = inningsList.find((i) => i.innings === currentInnNumber) || {
    innings: currentInnNumber,
    battingTeam: currentInnNumber === 1 ? match.team_a : match.team_b,
    bowlingTeam: currentInnNumber === 1 ? match.team_b : match.team_a,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: '0.00',
    extras: 0,
    batting: [],
    bowling: [],
  };

  const firstInn = inningsList.find((i) => i.innings === 1);
  const target = currentInnNumber === 2 && firstInn ? firstInn.runs + 1 : null;
  const nextOver = Math.floor(activeInn.legalBalls / 6) + 1;

  return {
    matchId: match.id,
    title: match.title,
    status: match.status,
    oversLimit: match.overs_limit,
    currentInnings: currentInnNumber,
    nextOver,
    target,
    active: activeInn,
    innings: inningsList,
    lastBall: balls.length > 0 ? balls[balls.length - 1] : null,
  };
}
