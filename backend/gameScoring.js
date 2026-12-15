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
// END OF GAME SCORING FOUNDATION
// ============================================================
