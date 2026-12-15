// backend/gameScoring.js

// ============================================================
// TEERADAR — INDEPENDENT GAME SCORING ENGINE
// ============================================================
//
// This module performs calculations only.
//
// It does not:
// - Write to the database
// - Modify existing strokes or putts
// - Recalculate TeeRadar handicaps
// - Modify personal statistics
// - Modify shared round scoring
// - Modify Apple Watch scoring
//
// ============================================================

export const GAME_RULES_VERSION = 1;

export const GAME_FORMATS = Object.freeze({
  STROKE_PLAY: "stroke_play",
  NET_STROKE_PLAY: "net_stroke_play",
  STABLEFORD: "stableford",
  MATCH_PLAY: "match_play",
  SCRAMBLE: "scramble",
  AMBROSE: "ambrose",
  BEST_BALL: "best_ball",
  SHAMBLE: "shamble",
  WOLF: "wolf",
  VEGAS: "vegas",
});

// ============================================================
// GAME FORMAT DEFINITIONS
// ============================================================

export const GAME_DEFINITIONS = Object.freeze({
  stroke_play: {
    name: "Stroke Play",
    allowedPlayers: [1, 2, 3, 4],
    handicap: "none",
    teamBased: false,
    individualScoring: true,
    scoringUnit: "strokes",
    higherIsBetter: false,
  },

  net_stroke_play: {
    name: "Net Stroke Play",
    allowedPlayers: [1, 2, 3, 4],
    handicap: "required",
    teamBased: false,
    individualScoring: true,
    scoringUnit: "net_strokes",
    higherIsBetter: false,
  },

  stableford: {
    name: "Stableford",
    allowedPlayers: [1, 2, 3, 4],
    handicap: "required",
    teamBased: false,
    individualScoring: true,
    scoringUnit: "points",
    higherIsBetter: true,
  },

  match_play: {
    name: "Match Play",
    allowedPlayers: [2, 4],
    handicap: "optional",
    teamBased: true,
    individualScoring: true,
    scoringUnit: "holes",
    higherIsBetter: true,
  },

  scramble: {
    name: "Scramble",
    allowedPlayers: [2, 3, 4],
    handicap: "none",
    teamBased: true,
    individualScoring: false,
    scoringUnit: "strokes",
    higherIsBetter: false,
  },

  ambrose: {
    name: "Ambrose",
    allowedPlayers: [2, 3, 4],
    handicap: "required",
    teamBased: true,
    individualScoring: false,
    scoringUnit: "net_strokes",
    higherIsBetter: false,
  },

  best_ball: {
    name: "Best Ball (Better Ball)",
    allowedPlayers: [2, 3, 4],
    handicap: "optional",
    teamBased: true,
    individualScoring: true,
    scoringUnit: "strokes",
    higherIsBetter: false,
  },

  shamble: {
    name: "Shamble",
    allowedPlayers: [2, 3, 4],
    handicap: "optional",
    teamBased: true,
    individualScoring: true,
    scoringUnit: "strokes",
    higherIsBetter: false,
  },

  wolf: {
    name: "Wolf",
    allowedPlayers: [4],
    handicap: "optional",
    teamBased: true,
    individualScoring: true,
    scoringUnit: "points",
    higherIsBetter: true,
  },

  vegas: {
    name: "Vegas",
    allowedPlayers: [4],
    handicap: "optional",
    teamBased: true,
    individualScoring: true,
    scoringUnit: "points",
    higherIsBetter: false,
  },
});

// ============================================================
// GAME FORMAT HELPERS
// ============================================================

export function isValidGameFormat(format) {
  return Object.prototype.hasOwnProperty.call(
    GAME_DEFINITIONS,
    format
  );
}

export function getGameDefinition(
  format = GAME_FORMATS.STROKE_PLAY
) {
  if (!isValidGameFormat(format)) {
    throw new Error("Invalid game format");
  }

  return {
    ...GAME_DEFINITIONS[format],
    allowedPlayers: [
      ...GAME_DEFINITIONS[format].allowedPlayers,
    ],
  };
}

export function getAvailableGameFormats() {
  return Object.keys(GAME_DEFINITIONS).map(
    (format) => ({
      format,
      ...getGameDefinition(format),
    })
  );
}

export function validateGameSetup({
  format = GAME_FORMATS.STROKE_PLAY,
  playersCount,
  holes,
  useHandicap = false,
} = {}) {
  const errors = [];

  if (!isValidGameFormat(format)) {
    return {
      valid: false,
      errors: ["Invalid game format"],
    };
  }

  const definition = getGameDefinition(format);

  if (
    !definition.allowedPlayers.includes(
      Number(playersCount)
    )
  ) {
    errors.push(
      `${definition.name} requires ` +
      `${definition.allowedPlayers.join(" or ")} players`
    );
  }

  if (![9, 18].includes(Number(holes))) {
    errors.push("Round must contain 9 or 18 holes");
  }

  if (typeof useHandicap !== "boolean") {
    errors.push("Handicap setting must be true or false");
  }

  if (
    definition.handicap === "required" &&
    useHandicap !== true
  ) {
    errors.push(
      `${definition.name} requires handicaps`
    );
  }

  if (
    definition.handicap === "none" &&
    useHandicap === true
  ) {
    errors.push(
      `${definition.name} does not use handicaps`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

// ============================================================
// NUMERIC VALIDATION
// ============================================================

function toNumber(value) {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    !["number", "string"].includes(typeof value) ||
    String(value).trim() === ""
  ) {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number)
    ? number
    : null;
}

export function isValidGrossScore(value) {
  const score = toNumber(value);

  return (
    score !== null &&
    Number.isInteger(score) &&
    score >= 1
  );
}

export function isValidHandicap(value) {
  return toNumber(value) !== null;
}

export function isValidPar(value) {
  const par = toNumber(value);

  return (
    par !== null &&
    Number.isInteger(par) &&
    par >= 3 &&
    par <= 6
  );
}

// ============================================================
// HANDICAP HELPERS
// ============================================================
//
// These functions do NOT calculate a player's TeeRadar handicap.
//
// They only use an existing handicap supplied by the caller.
//
// A negative handicap represents a plus handicap.
// ============================================================

export function normaliseHandicap(value) {
  const handicap = toNumber(value);

  if (handicap === null) {
    return null;
  }

  return Number(handicap.toFixed(2));
}

// ============================================================
// ROUNDING
// ============================================================

function roundHandicap(value) {
  const rounded =
    Math.sign(value) *
    Math.round(Math.abs(value));

  return rounded === 0 ? 0 : rounded;
}

// ============================================================
// PLAYING HANDICAP
// ============================================================
//
// When course rating and slope are available, they can be used
// to calculate a course-adjusted playing handicap.
//
// Otherwise, use the supplied TeeRadar handicap as a casual
// playing handicap.
//
// For nine holes, the supplied rating and par must relate
// to the actual nine being played.
//
// This is not an official Golf Australia handicap calculation.
// ============================================================

export function calculatePlayingHandicap({
  handicap,
  holes = 18,
  slopeRating = null,
  courseRating = null,
  coursePar = null,
  allowance = 1,
} = {}) {
  const baseHandicap =
    normaliseHandicap(handicap);

  const holeCount = Number(holes);

  const slope = toNumber(slopeRating);
  const rating = toNumber(courseRating);
  const par = toNumber(coursePar);
  const multiplier = toNumber(allowance);

  if (baseHandicap === null) {
    return null;
  }

  if (![9, 18].includes(holeCount)) {
    throw new Error("Invalid number of holes");
  }

  if (
    multiplier === null ||
    multiplier < 0 ||
    multiplier > 1
  ) {
    throw new Error("Invalid handicap allowance");
  }

  const adjustedBase =
    holeCount === 9
      ? baseHandicap / 2
      : baseHandicap;

  const hasRatingData =
    slope !== null &&
    slope >= 55 &&
    slope <= 155 &&
    rating !== null &&
    rating > 0 &&
    par !== null &&
    par > 0;

  const courseHandicap = hasRatingData
    ? adjustedBase * (slope / 113) +
      (rating - par)
    : adjustedBase;

  return roundHandicap(
    courseHandicap * multiplier
  );
}

// ============================================================
// STROKE INDEX VALIDATION
// ============================================================
//
// Stroke indexes must be unique and cover the complete
// playing layout.
//
// Nine-hole layouts must be normalised to indexes 1–9
// before being passed to this function.
// ============================================================

export function validateStrokeIndexes(
  indexes,
  holes = 18
) {
  const holeCount = Number(holes);

  if (![9, 18].includes(holeCount)) {
    return false;
  }

  if (
    !Array.isArray(indexes) ||
    indexes.length !== holeCount
  ) {
    return false;
  }

  const values = indexes.map(toNumber);

  if (
    values.some(
      (value) =>
        value === null ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > holeCount
    )
  ) {
    return false;
  }

  return new Set(values).size === holeCount;
}

// ============================================================
// HANDICAP STROKES PER HOLE
// ============================================================
//
// Example:
// Handicap 20 over 18 holes:
//
// Stroke index 1 and 2 = 2 received strokes
// All other holes = 1 received stroke
//
// Plus handicaps give strokes back, beginning with
// the highest stroke index.
// ============================================================

export function getHandicapStrokes({
  playingHandicap,
  strokeIndex,
  holes = 18,
} = {}) {
  const handicap = toNumber(playingHandicap);
  const index = toNumber(strokeIndex);
  const holeCount = Number(holes);

  if (
    handicap === null ||
    !Number.isInteger(handicap) ||
    index === null ||
    !Number.isInteger(index) ||
    ![9, 18].includes(holeCount) ||
    index < 1 ||
    index > holeCount
  ) {
    return null;
  }

  const absoluteHandicap =
    Math.abs(handicap);

  const baseStrokes = Math.floor(
    absoluteHandicap / holeCount
  );

  const extraStrokes =
    absoluteHandicap % holeCount;

  if (handicap >= 0) {
    return (
      baseStrokes +
      (index <= extraStrokes ? 1 : 0)
    );
  }

  const strokesGivenBack =
    baseStrokes +
    (
      index > holeCount - extraStrokes
        ? 1
        : 0
    );

  return strokesGivenBack === 0
    ? 0
    : -strokesGivenBack;
}

// ============================================================
// STROKE PLAY
// ============================================================

export function calculateStrokePlay({
  grossStrokes,
  par,
} = {}) {
  if (!isValidGrossScore(grossStrokes)) {
    return null;
  }

  const gross = Number(grossStrokes);

  return {
    grossStrokes: gross,

    par: isValidPar(par)
      ? Number(par)
      : null,

    scoreToPar: isValidPar(par)
      ? gross - Number(par)
      : null,
  };
}

// ============================================================
// NET STROKE PLAY
// ============================================================

export function calculateNetStrokePlay({
  grossStrokes,
  par,
  playingHandicap,
  strokeIndex,
  holes = 18,
} = {}) {
  if (!isValidGrossScore(grossStrokes)) {
    return null;
  }

  const handicapStrokes =
    getHandicapStrokes({
      playingHandicap,
      strokeIndex,
      holes,
    });

  if (handicapStrokes === null) {
    return null;
  }

  const gross = Number(grossStrokes);

  const netStrokes =
    gross - handicapStrokes;

  return {
    grossStrokes: gross,

    handicapStrokes,

    netStrokes,

    par: isValidPar(par)
      ? Number(par)
      : null,

    netScoreToPar: isValidPar(par)
      ? netStrokes - Number(par)
      : null,
  };
}

// ============================================================
// STABLEFORD
// ============================================================
//
// Net double bogey or worse = 0 points
// Net bogey                 = 1 point
// Net par                   = 2 points
// Net birdie                = 3 points
// Net eagle                 = 4 points
// Net albatross             = 5 points
//
// A picked-up hole earns zero points without creating
// a fictional individual stroke score.
// ============================================================

export function calculateStableford({
  grossStrokes,
  par,
  playingHandicap,
  strokeIndex,
  holes = 18,
  pickedUp = false,
} = {}) {
  if (!isValidPar(par)) {
    return null;
  }

  const handicapStrokes =
    getHandicapStrokes({
      playingHandicap,
      strokeIndex,
      holes,
    });

  if (handicapStrokes === null) {
    return null;
  }

  if (pickedUp === true) {
    return {
      grossStrokes: null,
      netStrokes: null,
      handicapStrokes,
      par: Number(par),
      points: 0,
      pickedUp: true,
    };
  }

  const netResult =
    calculateNetStrokePlay({
      grossStrokes,
      par,
      playingHandicap,
      strokeIndex,
      holes,
    });

  if (!netResult) {
    return null;
  }

  const points = Math.max(
    0,
    2 + Number(par) - netResult.netStrokes
  );

  return {
    ...netResult,
    points,
    pickedUp: false,
  };
}

// ============================================================
// INDIVIDUAL HOLE SCORING
// ============================================================

export function calculateIndividualHole({
  format = GAME_FORMATS.STROKE_PLAY,
  ...data
} = {}) {
  switch (format) {
    case GAME_FORMATS.STROKE_PLAY:
      return calculateStrokePlay(data);

    case GAME_FORMATS.NET_STROKE_PLAY:
      return calculateNetStrokePlay(data);

    case GAME_FORMATS.STABLEFORD:
      return calculateStableford(data);

    default:
      throw new Error(
        "This game requires its own scoring calculation"
      );
  }
}

// ============================================================
// TEAM CONFIGURATION VALIDATION
// ============================================================

export function validateGameTeams({
  format,
  playersCount,
  players = [],
} = {}) {
  const errors = [];
  const count = Number(playersCount);

  if (!isValidGameFormat(format)) {
    return {
      valid: false,
      errors: ["Invalid game format"],
      teams: [],
    };
  }

  const definition = getGameDefinition(format);

  if (!definition.allowedPlayers.includes(count)) {
    errors.push("Invalid player count for this game");
  }

  if (
    !Array.isArray(players) ||
    players.length !== count
  ) {
    return {
      valid: false,
      errors: [
        ...errors,
        "Player count does not match player setup",
      ],
      teams: [],
    };
  }

  const playerNumbers = players.map(
    (player) => toNumber(player?.player_number)
  );

  if (
    playerNumbers.some(
      (number) =>
        !Number.isInteger(number) ||
        number < 1 ||
        number > count
    ) ||
    new Set(playerNumbers).size !== count
  ) {
    errors.push("Invalid or duplicate player numbers");
  }

  // Individual games do not require teams.
  // Wolf partnerships are selected during each hole.

  if (
    !definition.teamBased ||
    format === GAME_FORMATS.WOLF
  ) {
    if (
      players.some(
        (player) => player?.team_number != null
      )
    ) {
      errors.push(
        "Fixed teams are not required for this game"
      );
    }

    return {
      valid: errors.length === 0,
      errors,
      teams: [],
    };
  }

  const teamMap = new Map();

  for (const player of players) {
    const teamNumber = toNumber(
      player?.team_number
    );

    if (
      !Number.isInteger(teamNumber) ||
      ![1, 2].includes(teamNumber)
    ) {
      errors.push(
        `Player ${player?.player_number} requires a valid team`
      );

      continue;
    }

    if (!teamMap.has(teamNumber)) {
      teamMap.set(teamNumber, []);
    }

    teamMap.get(teamNumber).push(
      Number(player.player_number)
    );
  }

  const teams = [...teamMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([teamNumber, members]) => ({
      team_number: teamNumber,
      player_numbers: members,
      players_count: members.length,
    }));

  const sizes = teams
    .map((team) => team.players_count)
    .sort((a, b) => a - b);

  const configuration = sizes.join(",");

  const allowedConfigurations = {
    match_play: ["1,1", "2,2"],
    scramble: ["2", "3", "4", "2,2"],
    ambrose: ["2", "3", "4", "2,2"],
    best_ball: ["1,1", "1,2", "2,2"],
    shamble: ["2", "3", "4", "2,2"],
    vegas: ["2,2"],
  };

  const allowed =
    allowedConfigurations[format] || [];

  if (!allowed.includes(configuration)) {
    errors.push(
      `Invalid team configuration for ${definition.name}`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    teams,
  };
}


// ============================================================
// AMBROSE TEAM HANDICAP
// ============================================================

export function calculateAmbroseTeamHandicap({
  playingHandicaps = [],
} = {}) {
  if (
    !Array.isArray(playingHandicaps) ||
    ![2, 3, 4].includes(
      playingHandicaps.length
    )
  ) {
    return null;
  }

  const handicaps = playingHandicaps.map(
    toNumber
  );

  if (
    handicaps.some(
      (handicap) =>
        handicap === null ||
        !Number.isInteger(handicap)
    )
  ) {
    return null;
  }

  const combinedHandicap = handicaps.reduce(
    (total, handicap) => total + handicap,
    0
  );

  const divisor = handicaps.length * 2;

  const teamHandicap =
    combinedHandicap / divisor;

  return {
    playersCount: handicaps.length,
    combinedHandicap,
    divisor,
    teamHandicap: Number(
      teamHandicap.toFixed(3)
    ),
  };
}


// ============================================================
// SCRAMBLE HOLE SCORING
// ============================================================

export function calculateScrambleHole({
  teamGrossStrokes,
  par,
} = {}) {
  if (
    !isValidGrossScore(teamGrossStrokes)
  ) {
    return null;
  }

  const gross = Number(teamGrossStrokes);

  return {
    teamGrossStrokes: gross,

    par: isValidPar(par)
      ? Number(par)
      : null,

    teamScoreToPar: isValidPar(par)
      ? gross - Number(par)
      : null,
  };
}


// ============================================================
// AMBROSE ROUND SCORING
// ============================================================

export function calculateAmbroseRound({
  teamGrossStrokes,
  teamHandicap,
} = {}) {
  const gross = toNumber(teamGrossStrokes);
  const handicap = toNumber(teamHandicap);

  if (
    gross === null ||
    !Number.isInteger(gross) ||
    gross < 1 ||
    handicap === null
  ) {
    return null;
  }

  return {
    teamGrossStrokes: gross,
    teamHandicap: handicap,
    teamNetStrokes: Number(
      (gross - handicap).toFixed(3)
    ),
  };
}

// ============================================================
// RELATIVE MATCH PLAY HANDICAPS
// ============================================================

export function calculateMatchPlayHandicaps({
  players = [],
} = {}) {
  if (
    !Array.isArray(players) ||
    ![2, 4].includes(players.length)
  ) {
    return null;
  }

  const handicaps = players.map(
    (player) => toNumber(player?.playing_handicap)
  );

  const playerNumbers = players.map(
    (player) => toNumber(player?.player_number)
  );

  if (
    handicaps.some(
      (handicap) =>
        handicap === null ||
        !Number.isInteger(handicap)
    ) ||
    playerNumbers.some(
      (number) =>
        !Number.isInteger(number) ||
        number < 1 ||
        number > players.length
    ) ||
    new Set(playerNumbers).size !== players.length
  ) {
    return null;
  }

  const lowestHandicap = Math.min(...handicaps);

  return players.map((player, index) => ({
    player_number: playerNumbers[index],
    playing_handicap: handicaps[index],
    match_play_handicap:
      handicaps[index] - lowestHandicap,
  }));
}


// ============================================================
// BEST BALL HOLE SCORING
// ============================================================

export function calculateBestBallHole({
  players = [],
  useHandicap = false,
  holes = 18,
} = {}) {
  if (
    !Array.isArray(players) ||
    players.length < 1 ||
    players.length > 4 ||
    typeof useHandicap !== "boolean" ||
    ![9, 18].includes(Number(holes))
  ) {
    return null;
  }

  const results = [];
  const seenPlayers = new Set();

  for (const player of players) {
    const playerNumber = toNumber(
      player?.player_number
    );

    if (
      !Number.isInteger(playerNumber) ||
      playerNumber < 1 ||
      playerNumber > 4 ||
      seenPlayers.has(playerNumber)
    ) {
      return null;
    }

    seenPlayers.add(playerNumber);

    // A picked-up ball cannot contribute
    // an individual score.

    if (player.picked_up === true) {
      results.push({
        player_number: playerNumber,
        gross_strokes: null,
        net_strokes: null,
        counting_score: null,
        picked_up: true,
      });

      continue;
    }

    // Missing scores are not treated as zero
    // or automatically counted as picked up.

    if (!isValidGrossScore(player.gross_strokes)) {
      return null;
    }

    const gross = Number(player.gross_strokes);

    let handicapStrokes = 0;

    if (useHandicap) {
      handicapStrokes = getHandicapStrokes({
        playingHandicap: player.playing_handicap,
        strokeIndex: player.stroke_index,
        holes,
      });

      if (handicapStrokes === null) {
        return null;
      }
    }

    const net = gross - handicapStrokes;

    results.push({
      player_number: playerNumber,
      gross_strokes: gross,
      handicap_strokes: handicapStrokes,
      net_strokes: useHandicap ? net : null,
      counting_score: useHandicap ? net : gross,
      picked_up: false,
    });
  }

  const eligible = results.filter(
    (player) => player.counting_score !== null
  );

  if (eligible.length === 0) {
    return {
      team_score: null,
      counting_player_numbers: [],
      players: results,
      all_picked_up: true,
    };
  }

  const bestScore = Math.min(
    ...eligible.map(
      (player) => player.counting_score
    )
  );

  return {
    team_score: bestScore,

    counting_player_numbers: eligible
      .filter(
        (player) =>
          player.counting_score === bestScore
      )
      .map(
        (player) => player.player_number
      ),

    players: results,
    all_picked_up: false,
  };
}


// ============================================================
// SHAMBLE HOLE SCORING
// ============================================================

export function calculateShambleHole({
  players = [],
  selectedDrivePlayerNumber,
  useHandicap = false,
  holes = 18,
} = {}) {
  if (
    !Array.isArray(players) ||
    players.length < 2 ||
    players.length > 4
  ) {
    return null;
  }

  const selectedPlayer = toNumber(
    selectedDrivePlayerNumber
  );

  if (
    !Number.isInteger(selectedPlayer) ||
    !players.some(
      (player) =>
        Number(player?.player_number) === selectedPlayer
    )
  ) {
    return null;
  }

  const result = calculateBestBallHole({
    players,
    useHandicap,
    holes,
  });

  if (!result) {
    return null;
  }

  return {
    ...result,
    selected_drive_player_number: selectedPlayer,

    // Shamble scores are assisted scores.
    // They must not contribute to normal
    // individual scoring statistics or handicap.

    assisted_scoring: true,
    individual_stats_eligible: false,
    handicap_eligible: false,
  };
}


// ============================================================
// MATCH PLAY HOLE SCORING
// ============================================================

export function calculateMatchPlayHole({
  team1Score,
  team2Score,
  concededTo = null,
} = {}) {
  // A conceded hole does not require
  // fictional individual stroke scores.

  if (concededTo !== null) {
    if (![1, 2].includes(concededTo)) {
      return null;
    }

    return {
      winning_team: concededTo,
      halved: false,
      conceded: true,
      team1_score: null,
      team2_score: null,
    };
  }

  const score1 = toNumber(team1Score);
  const score2 = toNumber(team2Score);

  if (
    score1 === null ||
    score2 === null ||
    !Number.isInteger(score1) ||
    !Number.isInteger(score2)
  ) {
    return null;
  }

  const winningTeam =
    score1 === score2
      ? null
      : score1 < score2
        ? 1
        : 2;

  return {
    winning_team: winningTeam,
    halved: winningTeam === null,
    conceded: false,
    team1_score: score1,
    team2_score: score2,
  };
}


// ============================================================
// MATCH PLAY ROUND STATUS
// ============================================================

export function calculateMatchPlayStatus({
  holeResults = [],
  holes = 18,
} = {}) {
  const totalHoles = Number(holes);

  if (
    ![9, 18].includes(totalHoles) ||
    !Array.isArray(holeResults) ||
    holeResults.length > totalHoles
  ) {
    return null;
  }

  let team1Wins = 0;
  let team2Wins = 0;
  let halvedHoles = 0;
  let holesPlayed = 0;

  for (const result of holeResults) {
    if (
      !result ||
      ![1, 2, null].includes(result.winning_team) ||
      result.halved !==
        (result.winning_team === null)
    ) {
      return null;
    }

    if (result.winning_team === 1) {
      team1Wins++;
    } else if (result.winning_team === 2) {
      team2Wins++;
    } else {
      halvedHoles++;
    }

    holesPlayed++;

    const lead = Math.abs(team1Wins - team2Wins);
    const remaining = totalHoles - holesPlayed;

    // A match finishes when the lead exceeds
    // the number of remaining holes.

    if (lead > remaining) {
      break;
    }
  }

  const difference = team1Wins - team2Wins;
  const lead = Math.abs(difference);
  const remaining = totalHoles - holesPlayed;

  const leadingTeam =
    difference === 0
      ? null
      : difference > 0
        ? 1
        : 2;

  const complete =
    remaining === 0 || lead > remaining;

  let status;

  if (complete) {
    if (lead === 0) {
      status = "All Square";
    } else if (remaining === 0) {
      status = `${lead} UP`;
    } else {
      status = `${lead} & ${remaining}`;
    }
  } else {
    status =
      lead === 0
        ? "All Square"
        : `${lead} UP`;
  }

  return {
    team1_holes_won: team1Wins,
    team2_holes_won: team2Wins,
    halved_holes: halvedHoles,
    holes_played: holesPlayed,
    holes_remaining: remaining,
    leading_team: leadingTeam,
    winning_team: complete ? leadingTeam : null,
    lead,
    complete,
    status,
  };
}

// ============================================================
// WOLF ROTATION
// ============================================================

export function getWolfPlayer({
  holeNumber,
  playerOrder = [1, 2, 3, 4],
  holes = 18,
} = {}) {
  const hole = toNumber(holeNumber);
  const totalHoles = Number(holes);

  if (
    ![9, 18].includes(totalHoles) ||
    !Number.isInteger(hole) ||
    hole < 1 ||
    hole > totalHoles ||
    !Array.isArray(playerOrder) ||
    playerOrder.length !== 4
  ) {
    return null;
  }

  const order = playerOrder.map(toNumber);

  if (
    order.some(
      (number) =>
        !Number.isInteger(number) ||
        number < 1 ||
        number > 4
    ) ||
    new Set(order).size !== 4
  ) {
    return null;
  }

  return order[(hole - 1) % 4];
}


// ============================================================
// WOLF HOLE SCORING
// ============================================================

export function calculateWolfHole({
  players = [],
  wolfPlayerNumber,
  partnerPlayerNumber = null,
  useHandicap = false,
  holes = 18,
} = {}) {
  if (
    !Array.isArray(players) ||
    players.length !== 4
  ) {
    return null;
  }

  const wolf = toNumber(wolfPlayerNumber);

  const loneWolf =
    partnerPlayerNumber === null;

  const partner = loneWolf
    ? null
    : toNumber(partnerPlayerNumber);

  if (
    !Number.isInteger(wolf) ||
    wolf < 1 ||
    wolf > 4 ||
    (
      !loneWolf &&
      (
        !Number.isInteger(partner) ||
        partner < 1 ||
        partner > 4 ||
        partner === wolf
      )
    )
  ) {
    return null;
  }

  const wolfTeamNumbers = loneWolf
    ? [wolf]
    : [wolf, partner];

  const opposingNumbers = [1, 2, 3, 4]
    .filter(
      (number) =>
        !wolfTeamNumbers.includes(number)
    );

  const wolfPlayers = players.filter(
    (player) =>
      wolfTeamNumbers.includes(
        Number(player?.player_number)
      )
  );

  const opposingPlayers = players.filter(
    (player) =>
      opposingNumbers.includes(
        Number(player?.player_number)
      )
  );

  if (
    wolfPlayers.length !== wolfTeamNumbers.length ||
    opposingPlayers.length !== opposingNumbers.length ||
    new Set(
      players.map(
        (player) => Number(player?.player_number)
      )
    ).size !== 4
  ) {
    return null;
  }

  const wolfResult = calculateBestBallHole({
    players: wolfPlayers,
    useHandicap,
    holes,
  });

  const opposingResult = calculateBestBallHole({
    players: opposingPlayers,
    useHandicap,
    holes,
  });

  if (!wolfResult || !opposingResult) {
    return null;
  }

  const wolfScore = wolfResult.team_score;
  const opposingScore = opposingResult.team_score;

  let winningSide = null;

  if (wolfScore === null && opposingScore === null) {
    // Both sides picked up: no points awarded.
    winningSide = null;
  } else if (wolfScore === null) {
    winningSide = "opponents";
  } else if (opposingScore === null) {
    winningSide = "wolf";
  } else if (wolfScore < opposingScore) {
    winningSide = "wolf";
  } else if (opposingScore < wolfScore) {
    winningSide = "opponents";
  }

  const playerPoints = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
  };

  if (winningSide === "wolf") {
    for (const number of wolfTeamNumbers) {
      playerPoints[number] = loneWolf ? 3 : 1;
    }
  }

  if (winningSide === "opponents") {
    for (const number of opposingNumbers) {
      playerPoints[number] = 1;
    }
  }

  return {
    wolf_player_number: wolf,
    partner_player_number: partner,
    lone_wolf: loneWolf,
    wolf_team: wolfTeamNumbers,
    opposing_team: opposingNumbers,
    wolf_score: wolfScore,
    opposing_score: opposingScore,
    winning_side: winningSide,
    tied: winningSide === null,
    player_points: playerPoints,
  };
}


// ============================================================
// VEGAS TEAM NUMBER
// ============================================================

export function calculateVegasTeamNumber({
  scores = [],
} = {}) {
  if (
    !Array.isArray(scores) ||
    scores.length !== 2
  ) {
    return null;
  }

  const values = scores.map(toNumber);

  if (
    values.some(
      (score) =>
        !Number.isSafeInteger(score)
    )
  ) {
    return null;
  }

  // Net scores below one count as one
  // for Vegas number calculation only.
  // Original individual scores remain unchanged.

  const adjusted = values.map(
    (score) => Math.max(1, score)
  );

  const low = Math.min(...adjusted);
  const high = Math.max(...adjusted);

  // If either score reaches double digits,
  // place the higher score first.

  const teamNumber = high >= 10
    ? Number(`${high}${low}`)
    : Number(`${low}${high}`);

  if (!Number.isSafeInteger(teamNumber)) {
    return null;
  }

  return {
    original_scores: values,
    adjusted_scores: adjusted,
    team_number: teamNumber,
  };
}


// ============================================================
// VEGAS HOLE SCORING
// ============================================================

export function calculateVegasHole({
  players = [],
  useHandicap = false,
  holes = 18,
} = {}) {
  if (
    !Array.isArray(players) ||
    players.length !== 4
  ) {
    return null;
  }

  const validation = validateGameTeams({
    format: GAME_FORMATS.VEGAS,
    playersCount: 4,
    players,
  });

  if (!validation.valid) {
    return null;
  }

  const team1Players = players.filter(
    (player) => Number(player.team_number) === 1
  );

  const team2Players = players.filter(
    (player) => Number(player.team_number) === 2
  );

  const team1 = calculateBestBallHole({
    players: team1Players,
    useHandicap,
    holes,
  });

  const team2 = calculateBestBallHole({
    players: team2Players,
    useHandicap,
    holes,
  });

  if (!team1 || !team2) {
    return null;
  }

  // Vegas requires a completed score
  // from every player.

  if (
    [...team1.players, ...team2.players].some(
      (player) => player.counting_score === null
    )
  ) {
    return null;
  }

  const number1 = calculateVegasTeamNumber({
    scores: team1.players.map(
      (player) => player.counting_score
    ),
  });

  const number2 = calculateVegasTeamNumber({
    scores: team2.players.map(
      (player) => player.counting_score
    ),
  });

  if (!number1 || !number2) {
    return null;
  }

  const score1 = number1.team_number;
  const score2 = number2.team_number;

  const difference = Math.abs(score1 - score2);

  const winningTeam =
    score1 === score2
      ? null
      : score1 < score2
        ? 1
        : 2;

  return {
    team1_number: score1,
    team2_number: score2,
    point_difference: difference,
    winning_team: winningTeam,
    tied: winningTeam === null,

    team_points: {
      1: winningTeam === 2 ? difference : 0,
      2: winningTeam === 1 ? difference : 0,
    },

    individual_players: [
      ...team1.players,
      ...team2.players,
    ],
  };
}

// ============================================================
// END OF GAME SCORING FOUNDATION
// ============================================================
