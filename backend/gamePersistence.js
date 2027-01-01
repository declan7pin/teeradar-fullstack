// backend/gamePersistence.js
// Game setup persistence only.
// No legacy strokes, putts or statistics.

import assert from "node:assert/strict";
import db from "./db.js";

import {
  GAME_RULES_VERSION,
  isValidGameFormat,
  validateStrokeIndexes,
} from "./gameScoring.js";

function persistedGameLayout(course) {

  const name = String(
    course.course_name || ""
  ).trim();

  const names = name.split("+")
    .map(part => part.trim())
    .filter(Boolean);

  if (
    Number(course.holes) !== 18 ||
    names.length === 2
  ) {
    return name || null;
  }

  const order =
    course.playing_order === "back_then_front"
      ? "Back 9 / Front 9"
      : "Front 9 / Back 9";

  return [name, order]
    .filter(Boolean)
    .join(" — ");
}

// ============================================================
// VALIDATE GAME CONFIGURATION
// ============================================================

function validatePersistableSetup(ownerId, preview) {

  if (
    !Number.isSafeInteger(ownerId) ||
    ownerId <= 0 ||
    preview?.ok !== true ||
    preview.preview_only !== true ||
    preview.setup_complete !== true ||
    preview.course_setup_complete !== true ||
    preview.rules_version !== GAME_RULES_VERSION
  ) {
    throw new Error(
      "A complete, server-validated game setup is required."
    );
  }

  const {
    game,
    players,
    course_snapshot: course
  } = preview;

  if (
    !isValidGameFormat(game?.format) ||
    game.format === "stroke_play" ||
    ![9, 18].includes(game.holes) ||
    typeof game.use_handicap !== "boolean" ||
    !Array.isArray(players) ||
    players.length !== game.players_count ||
    players.length < 1 ||
    players.length > 4 ||
    players[0]?.user_id !== ownerId
  ) {
    throw new Error(
      "Invalid game configuration."
    );
  }

  const expectedCourseHoles = Array.from(
  { length: game.holes },
  (_, i) => {

    if (
      game.holes === 18 &&
      game.playing_order === "back_then_front"
    ) {
      return ((i + 9) % 18) + 1;
    }

    return i + 1 + (
      game.holes === 9 &&
      game.nine_loop === "back"
        ? 9
        : 0
    );
  }
);

  function checkCourse(snapshot) {

    if (
      !snapshot ||
      snapshot.provider !== "golfapi" ||
      typeof snapshot.provider_course_id !== "string" ||
      !snapshot.provider_course_id ||
      snapshot.provider_course_id !== course?.provider_course_id ||
      snapshot.holes !== game.holes ||
      snapshot.nine_loop !== game.nine_loop ||
      (snapshot.playing_order ?? null) !==
  (course?.playing_order ?? null) ||

(snapshot.playing_order ?? null) !==
  (game.playing_order ?? null) ||
      !Array.isArray(snapshot.hole_data) ||

snapshot.hole_data.length !== game.holes ||

snapshot.hole_data.some((hole, i) =>
  Number(hole?.hole_number) !== i + 1 ||
  Number(hole?.course_hole_number) !==
    expectedCourseHoles[i]
) ||
      !Array.isArray(snapshot.pars) ||
      snapshot.pars.length !== game.holes ||
      snapshot.pars.some(
        par => !Number.isInteger(par) || par <= 0
      ) ||
      !validateStrokeIndexes(
        snapshot.stroke_indexes,
        game.holes
      )
    ) {
      throw new Error(
        "Invalid game course snapshot."
      );
    }

    if (
      game.use_handicap &&
      (
        snapshot.rating_available !== true ||
        !Number.isFinite(snapshot.slope_rating) ||
        snapshot.slope_rating <= 0 ||
        !Number.isFinite(snapshot.course_rating) ||
        snapshot.course_rating <= 0
      )
    ) {
      throw new Error(
        "A valid tee rating is required for handicap games."
      );
    }

  }

  checkCourse(course);

  for (const [index, player] of players.entries()) {

    if (
      player.player_number !== index + 1 ||
      typeof player.player_name !== "string" ||
      !player.player_name.trim() ||
      !["teeradar", "manual", "none"].includes(
        player.handicap_source
      )
    ) {
      throw new Error(
        "Invalid game player snapshot."
      );
    }

    checkCourse(player.course_snapshot);

    if (
      game.use_handicap &&
      (
        !Number.isFinite(player.handicap_snapshot) ||
        !Number.isInteger(player.playing_handicap) ||
        player.handicap_source === "none"
      )
    ) {
      throw new Error(
        "Missing player handicap."
      );
    }

  }

}

// ============================================================
// BUILD GAME SETTINGS SNAPSHOT
// ============================================================

function gameSettings(preview) {

  return {
    game: preview.game,
    teams: preview.teams,
    course_source: preview.course_source,
  };

}

// ============================================================
// BUILD PLAYER SETTINGS SNAPSHOT
// ============================================================

function playerSettings(player) {

  return {

    is_guest:
      player.is_guest,

    tee_id:
      player.tee_id,

    tee_name:
      player.tee_name,

    rating_category:
      player.rating_category,

    course_snapshot:
      player.course_snapshot,

    handicap_calculation:
      player.handicap_calculation,

    handicap_status:
      player.handicap_status ?? null,

    match_play_handicap:
      player.match_play_handicap ?? null,

  };

}

// ============================================================
// SAVE GAME CONFIGURATION
// ============================================================
//
// Called inside a transaction for a newly created parent round.
//
// No UPSERT:
// An existing game configuration is never overwritten.
//
// ============================================================

export async function saveGameConfiguration({
  client,
  roundId,
  ownerId,
  preview,
}) {

  validatePersistableSetup(
    ownerId,
    preview
  );

  const {
    game,
    players,
    course_snapshot: course
  } = preview;

  // Confirm the parent round matches the game setup.

  const parent = await client.query(
    `
    SELECT id
    FROM rounds

    WHERE id = $1
      AND user_id = $2
      AND holes = $3
      AND provider_course_id = $4
      AND nine_loop IS NOT DISTINCT FROM $5::text
      AND finished_at IS NULL
      AND linked_master_round_id IS NULL

    FOR UPDATE
    `,
    [
      roundId,
      ownerId,
      game.holes,
      course.provider_course_id,
      course.nine_loop
    ]
  );

  if (parent.rows.length !== 1) {

    throw new Error(
      "Parent round does not match game setup."
    );

  }

  // ==========================================================
  // SAVE GAME
  // ==========================================================

  await client.query(
    `
    INSERT INTO round_games (
      round_id,
      game_format,
      rules_version,
      use_handicap,
      settings_json,
      course_snapshot
    )

    VALUES (
      $1,
      $2,
      $3,
      $4,
      $5::jsonb,
      $6::jsonb
    )
    `,
    [
      roundId,
      game.format,
      preview.rules_version,
      game.use_handicap,
      JSON.stringify(gameSettings(preview)),
      JSON.stringify(course),
    ]
  );

  // ==========================================================
  // SAVE PLAYERS
  // ==========================================================

  for (const player of players) {

    await client.query(
      `
      INSERT INTO round_game_players (
        round_id,
        player_number,
        user_id,
        player_name,
        handicap_snapshot,
        playing_handicap,
        handicap_source,
        team_number,
        settings_json
      )

      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        $6,
        $7,
        $8,
        $9::jsonb
      )
      `,
      [
        roundId,
        player.player_number,
        player.user_id,
        player.player_name,
        player.handicap_snapshot,
        player.playing_handicap,
        player.handicap_source,
        player.team_number,
        JSON.stringify(playerSettings(player)),
      ]
    );

  }

  // ==========================================================
  // INITIALISE EMPTY GAME HOLES
  // ==========================================================

  await client.query(
    `
    INSERT INTO round_game_holes (
      round_id,
      hole_number
    )

    SELECT
      $1,
      hole_number

    FROM generate_series(
      1,
      $2::integer
    ) AS g(hole_number)
    `,
    [
      roundId,
      game.holes
    ]
  );

}

// ============================================================
// TEST GAME PERSISTENCE
// ============================================================
//
// Render Shell only.
//
// No public HTTP endpoint.
// No permanent round creation.
// This function NEVER commits.
//
// ============================================================

export async function testGamePersistence({
  ownerId,
  preview
}) {

  validatePersistableSetup(
    ownerId,
    preview
  );

  const {
    game,
    players,
    course_snapshot: course
  } = preview;

  const client = await db.connect();

  let transactionOpen = false;
  let discardClient;

  try {

    await client.query("BEGIN");

    transactionOpen = true;

    // ========================================================
    // TEMPORARY PARENT ROUND
    // ========================================================

    const {
      rows: [round]
    } = await client.query(
      `
      INSERT INTO rounds (
        user_id,
        course,
        layout,
        holes,
        par_mode,
        nine_loop,
        players_count,
        player_names,
        player_user_ids,
        provider_course_id
      )

      VALUES (
        $1,
        $2,
        $3,
        $4,
        'PUBLISHED',
        $5,
        $6,
        $7::jsonb,
        $8::jsonb,
        $9
      )

      RETURNING id
      `,
      [
        ownerId,

        course.club_name ||
course.course_name,

persistedGameLayout(course),

game.holes,

        course.nine_loop,

        players.length,

        JSON.stringify(
          players.map(p => p.player_name)
        ),

        JSON.stringify(
          players.map(p => p.user_id)
        ),

        course.provider_course_id,
      ]
    );

    // ========================================================
    // SAVE GAME CONFIGURATION
    // ========================================================

    await saveGameConfiguration({
      client,
      roundId: round.id,
      ownerId,
      preview,
    });

    // ========================================================
    // READ SAVED DATA BACK
    // ========================================================

    const saved = await client.query(
      `
      SELECT *
      FROM round_games
      WHERE round_id = $1
      `,
      [round.id]
    );

    const savedPlayers = await client.query(
      `
      SELECT *
      FROM round_game_players
      WHERE round_id = $1
      ORDER BY player_number
      `,
      [round.id]
    );

    const savedHoles = await client.query(
      `
      SELECT *
      FROM round_game_holes
      WHERE round_id = $1
      ORDER BY hole_number
      `,
      [round.id]
    );

    // ========================================================
    // VERIFY GAME
    // ========================================================

    assert.equal(
      saved.rows.length,
      1
    );

    const row = saved.rows[0];

    assert.equal(
      row.game_format,
      game.format
    );

    assert.equal(
      row.rules_version,
      preview.rules_version
    );

    assert.equal(
      row.use_handicap,
      game.use_handicap
    );

    assert.deepEqual(
      row.course_snapshot,
      course
    );

    assert.deepEqual(
      row.settings_json,
      gameSettings(preview)
    );

    // ========================================================
    // VERIFY PLAYERS
    // ========================================================

    assert.equal(
      savedPlayers.rows.length,
      players.length
    );

    players.forEach((player, i) => {

      const actual =
        savedPlayers.rows[i];

      assert.equal(
        actual.player_number,
        player.player_number
      );

      assert.equal(
        actual.user_id,
        player.user_id
      );

      assert.equal(
        actual.player_name,
        player.player_name
      );

      assert.equal(
        actual.handicap_snapshot === null
          ? null
          : Number(actual.handicap_snapshot),

        player.handicap_snapshot
      );

      assert.equal(
        actual.playing_handicap,
        player.playing_handicap
      );

      assert.equal(
        actual.handicap_source,
        player.handicap_source
      );

      assert.equal(
        actual.team_number,
        player.team_number
      );

      assert.deepEqual(
        actual.settings_json,
        playerSettings(player)
      );

    });

    // ========================================================
    // VERIFY EMPTY GAME HOLES
    // ========================================================

    assert.equal(
      savedHoles.rows.length,
      game.holes
    );

    savedHoles.rows.forEach((hole, i) => {

      assert.equal(
        hole.hole_number,
        i + 1
      );

      assert.deepEqual(
        hole.team_scores,
        {}
      );

      assert.deepEqual(
        hole.player_game_data,
        {}
      );

      assert.deepEqual(
        hole.hole_game_data,
        {}
      );

    });

    // ========================================================
    // ROLLBACK — NEVER COMMIT
    // ========================================================

    await client.query("ROLLBACK");

    transactionOpen = false;

    // ========================================================
    // CONFIRM NO TEMPORARY RECORDS REMAIN
    // ========================================================

    const {
      rows: [remaining]
    } = await client.query(
      `
      SELECT

        (
          SELECT count(*)::int
          FROM rounds
          WHERE id = $1
        ) AS rounds,

        (
          SELECT count(*)::int
          FROM round_games
          WHERE round_id = $1
        ) AS games,

        (
          SELECT count(*)::int
          FROM round_game_players
          WHERE round_id = $1
        ) AS players,

        (
          SELECT count(*)::int
          FROM round_game_holes
          WHERE round_id = $1
        ) AS holes
      `,
      [round.id]
    );

    assert.deepEqual(
      remaining,
      {
        rounds: 0,
        games: 0,
        players: 0,
        holes: 0
      }
    );

    return {

      ok: true,

      test_only: true,

      rolled_back: true,

      temporary_round_id:
        round.id,

      game_format:
        game.format,

      holes_verified:
        savedHoles.rows.length,

      players_verified:
        savedPlayers.rows.length,

      course_id:
        course.provider_course_id,

      nine_loop:
        course.nine_loop,

      remaining,

    };

  } finally {

    try {

      if (transactionOpen) {

        await client.query(
          "ROLLBACK"
        );

      }

    } catch (err) {

      discardClient = err;

      throw err;

    } finally {

      client.release(
        discardClient
      );

    }

  }

}

// Creates a game round and its configuration atomically.
// Internal use only until the dedicated game routes are ready.
export async function createGameRound({
  ownerId,
  preview,
  state = null,
}) {
  validatePersistableSetup(ownerId, preview);

  const { game, players, course_snapshot: course } = preview;

  const courseName = String(
    course.club_name || course.course_name || ""
  ).trim();

  if (!courseName) {
    throw new Error("Missing game course name.");
  }

  const stateCode =
    typeof state === "string"
      ? state.trim().toUpperCase() || null
      : null;

  const client = await db.connect();

  let transactionOpen = false;
  let discardClient;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const { rows: [round] } = await client.query(
            `INSERT INTO rounds
         (user_id, course, layout, state, holes, par_mode,
          nine_loop, players_count, player_names,
          player_user_ids, provider_course_id, started_at)
       VALUES ($1, $2, $3, $4, $5, 'PUBLISHED',
               $6, $7, $8::jsonb, $9::jsonb, $10, NOW())
       RETURNING id`,
      [
        ownerId,
        courseName,
        persistedGameLayout(course),
        stateCode,
        game.holes,
        course.nine_loop,
        players.length,
        JSON.stringify(players.map(p => p.player_name)),
        JSON.stringify(players.map(p => p.user_id)),
        course.provider_course_id,
      ]
    );

    await saveGameConfiguration({
      client,
      roundId: round.id,
      ownerId,
      preview,
    });

    await client.query("COMMIT");
    transactionOpen = false;

    return {
      ok: true,
      round_id: round.id,
      game_format: game.format,
      holes: game.holes,
      players_count: players.length,
      course_id: course.provider_course_id,
      nine_loop: course.nine_loop,
    };

  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        discardClient = rollbackError;
      }
    }

    throw error;

  } finally {
    client.release(discardClient);
  }
}
