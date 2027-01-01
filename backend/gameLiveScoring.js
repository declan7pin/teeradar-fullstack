// backend/gameLiveScoring.js

import {
  GAME_RULES_VERSION,
  validateGameTeams,
  calculateIndividualHole,
  calculateScrambleHole,
  calculateAmbroseRound,
  calculateBestBallHole,
  calculateShambleHole,
  calculateMatchPlayHole,
  calculateMatchPlayStatus,
  getWolfPlayer,
  calculateWolfHole,
  calculateVegasHole
} from "./gameScoring.js";

class GameInputError extends Error {}

function requireGame(condition, message) {
  if (!condition) {
    throw new GameInputError(message);
  }
}

function scoreEntries(entries, expected, key, allowPickup) {
  requireGame(
    Array.isArray(entries) &&
    entries.length === expected.length,
    "Enter scores for every required player or team."
  );

  const result = {};

  for (const entry of entries) {
    requireGame(
      entry && typeof entry === "object",
      "Invalid score entry."
    );

    const id = entry[key];

    requireGame(
      expected.includes(id) &&
      !Object.hasOwn(result, id),
      "Invalid or duplicate player/team number."
    );

    requireGame(
      entry.picked_up === undefined ||
      typeof entry.picked_up === "boolean",
      "Invalid picked-up value."
    );

    const pickedUp = entry.picked_up === true;
    const strokes = entry.strokes ?? null;
    const putts = entry.putts ?? null;

    if (pickedUp) {
      requireGame(
        allowPickup &&
        strokes === null &&
        putts === null,
        "Picked-up holes must not contain strokes or putts."
      );

    } else {
      requireGame(
        Number.isInteger(strokes) &&
        strokes >= 1 &&
        strokes <= 99,
        "Strokes must be a whole number from 1 to 99."
      );

      requireGame(
        putts === null ||
        (
          Number.isInteger(putts) &&
          putts >= 0 &&
          putts <= strokes
        ),
        "Putts must be between zero and the gross score."
      );
    }

    result[id] = {
      gross_strokes: strokes,
      putts,
      picked_up: pickedUp
    };
  }

  return result;
}

// ============================================================
// CALCULATE GAME HOLE
// ============================================================

// No client handicap, par, index, points or result is trusted.

export function calculateGameHole({
  game,
  players,
  holeNumber,
  input
}) {
  const format = game.game_format;
  const holes = game.holes;
  const useHandicap = game.use_handicap;

  requireGame(
    game.rules_version === GAME_RULES_VERSION &&
    [9, 18].includes(holes) &&
    typeof useHandicap === "boolean",
    "Unsupported saved game configuration."
  );

  requireGame(
    Number.isInteger(holeNumber) &&
    holeNumber >= 1 &&
    holeNumber <= holes,
    "Invalid game hole."
  );

  requireGame(
    input &&
    typeof input === "object" &&
    !Array.isArray(input),
    "Invalid hole submission."
  );

  requireGame(
    format !== "stroke_play",
    "Use the existing Stroke Play scorecard."
  );

  const validation = validateGameTeams({
    format,
    playersCount: players.length,
    players
  });

  requireGame(
    validation.valid,
    "Invalid saved team configuration."
  );

  const teams = validation.teams;

  const teamNumbers = teams.map(
    t => t.team_number
  );

  const playerNumbers = players.map(
    p => p.player_number
  );

  const playerData = {};
  const teamData = {};
  let result = null;

  // ==========================================================
  // SCRAMBLE AND AMBROSE
  // ==========================================================

  if (format === "scramble" || format === "ambrose") {
    requireGame(
      input.player_scores === undefined,
      "Enter team scores, not individual scores, for this game."
    );

    const entries = scoreEntries(
      input.team_scores,
      teamNumbers,
      "team_number",
      false
    );

    for (const team of teams) {
      const n = team.team_number;
      const entry = entries[n];

      const score = calculateScrambleHole({
        teamGrossStrokes: entry.gross_strokes,
        par: game.course_snapshot.pars[holeNumber - 1]
      });

      requireGame(score, "Invalid team score.");

            teamData[n] = {
        ...entry,
        score: score.teamGrossStrokes,
        score_to_par: score.teamScoreToPar
      };

      if (format === "ambrose") {
        const submitted = input.team_scores.find(
          t => t.team_number === n
        );

        if (Object.hasOwn(submitted, "selected_shots")) {
          const shots = submitted.selected_shots;

          const members = players
            .filter(p => p.team_number === n)
            .map(p => p.player_number);

          requireGame(
            Array.isArray(shots) &&
              shots.length <= entry.gross_strokes &&
              shots.every(
                p => p === null || members.includes(p)
              ),
            "Selected shots must belong to this team and cannot exceed its strokes."
          );

          teamData[n].selected_shots = shots.slice();
        }
      }
    }

  // ==========================================================
  // MATCH PLAY CONCESSION
  // ==========================================================

  } else if (
    format === "match_play" &&
    input.conceded_to != null
  ) {
    requireGame(
      input.player_scores === undefined &&
      input.team_scores === undefined,
      "A conceded hole should not contain invented scores."
    );

    result = calculateMatchPlayHole({
      concededTo: input.conceded_to
    });

    requireGame(
      result,
      "Choose Team 1 or Team 2 for the conceded hole."
    );

  // ==========================================================
  // INDIVIDUAL AND TEAM INDIVIDUAL-SCORE GAMES
  // ==========================================================

  } else {
    requireGame(
      input.team_scores === undefined,
      "Enter individual player scores for this game."
    );

    const allowPickup =
      !["net_stroke_play", "vegas"].includes(format);

    const entries = scoreEntries(
      input.player_scores,
      playerNumbers,
      "player_number",
      allowPickup
    );

    const holePlayers = players.map(p => {
      const snapshot =
        p.settings_json?.course_snapshot;

      const par =
        snapshot?.pars?.[holeNumber - 1];

      const index =
        snapshot?.stroke_indexes?.[holeNumber - 1];

      requireGame(
        Number.isInteger(par) &&
        Number.isInteger(index),
        "Missing saved par or stroke index."
      );

      const handicap =
        format === "match_play"
          ? p.settings_json.match_play_handicap
          : p.playing_handicap;

      requireGame(
        !useHandicap || Number.isInteger(handicap),
        "Missing saved playing handicap."
      );

      return {
        player_number: p.player_number,
        team_number: p.team_number,
        playing_handicap: handicap,
        stroke_index: index,
        par,
        ...entries[p.player_number]
      };
    });

    for (const p of holePlayers) {
      const n = p.player_number;

      // STABLEFORD AND NET STROKE PLAY

      if (
        format === "stableford" ||
        format === "net_stroke_play"
      ) {
        const score = calculateIndividualHole({
          format,
          grossStrokes: p.gross_strokes,
          par: p.par,
          playingHandicap: p.playing_handicap,
          strokeIndex: p.stroke_index,
          holes,
          pickedUp: p.picked_up
        });

        requireGame(
          score,
          "Invalid individual score."
        );

        playerData[n] = {
          ...entries[n],
          par: p.par,
          stroke_index: p.stroke_index,
          handicap_strokes: score.handicapStrokes,
          net_strokes: score.netStrokes,

          ...(format === "stableford"
            ? { points: score.points }
            : { score: score.netStrokes })
        };

      } else {
        const single = calculateBestBallHole({
          players: [p],
          useHandicap,
          holes
        });

        requireGame(
          single,
          "Invalid individual game score."
        );

        playerData[n] = {
          ...entries[n],
          par: p.par,
          stroke_index: p.stroke_index,
          ...single.players[0]
        };
      }
    }

    // ========================================================
    // BEST BALL, SHAMBLE AND MATCH PLAY
    // ========================================================

    if (
      ["best_ball", "shamble", "match_play"]
        .includes(format)
    ) {
      for (const team of teams) {
        const n = team.team_number;

        const members = holePlayers.filter(
          p => p.team_number === n
        );

        const score =
          format === "shamble"
            ? calculateShambleHole({
                players: members,
                selectedDrivePlayerNumber:
                  input.selected_drives?.[n],
                useHandicap,
                holes
              })
            : calculateBestBallHole({
                players: members,
                useHandicap,
                holes
              });

        requireGame(
          score,
          "Invalid team score or selected drive."
        );

        teamData[n] = {
          score: score.team_score,
          counting_player_numbers:
            score.counting_player_numbers,
          all_picked_up: score.all_picked_up,

          ...(format === "shamble" ? {
            selected_drive_player_number:
              score.selected_drive_player_number,
            assisted_scoring: true
          } : {})
        };
      }

      if (format === "match_play") {
        result = calculateMatchPlayHole({
          team1Score: teamData[1]?.score,
          team2Score: teamData[2]?.score
        });

        requireGame(
          result,
          "Match Play needs a counting score on both teams or an explicit concession."
        );
      }
    }

    // ========================================================
    // WOLF
    // ========================================================

    if (format === "wolf") {
      requireGame(
        Object.hasOwn(input, "partner_player_number"),
        "Choose a Wolf partner or explicitly select Lone Wolf."
      );

      const wolf = getWolfPlayer({
        holeNumber,
        holes
      });

      result = calculateWolfHole({
        players: holePlayers,
        wolfPlayerNumber: wolf,
        partnerPlayerNumber:
          input.partner_player_number,
        useHandicap,
        holes
      });

      requireGame(
        result,
        "Invalid Wolf partnership or scores."
      );

      for (const p of holePlayers) {
        playerData[p.player_number].points =
          result.player_points[p.player_number];
      }
    }

    // ========================================================
    // VEGAS
    // ========================================================

    if (format === "vegas") {
      result = calculateVegasHole({
        players: holePlayers,
        useHandicap,
        holes
      });

      requireGame(
        result,
        "Vegas needs a valid score from every player."
      );

      for (const n of teamNumbers) {
        teamData[n] = {
          score: result.team_points[n],

          vegas_number:
            n === 1
              ? result.team1_number
              : result.team2_number
        };
      }
    }
  }

  return {
    player_game_data: playerData,

    team_scores: teamData,

    hole_game_data: {
      complete: true,
      result,
      rules_version: GAME_RULES_VERSION
    }
  };
}

// ============================================================
// GAME ROUND SUMMARY
// ============================================================

// Round totals from saved game holes, never from round_holes.

export function summariseGameRound(
  game,
  players,
  savedHoles
) {
  const format = game.game_format;

  const scored = savedHoles
    .filter(h => h.hole_game_data?.complete === true)
    .sort((a, b) => a.hole_number - b.hole_number);

  const summary = {
    holes_played: scored.length,
    holes_total: game.holes,
    complete: scored.length === game.holes,
    players: {},
    teams: {}
  };

  for (const p of players) {
    const entries = scored
      .map(h => h.player_game_data?.[p.player_number])
      .filter(Boolean);

    const gross = entries.filter(
      x => Number.isInteger(x.gross_strokes)
    );

    const net = entries.filter(
      x => Number.isInteger(x.net_strokes)
    );

    summary.players[p.player_number] = {
      gross_strokes: gross.length
        ? gross.reduce(
            (sum, x) => sum + x.gross_strokes,
            0
          )
        : null,

      gross_scored_holes: gross.length,

      net_strokes: net.length
        ? net.reduce(
            (sum, x) => sum + x.net_strokes,
            0
          )
        : null,

      net_scored_holes: net.length,

      picked_up_holes:
        entries.filter(x => x.picked_up).length,

      ...(format === "stableford" ||
          format === "wolf" ? {

        points: entries.reduce(
          (sum, x) => sum + (x.points ?? 0),
          0
        )

      } : {})
    };
  }

  for (const team of game.settings_json?.teams || []) {
    const n = team.team_number;

    const entries = scored.map(
      h => h.team_scores?.[n]
    );

    const valid = entries.filter(
      x => Number.isFinite(x?.score)
    );

    const total = valid.reduce(
      (sum, x) => sum + x.score,
      0
    );

    if (format === "match_play") continue;

    summary.teams[n] = {
      score:
        scored.length === 0 ||
        valid.length !== scored.length
          ? null
          : total,

      counting_holes: valid.length
    };

    // Ambrose handicap is deducted once from
    // the completed team round, not every hole.

    if (format === "ambrose") {
      const gross = summary.teams[n].score;

      const net =
        summary.complete && gross !== null
          ? calculateAmbroseRound({
              teamGrossStrokes: gross,
              teamHandicap: team.team_handicap
            })
          : null;

            const contributions = {};

      for (
        const p of players.filter(
          p => p.team_number === n
        )
      ) {
        contributions[p.player_number] = 0;
      }

      let selected = 0;

      for (const entry of entries) {
        if (
          !Array.isArray(entry?.selected_shots)
        ) continue;

        for (
          const playerNumber of entry.selected_shots
        ) {
          if (
            playerNumber !== null &&
            Object.hasOwn(
              contributions,
              playerNumber
            )
          ) {
            contributions[playerNumber]++;
            selected++;
          }
        }
      }

      summary.teams[n] = {
        gross_strokes: gross,
        team_handicap: team.team_handicap,
        net_strokes: net?.teamNetStrokes ?? null,
        counting_holes: valid.length,

        selected_shots_recorded: selected,

        unrecorded_strokes:
          gross === null
            ? 0
            : gross - selected,

        shot_contributions: contributions
      };
    }
  }

  // MATCH PLAY STATUS

  if (format === "match_play") {
    requireGame(
      scored.every(
        (h, i) => h.hole_number === i + 1
      ),
      "Match Play holes must be scored in order."
    );

    const status = calculateMatchPlayStatus({
      holeResults: scored.map(
        h => h.hole_game_data.result
      ),

      holes: game.holes
    });

    requireGame(
      status &&
      status.holes_played === scored.length,
      "The match has already been decided before the last submitted hole."
    );

    summary.match = status;
    summary.complete = status.complete;
  }

  return summary;
}

// ============================================================
// WATCH SCORE PATCHES
// ============================================================

export function calculateWatchGameHole({
  game,
  players,
  previous,
  holeNumber,
  input,
  player
}) {
  const format = game.game_format;

  const teamOnly = [
    "scramble",
    "ambrose"
  ].includes(format);

  requireGame(
    game.rules_version === GAME_RULES_VERSION &&
    [9, 18].includes(game.holes) &&
    holeNumber >= 1 &&
    holeNumber <= game.holes &&
    previous &&
    player &&
    input &&
    input.player_number === player.player_number,
    "Invalid Watch game, hole or player."
  );

  const validation = validateGameTeams({
    format,
    playersCount: players.length,
    players
  });

  requireGame(
    validation.valid,
    "Invalid saved teams."
  );

  const slot = teamOnly
    ? player.team_number
    : player.player_number;

  const expected = teamOnly
    ? validation.teams.map(t => t.team_number)
    : players.map(p => p.player_number);

  requireGame(
    expected.includes(slot),
    "Invalid Watch score slot."
  );

  const playerData = {
    ...previous.player_game_data
  };

  const teamData = {
    ...previous.team_scores
  };

  const data = teamOnly
    ? teamData
    : playerData;

  const old = data[slot] || {};

  requireGame(
    !old.picked_up &&
    !previous.hole_game_data?.result?.conceded,
    "Edit picked-up or conceded holes on the phone."
  );

  const hasStrokes =
    Object.hasOwn(input, "strokes");

  const hasPutts =
    Object.hasOwn(input, "putts");

  requireGame(
    (hasStrokes || hasPutts) &&
    (!hasStrokes || (
      Number.isInteger(input.strokes) &&
      input.strokes >= 1 &&
      input.strokes <= 30
    )) &&
    (!hasPutts || (
      Number.isInteger(input.putts) &&
      input.putts >= 0 &&
      input.putts <= 20
    )),
    "Invalid Watch score."
  );

  const strokes = hasStrokes
    ? input.strokes
    : old.gross_strokes ?? null;

  const putts = hasPutts
    ? input.putts
    : old.putts ?? null;

  requireGame(
    strokes === null ||
    putts === null ||
    putts <= strokes,
    "Putts cannot exceed strokes."
  );

  requireGame(
    strokes === null ||
    !Array.isArray(old.selected_shots) ||
    old.selected_shots.length <= strokes,
    "Correct selected shots on the phone first."
  );

  data[slot] = {
    gross_strokes: strokes,
    putts,
    picked_up: false,

    ...(Array.isArray(old.selected_shots)
      ? {
          selected_shots: old.selected_shots
        }
      : {})
  };

  // Preserve phone-side selections after Watch saves.

  const choiceRevision =
    previous.hole_game_data?.choice_revision ??
    (
      previous.updated_at
        ? new Date(previous.updated_at).toISOString()
        : ""
    );

  const wasComplete =
    previous.hole_game_data?.complete === true;

  const allEntered = expected.every(n =>
    data[n]?.picked_up === true ||
    Number.isInteger(data[n]?.gross_strokes)
  );

  // These modes need phone-side decisions or
  // confirmation before completing a new hole.

  const needsPhone = [
    "wolf",
    "ambrose",
    "shamble",
    "match_play"
  ].includes(format);

  if (
    wasComplete ||
    (allEntered && !needsPhone)
  ) {

    const key = teamOnly
      ? "team_number"
      : "player_number";

    const entries = expected.map(n => {
      const entry = data[n];

      return {
        [key]: n,
        strokes: entry?.gross_strokes ?? null,
        putts: entry?.putts ?? null,
        picked_up: entry?.picked_up === true,

        ...(Array.isArray(entry?.selected_shots)
          ? {
              selected_shots: entry.selected_shots
            }
          : {})
      };
    });

    const body = teamOnly
      ? { team_scores: entries }
      : { player_scores: entries };

    if (format === "wolf") {
      body.partner_player_number =
        previous.hole_game_data.result
          .partner_player_number;
    }

    if (format === "shamble") {
      body.selected_drives = Object.fromEntries(
        validation.teams.map(t => [
          t.team_number,
          previous.team_scores[t.team_number]
            ?.selected_drive_player_number
        ])
      );
    }

    const calculated = calculateGameHole({
      game,
      players,
      holeNumber,
      input: body
    });

    calculated.hole_game_data.choice_revision =
      choiceRevision;

    return calculated;
  }

  // Save scores without inventing missing scores
  // or prematurely completing the hole.

  return {
    player_game_data: playerData,

    team_scores: teamData,

    hole_game_data: {
      ...previous.hole_game_data,
      complete: false,
      result: null,
      watch_draft: true,
      choice_revision: choiceRevision,
      rules_version: GAME_RULES_VERSION
    }
  };
}

// ============================================================
// BUILD WATCH SCORE RESPONSE
// ============================================================

function buildWatchPlayerScores(
  game,
  player,
  allHoles
) {

  const teamOnly = [
    "scramble",
    "ambrose"
  ].includes(game.game_format);

  const snapshot = teamOnly
    ? game.course_snapshot
    : player.settings_json?.course_snapshot;

  const holeScores = {};

  let totalScoreToPar = 0;
  let holesWithStrokes = 0;

  for (const h of allHoles) {

    const n = h.hole_number;

    const par =
      snapshot?.pars?.[n - 1] ?? 4;

    const score = teamOnly
      ? h.team_scores?.[player.team_number]
      : h.player_game_data?.[player.player_number];

    const strokes = score?.gross_strokes;
    const putts = score?.putts;

    const saved = Number.isInteger(strokes);

    if (saved) {
      totalScoreToPar += strokes - par;
      holesWithStrokes++;
    }

    holeScores[n] = {
      hole: n,
      par,

      holeScore: saved
        ? strokes
        : par,

      hasSavedStrokes: saved,

      ...(saved ? { strokes } : {}),

      ...(Number.isInteger(putts)
        ? { putts }
        : {})
    };
  }

  return {
    playerNumber: player.player_number,
    totalScoreToPar,
    holesWithStrokes,
    holeScores
  };
}

// ============================================================
// SAVE GAME HOLE
// ============================================================

// The existing game router supplies authentication
// and its test-user gate.

export function createGameHoleHandler(
  db,
  { watch = false } = {}
) {
  return async (req, res) => {
    const ownerId = Number(req.user?.id);
    const roundId = Number(req.params.roundId);
    const holeNumber = Number(req.params.holeNumber);

    if (
      !Number.isSafeInteger(ownerId) ||
      ownerId <= 0
    ) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised"
      });
    }

    if (
      !Number.isInteger(roundId) ||
      roundId < 1 ||
      roundId > 2147483647 ||
      !Number.isInteger(holeNumber) ||
      holeNumber < 1 ||
      holeNumber > 18
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_round_or_hole"
      });
    }

    let client;
    let transactionOpen = false;
    let discardClient;

    try {
      client = await db.connect();

      await client.query("BEGIN");
      transactionOpen = true;

      const { rows: [game] } = await client.query(
        `SELECT
           r.holes,
           r.finished_at,
           g.game_format,
           g.rules_version,
           g.use_handicap,
           g.course_snapshot,
           g.settings_json
         FROM rounds r
         JOIN round_games g ON g.round_id = r.id
         WHERE r.id = $1
           AND r.user_id = $2
           AND r.linked_master_round_id IS NULL
           AND g.game_format <> 'stroke_play'
         FOR UPDATE OF r, g`,
        [roundId, ownerId]
      );

      if (!game) {
        await client.query("ROLLBACK");

        transactionOpen = false;

        return res.status(404).json({
          ok: false,
          error: "game_round_not_found"
        });
      }

      requireGame(
        !game.finished_at,
        "This game is finished."
      );

      const { rows: players } = await client.query(
        `SELECT *
         FROM round_game_players
         WHERE round_id = $1
         ORDER BY player_number`,
        [roundId]
      );

            let input = req.body;

      // Protect against overwriting a newer Watch score.

if (
  !watch &&
  input &&
  Object.hasOwn(input, "expected_revision")
) {

  const { rows: [revisionRow] } =
    await client.query(
      `SELECT updated_at
       FROM round_game_holes
       WHERE round_id = $1
         AND hole_number = $2`,
      [roundId, holeNumber]
    );

  const currentRevision =
    revisionRow?.updated_at
      ? new Date(revisionRow.updated_at).toISOString()
      : "";

  if (input.expected_revision !== currentRevision) {

    await client.query("ROLLBACK");

    transactionOpen = false;

    return res.status(409).json({
      ok: false,
      error: "Hole scores have changed on another device."
    });
  }
}

      // Preserve existing Ambrose shot selections
      // when older clients edit a hole score.

      if (
        game.game_format === "ambrose" &&
        Array.isArray(input?.team_scores)
      ) {
        const { rows: [previous] } =
          await client.query(
            `SELECT team_scores
             FROM round_game_holes
             WHERE round_id = $1
               AND hole_number = $2`,
            [roundId, holeNumber]
          );

        input = {
          ...input,

          team_scores: input.team_scores.map(t => {
            if (
              !t ||
              typeof t !== "object" ||
              Object.hasOwn(t, "selected_shots")
            ) return t;

            const savedShots =
              previous?.team_scores?.[t.team_number]
                ?.selected_shots;

            return Array.isArray(savedShots)
              ? {
                  ...t,
                  selected_shots: savedShots
                }
              : t;
          })
        };
      }

      let watchPlayer = null;
let calculated;

if (!watch && input?.clear_hole === true) {

  requireGame(
    Object.hasOwn(input, "expected_revision") &&
      typeof input.expected_revision === "string" &&
      Object.keys(input).every(key =>
        ["clear_hole", "expected_revision"].includes(key)
      ),
    "Invalid clear-hole request."
  );

  requireGame(
    holeNumber <= Number(game.holes),
    "Invalid game hole."
  );

  // Match Play must retain its sequential scoring order.
  if (game.game_format === "match_play") {
    const { rows: later } = await client.query(
      `SELECT 1
       FROM round_game_holes
       WHERE round_id = $1
         AND hole_number > $2
         AND hole_game_data->>'complete' = 'true'
       LIMIT 1`,
      [roundId, holeNumber]
    );

    requireGame(
      later.length === 0,
      "Clear later Match Play scores first."
    );
  }

  calculated = {
    player_game_data: {},
    team_scores: {},
    hole_game_data: {
      complete: false,
      result: null,
      rules_version: GAME_RULES_VERSION
    }
  };

} else if (watch) {

  watchPlayer = players.find(
    p => Number(p.user_id) === ownerId
  );

  const { rows: [previous] } =
    await client.query(
      `SELECT *
       FROM round_game_holes
       WHERE round_id = $1
         AND hole_number = $2`,
      [roundId, holeNumber]
    );

  calculated = calculateWatchGameHole({
    game,
    players,
    previous,
    holeNumber,
    input: req.body,
    player: watchPlayer
  });

} else {

  calculated = calculateGameHole({
    game,
    players,
    holeNumber,
    input
  });

}

      const { rows: [saved] } = await client.query(
        `UPDATE round_game_holes
         SET
           player_game_data = $3::jsonb,
           team_scores = $4::jsonb,
           hole_game_data = $5::jsonb,
           updated_at = GREATEST(
  clock_timestamp(),
  COALESCE(
    (
      SELECT MAX(gh.updated_at)
        + INTERVAL '1 millisecond'
      FROM round_game_holes gh
      WHERE gh.round_id = $1
    ),
    clock_timestamp()
  )
)
         WHERE round_id = $1
           AND hole_number = $2
         RETURNING *`,
        [
          roundId,
          holeNumber,
          JSON.stringify(calculated.player_game_data),
          JSON.stringify(calculated.team_scores),
          JSON.stringify(calculated.hole_game_data)
        ]
      );

      if (!saved) {
        throw new Error("Missing game hole row.");
      }

      const { rows: allHoles } = await client.query(
        `SELECT *
         FROM round_game_holes
         WHERE round_id = $1
         ORDER BY hole_number`,
        [roundId]
      );

      const summary = summariseGameRound(
        game,
        players,
        allHoles
      );

      const watchResult = watch
  ? {
      scoreSaved: true,

      scoreRefreshComplete: true,

      scoreRevision: Math.max(
        0,
        ...allHoles.map(
          h => new Date(h.updated_at).getTime() || 0
        )
      ),

      playerScores: buildWatchPlayerScores(
        game,
        watchPlayer,
        allHoles
      )
    }
  : {};

await client.query("COMMIT");

transactionOpen = false;

return res.json({
  ok: true,
  round_id: roundId,
  hole: saved,
  summary,
  ...watchResult
});

    } catch (err) {
      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");

        } catch (rollbackError) {
          discardClient = rollbackError;
        }
      }

      if (err instanceof GameInputError) {
        return res.status(400).json({
          ok: false,
          error: err.message
        });
      }

      console.error("SAVE GAME HOLE:", err);

      return res.status(500).json({
        ok: false,
        error: "game_hole_save_failed"
      });

    } finally {
      if (client) {
        client.release(discardClient);
      }
    }
  };
}
