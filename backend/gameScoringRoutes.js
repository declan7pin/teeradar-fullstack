// backend/gameScoringRoutes.js

import express from "express";
import db from "./db.js";
import {
  getFinishedIndividualGames
} from "./gameStats.js";
import { createGameRound } from "./gamePersistence.js";
import {
  createGameHoleHandler,
  summariseGameRound
} from "./gameLiveScoring.js";
import { requireAuth } from "./auth.js";

import {
  GAME_RULES_VERSION,
  getAvailableGameFormats,
  getGameDefinition,
  isValidGameFormat,
    validateGameSetup,
  normaliseHandicap,
  calculatePlayingHandicap,
  validateGameTeams,
  calculateAmbroseTeamHandicap,
  calculateMatchPlayHandicaps,
} from "./gameScoring.js";

import {
  getGameCourse,
  getGameCourseTees,
  buildGameCourseSnapshot,
  calculateGameCourseHandicap,
  getEligibleRoundLayouts,
} from "./gameCourseData.js";

const router = express.Router();

// ============================================================
// TEERADAR — INDEPENDENT GAME SCORING ROUTES
// ============================================================
//
// These routes do not modify:
// - Existing rounds
// - Existing strokes or putts
// - TeeRadar profile handicaps
// - Personal statistics
// - Shared scorecards
// - Apple Watch scoring
//
// ============================================================

// Keep new game formats disabled until testing is complete.

router.use(requireAuth);

router.use((req, res, next) => {
  if (process.env.GAME_FORMATS_ENABLED !== "true") {
    return res.status(404).json({
      ok: false,
      error: "game_formats_disabled",
    });
  }

  next();
});

// ============================================================
// VALIDATION HELPERS
// ============================================================

function validUserId(value) {
  if (
    value === null ||
    value === undefined ||
    !["number", "string"].includes(typeof value) ||
    String(value).trim() === ""
  ) {
    return false;
  }

  const id = Number(value);

  return (
    Number.isSafeInteger(id) &&
    id > 0 &&
    id <= 2147483647
  );
}

function validHandicap(value) {
  const handicap = normaliseHandicap(value);

  return (
    handicap !== null &&
    handicap >= -20 &&
    handicap <= 54
  );
}

function cleanPlayerName(value, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }

  return value.trim().slice(0, 100) || fallback;
}

// ============================================================
// RETRIEVE EXISTING TEERADAR HANDICAP
// ============================================================
//
// Only the authenticated user and their accepted friends
// can be retrieved.
//
// No handicap recalculation is performed.
// ============================================================

async function getRegisteredPlayer({
  requesterUserId,
  targetUserId,
}) {
  const { rows } = await db.query(
    `
    SELECT
      u.id,

      COALESCE(
        NULLIF(TRIM(u.display_name), ''),
        split_part(u.email, '@', 1)
      ) AS player_name,

      u.teeradar_handicap,

      u.teeradar_handicap_status,

      u.teeradar_handicap_rounds,

      u.teeradar_handicap_updated_at

    FROM users u

    WHERE u.id = $2

      AND (
        u.id = $1

        OR EXISTS (
          SELECT 1

          FROM user_friends uf

          WHERE uf.status = 'accepted'

            AND (
              (
                uf.requester_user_id = $1
                AND uf.addressee_user_id = $2
              )

              OR

              (
                uf.requester_user_id = $2
                AND uf.addressee_user_id = $1
              )
            )
        )
      )

      AND NOT EXISTS (
        SELECT 1
        FROM user_friends uf
        WHERE uf.status = 'blocked'
          AND (
            (
              uf.requester_user_id = $1
              AND uf.addressee_user_id = $2
            )
            OR
            (
              uf.requester_user_id = $2
              AND uf.addressee_user_id = $1
            )
          )
      )

    LIMIT 1;
    `,
    [
      requesterUserId,
      targetUserId,
    ]
  );

  return rows[0] || null;
}

// ============================================================
// GET AVAILABLE GAME FORMATS
// ============================================================
//
// GET /api/game-scoring/formats
//
// ============================================================

router.get("/formats", (req, res) => {
  return res.json({
    ok: true,

    rules_version: GAME_RULES_VERSION,

    formats: getAvailableGameFormats(),
  });
});

// ============================================================
// GET PLAYER HANDICAP
// ============================================================
//
// GET /api/game-scoring/handicap/me
// GET /api/game-scoring/handicap/:userId
//
// ============================================================

router.get("/handicap/:userId", async (req, res) => {
  try {
    const requesterUserId = Number(req.user?.id);

    if (!validUserId(requesterUserId)) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    const targetUserId =
      req.params.userId === "me"
        ? requesterUserId
        : req.params.userId;

    if (!validUserId(targetUserId)) {
      return res.status(400).json({
        ok: false,
        error: "invalid_user_id",
      });
    }

    const player = await getRegisteredPlayer({
      requesterUserId,
      targetUserId: Number(targetUserId),
    });

    if (!player) {
      return res.status(404).json({
        ok: false,
        error: "player_not_available",
      });
    }

    const handicap = validHandicap(
      player.teeradar_handicap
    )
      ? normaliseHandicap(player.teeradar_handicap)
      : null;

    return res.json({
      ok: true,

      player: {
        user_id: Number(player.id),

        player_name: player.player_name,

        handicap,

        handicap_source:
          handicap !== null
            ? "teeradar"
            : "none",

        handicap_status:
          player.teeradar_handicap_status ||
          "provisional",

        handicap_rounds: Number(
          player.teeradar_handicap_rounds || 0
        ),

        handicap_updated_at:
          player.teeradar_handicap_updated_at ||
          null,

        requires_manual_handicap:
          handicap === null,
      },
    });

  } catch (err) {
    console.error(
      "GAME HANDICAP LOOKUP ERROR:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal_error",
    });
  }
});

// ============================================================
// SEARCH VALIDATED ROUND COURSES
// ============================================================

router.get("/courses/search", async (req, res) => {

  try {

    const query = req.query.q ?? "";

    if (
      typeof query !== "string" ||
      query.length > 100
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_search_query"
      });
    }

    const search = query.trim().toLowerCase();

    const { rows } = await db.query(`
      SELECT *
      FROM golf_api_courses
      WHERE course_data_loaded = true
        AND golfapi_course_id IS NOT NULL
        AND golfapi_club_id IS NOT NULL
        AND num_holes IN (9, 18)
        AND (
          $1 = ''
          OR POSITION(
            $1 IN LOWER(
              CONCAT_WS(
                ' ',
                club_name,
                course_name,
                city,
                state,
                country
              )
            )
          ) > 0
        )
      ORDER BY
        club_name,
        course_name,
        golfapi_course_id
    `, [search]);

    const clubs = new Map();

    for (const course of rows) {

      const layouts = getEligibleRoundLayouts(course);

      if (!layouts.length) continue;

      const clubId = String(course.golfapi_club_id);

      const courseId = String(course.golfapi_course_id);

      if (!clubs.has(clubId)) {

        clubs.set(clubId, {
          club_id: clubId,
          club_name: course.club_name,
          city: course.city,
          state: course.state,
          country: course.country,
          courses: []
        });

      }

      clubs.get(clubId).courses.push({
        course_id: courseId,
        course_name: course.course_name,
        num_holes: Number(course.num_holes),
        has_gps: course.has_gps === true,
        coordinates_loaded:
          course.coordinates_loaded === true,
        layouts
      });

    }

    return res.json({
      ok: true,
      clubs: Array.from(clubs.values())
    });

  } catch (err) {

    console.error(
      "VALIDATED COURSE SEARCH ERROR:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "course_search_failed"
    });

  }

});

// ============================================================
// SEARCH GOLFAPI DIRECTORY
// INCLUDES NOT-YET-IMPORTED COURSES
// ============================================================

router.get("/courses/directory", async (req, res) => {
  try {

    const query = req.query.q;
    const state = req.query.state;

    const stateNames = {
      WA: "WESTERN AUSTRALIA",
      NT: "NORTHERN TERRITORY",
      QLD: "QUEENSLAND",
      NSW: "NEW SOUTH WALES",
      VIC: "VICTORIA",
      SA: "SOUTH AUSTRALIA",
      TAS: "TASMANIA",
      ACT: "AUSTRALIAN CAPITAL TERRITORY"
    };

    if (
      typeof query !== "string" ||
      query.length > 100 ||
      query.trim().length < 2 ||
      typeof state !== "string" ||
      !Object.prototype.hasOwnProperty.call(
        stateNames,
        state.trim().toUpperCase()
      )
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_search_query"
      });
    }

    const search = query.trim().toLowerCase();
    const stateCode = state.trim().toUpperCase();

    const stateAliases = [
      stateCode,
      stateNames[stateCode]
    ];

    const { rows } = await db.query(`
      WITH matched_clubs AS (
        SELECT golfapi_club_id
        FROM golf_api_courses

        WHERE golfapi_course_id IS NOT NULL
          AND golfapi_club_id IS NOT NULL
          AND NULLIF(BTRIM(club_name), '') IS NOT NULL
          AND (num_holes IN (9, 18) OR num_holes IS NULL)

          AND UPPER(BTRIM(country))
            IN ('AU', 'AUS', 'AUSTRALIA')

          AND UPPER(BTRIM(state))
            = ANY($2::text[])

          AND POSITION(
            $1 IN LOWER(
              CONCAT_WS(
                ' ',
                club_name,
                course_name,
                city
              )
            )
          ) > 0

        GROUP BY golfapi_club_id

        ORDER BY
          MIN(CASE
            WHEN LOWER(BTRIM(club_name)) = $1 THEN 0
            WHEN LEFT(
              LOWER(BTRIM(club_name)),
              LENGTH($1)
            ) = $1 THEN 1
            ELSE 2
          END),
          MIN(club_name),
          golfapi_club_id

        LIMIT 30
      )

      SELECT c.*
      FROM golf_api_courses c

      JOIN matched_clubs m
        ON m.golfapi_club_id = c.golfapi_club_id

      WHERE c.golfapi_course_id IS NOT NULL
        AND (c.num_holes IN (9, 18) OR c.num_holes IS NULL)

        AND UPPER(BTRIM(c.country))
          IN ('AU', 'AUS', 'AUSTRALIA')

        AND UPPER(BTRIM(c.state))
          = ANY($2::text[])

      ORDER BY
        c.club_name,
        c.course_name,
        c.golfapi_course_id

    `, [search, stateAliases]);

    const clubs = new Map();

    for (const course of rows) {

      const clubId = String(
        course.golfapi_club_id
      ).trim();

      const courseId = String(
        course.golfapi_course_id
      ).trim();

      if (!clubId || !courseId) continue;

      const holes = course.num_holes == null
  ? null
  : Number(course.num_holes);

      const loaded =
        course.course_data_loaded === true;

      let eligible = [];

      if (loaded) {
        try {
          eligible = getEligibleRoundLayouts(course, {
  includeStrokeOnly: true,
  includeReverseOrder: true
});
        } catch (err) {
          console.warn(
            "COURSE VALIDATION FAILED:",
            courseId,
            err.message
          );
        }
      }

     const namedNines = String(course.course_name || "")
  .split("+")
  .map(name => name.trim())
  .filter(Boolean);

const expected = holes === 18
  ? [
      { holes: 18, nine_loop: "front" },

      ...(
        namedNines.length !== 2
          ? [{ holes: 18, nine_loop: "back" }]
          : []
      ),

      { holes: 9, nine_loop: "front" },
      { holes: 9, nine_loop: "back" }
    ]
  : holes === 9
    ? [
        { holes: 9, nine_loop: "front" }
      ]
    : [];

      const layouts = expected.map(layout => {

        const validated = eligible.find(item =>
          Number(item.holes) === layout.holes &&
          (item.nine_loop || "front") === layout.nine_loop
        );

        const tees = Array.isArray(validated?.tees)
          ? validated.tees
          : [];

        return {
          ...layout,

          status: !loaded
  ? "needs_import"
  : validated?.status || "unavailable",

          tees
        };

      });

      if (!clubs.has(clubId)) {

        clubs.set(clubId, {
          club_id: clubId,
          club_name: course.club_name,
          city: course.city,
          state: stateCode,
          country: course.country,
          courses: []
        });

      }

      clubs.get(clubId).courses.push({
        course_id: courseId,
        course_name: course.course_name,
        num_holes: holes,

        course_data_loaded: loaded,
        status: !loaded
  ? "needs_import"
  : layouts.some(layout => layout.status === "ready")
    ? "ready"
    : layouts.some(layout =>
        layout.status === "stroke_play_only"
      )
      ? "stroke_play_only"
      : "unavailable",

        has_gps: course.has_gps === true,

        coordinates_loaded:
          course.coordinates_loaded === true,

        layouts
      });

    }

    return res.json({
      ok: true,
      clubs: Array.from(clubs.values())
    });

  } catch (err) {

    console.error(
      "COURSE DIRECTORY SEARCH ERROR:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "course_search_failed"
    });

  }
});

// ============================================================
// IMPORT AND VALIDATE SELECTED DIRECTORY COURSE
// ============================================================

router.post("/courses/:courseId/import", async (req, res) => {

  try {

    const userId = Number(req.user?.id);
    const courseId = String(req.params.courseId || "").trim();

    if (!validUserId(userId)) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised"
      });
    }

    if (!courseId || courseId.length > 100) {
      return res.status(400).json({
        ok: false,
        error: "invalid_course_id"
      });
    }

    // Only allow imports of known Australian directory courses.

    const directory = await db.query(`
      SELECT
        golfapi_course_id,
        course_data_loaded

      FROM golf_api_courses

      WHERE golfapi_course_id = $1

        AND UPPER(BTRIM(country))
          IN ('AU', 'AUS', 'AUSTRALIA')

      LIMIT 1
    `, [courseId]);

    if (!directory.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "course_not_in_directory"
      });
    }

    const existing = directory.rows[0];

    // Cached courses do not consume the user's import allowance.

    if (existing.course_data_loaded !== true) {

      const configured = String(
        process.env.GOLF_API_USER_HOURLY_IMPORT_LIMIT ?? ""
      ).trim();

      const limit = configured
        ? Number(configured)
        : 5;

      if (!Number.isSafeInteger(limit) || limit < 0) {
        throw new Error("Invalid hourly import limit");
      }

      if (limit === 0) {
        return res.status(429).json({
          ok: false,
          error: "user_course_import_limit"
        });
      }

      const budget = await db.query(`
        INSERT INTO golf_api_user_import_budget (
          user_id,
          hour_start,
          attempts
        )

        VALUES (
          $1,
          date_trunc(
            'hour',
            NOW() AT TIME ZONE 'UTC'
          ) AT TIME ZONE 'UTC',
          1
        )

        ON CONFLICT (user_id, hour_start)

        DO UPDATE SET
          attempts =
            golf_api_user_import_budget.attempts + 1

        WHERE golf_api_user_import_budget.attempts < $2

        RETURNING attempts

      `, [userId, limit]);

      if (!budget.rows.length) {
        return res.status(429).json({
          ok: false,
          error: "user_course_import_limit",
          message: "Your hourly course download limit has been reached."
        });
      }

    }

    // Reuse the existing cached GolfAPI loader.

    const loaded = await getGameCourse(courseId, {
      allowApiLoad: true
    });

    const course = loaded.course;

    if (
      !course ||
      String(course.golfapi_course_id) !== courseId
    ) {
      throw new Error("Course identity mismatch");
    }

    // Validate pars, indexes, tees and ratings.

   const layouts = getEligibleRoundLayouts(course, {
  includeStrokeOnly: true,
  includeReverseOrder: true
});

    return res.json({
      ok: true,
      source: loaded.source,

      course: {
        course_id: courseId,
        club_id: String(course.golfapi_club_id),
        club_name: course.club_name,
        course_name: course.course_name,
        num_holes: Number(course.num_holes),

        course_data_loaded: true,

        status: layouts.some(layout => layout.status === "ready")
  ? "ready"
  : layouts.some(layout =>
      layout.status === "stroke_play_only"
    )
    ? "stroke_play_only"
    : "unavailable",

        has_gps: course.has_gps === true,

        coordinates_loaded:
          course.coordinates_loaded === true,

        layouts
      }
    });

  } catch (err) {

    if (err.code === "course_import_in_progress") {
      return res.status(409).json({
        ok: false,
        error: err.code,
        message: err.message
      });
    }

    if (err.code === "course_import_limit") {
      return res.status(429).json({
        ok: false,
        error: err.code,
        message: err.message
      });
    }

    console.error("DIRECTORY COURSE IMPORT ERROR:", err);

    return res.status(503).json({
      ok: false,
      error: "course_import_failed",
      message: "Unable to download course data. Please try again later."
    });

  }

});

// ============================================================
// GET COURSE AND AVAILABLE TEES
// ============================================================

router.get("/course/:courseId", async (req, res) => {
  try {
    const courseId = req.params.courseId;

    const loaded = await getGameCourse(courseId, {
      allowApiLoad: false,
    });

    const course = loaded.course;

    return res.json({
      ok: true,

      source: loaded.source,

      course: {
        course_id: String(course.golfapi_course_id),

        club_name: course.club_name,

        course_name: course.course_name,

        num_holes: Number(course.num_holes),

        tees: getGameCourseTees(course),
      },
    });

  } catch (err) {
    console.error("GAME COURSE LOOKUP ERROR:", err);

    if (err.message === "Course data has not been loaded") {
      return res.status(404).json({
        ok: false,
        error: "course_data_not_loaded",
      });
    }

    return res.status(500).json({
      ok: false,
      error: "internal_error",
    });
  }
});

// ============================================================
// PREVIEW GAME SETUP
// ============================================================
//
// POST /api/game-scoring/preview
//
// This endpoint validates the selected format and players,
// retrieves registered player handicaps, accepts manual
// handicaps for guests and calculates playing handicaps.
//
// Nothing is saved to the database.
//
// ============================================================

export async function previewGameSetup(req, res) {
  try {
    const requesterUserId = Number(req.user?.id);

    if (!validUserId(requesterUserId)) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    const {
  format = "stroke_play",
  holes = 18,
  players = [],
  use_handicap,

  course_id = null,
  tee_id = null,
  nine_loop = "front",
  rating_category = "men",
} = req.body || {};

    if (!isValidGameFormat(format)) {
      return res.status(400).json({
        ok: false,
        error: "invalid_game_format",
      });
    }

    if (
      !Array.isArray(players) ||
      players.length < 1 ||
      players.length > 4
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_players",
      });
    }

    const definition = getGameDefinition(format);

    const useHandicap =
      use_handicap === undefined
        ? definition.handicap === "required"
        : use_handicap;

    const validation = validateGameSetup({
      format,

      playersCount: players.length,

      holes,

      useHandicap,
    });

    if (!validation.valid) {
      return res.status(400).json({
        ok: false,

        error: "invalid_game_setup",

        errors: validation.errors,
      });
    }

    // ========================================================
// PREPARE COURSE DATA
// ========================================================

let gameCourse = null;
let courseSnapshot = null;
let courseSource = null;

const playerCourseSnapshots = new Map();

if (
  course_id !== null ||
  tee_id !== null
) {
  if (
    typeof course_id !== "string" ||
    !course_id.trim() ||
    typeof tee_id !== "string" ||
    !tee_id.trim()
  ) {
    return res.status(400).json({
      ok: false,
      error: "invalid_course_selection",
    });
  }

  try {
    const loaded = await getGameCourse(
      course_id,
      {
        allowApiLoad: false,
      }
    );

    gameCourse = loaded.course;
    courseSource = loaded.source;

  } catch (err) {
    if (
      err.message ===
      "Course data has not been loaded"
    ) {
      return res.status(404).json({
        ok: false,
        error: "course_data_not_loaded",
      });
    }

    throw err;
  }

  try {
    courseSnapshot = buildGameCourseSnapshot({
      course: gameCourse,
      teeId: tee_id,
      holes: Number(holes),
      nineLoop: nine_loop,
      ratingCategory: rating_category,
    });

    playerCourseSnapshots.set(
      JSON.stringify([tee_id, rating_category]),
      courseSnapshot
    );

  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: "invalid_course_setup",
      message: err.message,
    });
  }
}

    // Courses without valid ratings support Stroke Play only.

if (
  format !== "stroke_play" &&
  courseSnapshot &&
  courseSnapshot.rating_available !== true
) {
  return res.status(400).json({
    ok: false,
    error: "stroke_play_only",
    message:
      "Course rating or slope is unavailable. " +
      "Only Stroke Play is supported."
  });
}

const resolvedPlayers = [];

const registeredUserIds = new Set();

const missingHandicaps = [];

    // ========================================================
    // RESOLVE EACH PLAYER
    // ========================================================

    for (let i = 0; i < players.length; i++) {
      const input = players[i];

      const playerNumber = i + 1;

      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input)
      ) {
        return res.status(400).json({
          ok: false,
          error: "invalid_player",
          player_number: playerNumber,
        });
      }

      let userId = input.user_id ?? null;

      let playerName = cleanPlayerName(
        input.player_name,
        `Player ${playerNumber}`
      );

      let handicap = null;

      let handicapSource = "none";

      let handicapStatus = null;

      // Player 1 must be the authenticated round creator.

      if (playerNumber === 1) {
        if (
          userId !== null &&
          (
            !validUserId(userId) ||
            Number(userId) !== requesterUserId
          )
        ) {
          return res.status(400).json({
            ok: false,
            error: "player_one_must_be_owner",
          });
        }

        userId = requesterUserId;
      }

      // ======================================================
      // REGISTERED PLAYER
      // ======================================================

      if (userId !== null) {
        if (!validUserId(userId)) {
          return res.status(400).json({
            ok: false,
            error: "invalid_player_user_id",
            player_number: playerNumber,
          });
        }

        userId = Number(userId);

        if (registeredUserIds.has(userId)) {
          return res.status(400).json({
            ok: false,
            error: "duplicate_registered_player",
            player_number: playerNumber,
          });
        }

        registeredUserIds.add(userId);

        const registeredPlayer =
          await getRegisteredPlayer({
            requesterUserId,
            targetUserId: userId,
          });

        if (!registeredPlayer) {
          return res.status(404).json({
            ok: false,
            error: "player_not_available",
            player_number: playerNumber,
          });
        }

        playerName =
          registeredPlayer.player_name;

        handicapStatus =
          registeredPlayer.teeradar_handicap_status ||
          "provisional";

        if (
          useHandicap &&
          validHandicap(
            registeredPlayer.teeradar_handicap
          )
        ) {
          handicap = normaliseHandicap(
            registeredPlayer.teeradar_handicap
          );

          handicapSource = "teeradar";
        }
      }

      // ======================================================
      // MANUAL HANDICAP
      // ======================================================
      //
      // Guests and registered players without a usable
      // TeeRadar handicap can supply a manual handicap.
      //
      // Existing TeeRadar handicaps take priority.
      // ======================================================

      if (
        useHandicap &&
        handicap === null &&
        input.handicap !== undefined &&
        input.handicap !== null &&
        input.handicap !== ""
      ) {
        if (!validHandicap(input.handicap)) {
          return res.status(400).json({
            ok: false,
            error: "invalid_manual_handicap",
            player_number: playerNumber,
          });
        }

        handicap = normaliseHandicap(
          input.handicap
        );

        handicapSource = "manual";
      }

      // ======================================================
      // CHECK MISSING HANDICAPS
      // ======================================================

      const requiresManualHandicap =
        useHandicap &&
        handicap === null;

      if (requiresManualHandicap) {
        missingHandicaps.push({
          player_number: playerNumber,

          player_name: playerName,

          user_id: userId,
        });
      }

     // ======================================================
// PLAYER COURSE AND TEE SELECTION
// ======================================================

let playerCourseSnapshot = null;

if (gameCourse) {
  const playerTeeId =
    input.tee_id ?? tee_id;

  const playerRatingCategory =
    input.rating_category ?? rating_category;

  if (
    typeof playerTeeId !== "string" ||
    !playerTeeId.trim() ||
    !["men", "women"].includes(
      playerRatingCategory
    )
  ) {
    return res.status(400).json({
      ok: false,
      error: "invalid_player_course_setup",
      player_number: playerNumber,
    });
  }

  const snapshotKey = JSON.stringify([
    playerTeeId,
    playerRatingCategory,
  ]);

  try {
    if (!playerCourseSnapshots.has(snapshotKey)) {
      const snapshot = buildGameCourseSnapshot({
        course: gameCourse,
        teeId: playerTeeId,
        holes: Number(holes),
        nineLoop: nine_loop,
        ratingCategory: playerRatingCategory,
      });

      playerCourseSnapshots.set(
        snapshotKey,
        snapshot
      );
    }

    playerCourseSnapshot =
      playerCourseSnapshots.get(snapshotKey);
    if (
  format !== "stroke_play" &&
  playerCourseSnapshot?.rating_available !== true
) {
  return res.status(400).json({
    ok: false,
    error: "stroke_play_only",
    player_number: playerNumber,
    message:
      "The selected player tee does not have valid ratings."
  });
}

  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: "invalid_player_course_setup",
      player_number: playerNumber,
      message: err.message,
    });
  }

} else if (
  input.tee_id != null ||
  input.rating_category != null
) {
  return res.status(400).json({
    ok: false,
    error: "course_required_for_player_tee",
    player_number: playerNumber,
  });
}

// ======================================================
// PLAYING HANDICAP PREVIEW
// ======================================================

let playingHandicap = null;

if (
  useHandicap &&
  handicap !== null
) {
  if (playerCourseSnapshot) {
    playingHandicap =
      calculateGameCourseHandicap({
        handicap,
        snapshot: playerCourseSnapshot,
      });

  } else {
    playingHandicap =
      calculatePlayingHandicap({
        handicap,
        holes: Number(holes),
      });
  }
}

           // ======================================================
      // TEAM ASSIGNMENT PREVIEW
      // ======================================================

      let teamNumber = null;

      if (
        input.team_number !== undefined &&
        input.team_number !== null
      ) {
        if (
          !definition.teamBased ||
          format === "wolf"
        ) {
          return res.status(400).json({
            ok: false,
            error: "fixed_teams_not_allowed",
            player_number: playerNumber,
          });
        }

        const suppliedTeam = Number(
          input.team_number
        );

        if (
          !["number", "string"].includes(
            typeof input.team_number
          ) ||
          !Number.isInteger(suppliedTeam) ||
          ![1, 2].includes(suppliedTeam)
        ) {
          return res.status(400).json({
            ok: false,
            error: "invalid_team_number",
            player_number: playerNumber,
          });
        }

        teamNumber = suppliedTeam;
      }

      resolvedPlayers.push({
        player_number: playerNumber,

        user_id: userId,

        player_name: playerName,

        is_guest: userId === null,

        handicap_snapshot: handicap,

playing_handicap: playingHandicap,

tee_id:
  playerCourseSnapshot?.tee_id ?? null,

tee_name:
  playerCourseSnapshot?.tee_name ?? null,

rating_category:
  playerCourseSnapshot?.rating_category ?? null,

course_snapshot:
  playerCourseSnapshot,

handicap_calculation:
  !useHandicap || handicap === null
    ? "none"
    : playerCourseSnapshot?.rating_available
      ? "course_adjusted"
      : "unadjusted",

handicap_source: handicapSource,

        handicap_status: handicapStatus,

        requires_manual_handicap:
          requiresManualHandicap,

        team_number: teamNumber,
      });
    }

        // ========================================================
    // VALIDATE TEAM CONFIGURATION
    // ========================================================

    const teamValidation = validateGameTeams({
      format,
      playersCount: resolvedPlayers.length,
      players: resolvedPlayers,
    });

    const teamSetupComplete =
      teamValidation.valid;

    const previewTeams = teamValidation.teams.map(
      (team) => ({
        ...team,

        player_names: team.player_numbers.map(
          (number) =>
            resolvedPlayers.find(
              (player) =>
                player.player_number === number
            )?.player_name || `Player ${number}`
        ),

        team_handicap: null,
        handicap_calculation: null,
      })
    );

    // ========================================================
    // FORMAT-SPECIFIC HANDICAPS
    // ========================================================

    let formatHandicapSetupComplete =
      missingHandicaps.length === 0;

    // AMBROSE

    if (format === "ambrose") {
      if (
        teamSetupComplete &&
        missingHandicaps.length === 0
      ) {
        for (const team of previewTeams) {
          const teamPlayers = resolvedPlayers.filter(
            (player) =>
              team.player_numbers.includes(
                player.player_number
              )
          );

          const result =
            calculateAmbroseTeamHandicap({
              playingHandicaps: teamPlayers.map(
                (player) =>
                  player.playing_handicap
              ),
            });

          if (!result) {
            formatHandicapSetupComplete = false;
            continue;
          }

          team.team_handicap =
            result.teamHandicap;

          team.handicap_calculation = {
            combined_handicap:
              result.combinedHandicap,

            divisor: result.divisor,

            method: "combined_team_handicap",
          };
        }
      } else {
        formatHandicapSetupComplete = false;
      }
    }

    // MATCH PLAY

    if (format === "match_play") {
      for (const player of resolvedPlayers) {
        player.match_play_handicap = null;
      }

      if (
        useHandicap &&
        missingHandicaps.length === 0
      ) {
        const matchHandicaps =
          calculateMatchPlayHandicaps({
            players: resolvedPlayers,
          });

        if (!matchHandicaps) {
          formatHandicapSetupComplete = false;
        } else {
          for (const player of resolvedPlayers) {
            const result = matchHandicaps.find(
              (item) =>
                item.player_number ===
                player.player_number
            );

            player.match_play_handicap =
              result?.match_play_handicap ?? null;
          }
        }
      }
    }

    // ========================================================
    // OVERALL PREVIEW COMPLETION
    // ========================================================

    const setupComplete =
      teamSetupComplete &&
      formatHandicapSetupComplete &&
      (
        format === "stroke_play" ||
courseSnapshot?.rating_available === true
      );

    // ========================================================
    // RETURN GAME PREVIEW
    // ========================================================

    return res.json({
      ok: true,

            preview_only: true,

      setup_complete: setupComplete,

      team_setup_complete: teamSetupComplete,

      team_setup_errors: teamValidation.errors,

      format_handicap_setup_complete:
        formatHandicapSetupComplete,

      teams: previewTeams,

handicap_setup_complete:
  missingHandicaps.length === 0,

course_setup_complete:
  courseSnapshot !== null,

course_source: courseSource,

course_snapshot: courseSnapshot,

rules_version: GAME_RULES_VERSION,

      game: {
        format,

        name: definition.name,

        holes: Number(holes),

        players_count: resolvedPlayers.length,

        use_handicap: useHandicap,

                team_based: definition.teamBased,

        fixed_teams_required:
          definition.teamBased &&
          format !== "wolf",

        rotating_teams:
          format === "wolf",

        handicap_requirement:
          definition.handicap,

        allowed_players:
          definition.allowedPlayers,

        nine_loop:
          Number(holes) === 9
            ? nine_loop
            : null,
        playing_order:
  courseSnapshot?.playing_order ?? null,

        individual_scoring:
          definition.individualScoring,

        scoring_unit:
          definition.scoringUnit,

        higher_is_better:
          definition.higherIsBetter,
      },

      players: resolvedPlayers,

      missing_handicaps: missingHandicaps,
    });

  } catch (err) {
    console.error(
      "GAME SETUP PREVIEW ERROR:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal_error",
    });
  }
}
router.post("/preview", previewGameSetup);

// ============================================================
// GAME ROUNDS — OWNER-ONLY TEST API
// ============================================================

router.use("/rounds", (req, res, next) => {
  const testUserId = String(
    process.env.GAME_ROUND_TEST_USER_ID ?? ""
  ).trim();

  // Allow all authenticated users when no test account is configured.
  if (!testUserId) {
    return next();
  }

  if (
    !validUserId(testUserId) ||
    Number(req.user?.id) !== Number(testUserId)
  ) {
    return res.status(404).json({
      ok: false,
      error: "game_rounds_disabled"
    });
  }

  next();
});

// Create using fresh server-side validation,
// not client snapshots.

router.post("/rounds", async (req, res) => {
  try {
    if (
      !isValidGameFormat(req.body?.format) ||
      req.body.format === "stroke_play"
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_alternative_game_format"
      });
    }

    const state = req.body?.state ?? null;

    if (
      state !== null &&
      (typeof state !== "string" || state.length > 40)
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_state"
      });
    }

    let status = 200;
    let preview;

    await previewGameSetup(req, {
      status(code) {
        status = code;
        return this;
      },
      json(data) {
        preview = data;
        return this;
      }
    });

    if (status !== 200 || preview?.ok !== true) {
      return res.status(status >= 400 ? status : 500).json(
        preview || {
          ok: false,
          error: "game_preview_failed"
        }
      );
    }

    if (preview.setup_complete !== true) {
      return res.status(400).json({
        ok: false,
        error: "game_setup_incomplete",
        preview
      });
    }

    const created = await createGameRound({
      ownerId: Number(req.user.id),
      preview,
      state
    });

    return res.status(201).json(created);

  } catch (err) {
    console.error("CREATE GAME ROUND:", err);

    return res.status(500).json({
      ok: false,
      error: "game_round_creation_failed"
    });
  }
});

// ============================================================
// SAVED GAME ROUND CARD RESULT
// ============================================================

function gameRoundCardScore(game, summary, viewer) {
  if (!viewer || !summary.complete) return "Open";

  const player =
    summary.players?.[viewer.player_number] || {};

  const team =
    summary.teams?.[viewer.team_number] || {};

  const label = (value, unit) =>
    Number.isFinite(value)
      ? String(value) + " " + unit
      : "Open";

  switch (game.game_format) {
    case "stableford":
    case "wolf":
      return label(player.points, "pts");

    case "net_stroke_play":
      return label(player.net_strokes, "net");

    case "match_play": {
      const match = summary.match;

      if (!match?.complete) return "Open";

      if (match.winning_team == null) {
        return "Halved";
      }

      return (
        Number(match.winning_team) ===
        Number(viewer.team_number)
          ? "Won "
          : "Lost "
      ) + match.status;
    }

    case "ambrose":
      return Number.isFinite(team.net_strokes)
        ? label(team.net_strokes, "net")
        : label(team.gross_strokes, "gross");

    case "scramble":
      return label(team.score, "gross");

    case "best_ball":
    case "shamble":
      return label(
        team.score,
        game.use_handicap ? "net" : "gross"
      );

    case "vegas":
      return label(team.score, "pts");

    default:
      return "Open";
  }
}
// List owned rounds and completed shared game rounds.

router.get("/rounds", async (req, res) => {
  try {
    const ownerId = Number(req.user.id);

    const { rows } = await db.query(
      `SELECT
         r.id AS round_id,
         r.course,
         r.layout,
         r.state,
         r.holes,
         r.nine_loop,
         r.players_count,
         r.player_names,
         r.created_at,
         r.finished_at,
         g.game_format,
         g.use_handicap,
         g.course_snapshot,
         g.settings_json,

         CASE WHEN r.finished_at IS NOT NULL THEN (
           SELECT COALESCE(
             jsonb_agg(
               jsonb_build_object(
                 'player_number', p.player_number,
                 'user_id', p.user_id,
                 'team_number', p.team_number
               ) ORDER BY p.player_number
             ),
             '[]'::jsonb
           )
           FROM round_game_players p
           WHERE p.round_id = r.id
         ) ELSE '[]'::jsonb END AS game_players,

         CASE WHEN r.finished_at IS NOT NULL THEN (
           SELECT COALESCE(
             jsonb_agg(
               jsonb_build_object(
                 'hole_number', h.hole_number,
                 'player_game_data', h.player_game_data,
                 'team_scores', h.team_scores,
                 'hole_game_data', h.hole_game_data
               ) ORDER BY h.hole_number
             ),
             '[]'::jsonb
           )
           FROM round_game_holes h
           WHERE h.round_id = r.id
         ) ELSE '[]'::jsonb END AS game_holes

       FROM rounds r

       JOIN round_games g
         ON g.round_id = r.id

              WHERE (
         r.user_id = $1

         OR (
           r.finished_at IS NOT NULL

           AND EXISTS (
             SELECT 1
             FROM round_game_players rp
             WHERE rp.round_id = r.id
               AND rp.user_id = $1
           )
         )
       )
         AND r.linked_master_round_id IS NULL
AND g.game_format <> 'stroke_play'

AND NOT EXISTS (
  SELECT 1
  FROM round_user_exclusions e
  WHERE e.round_id = r.id
    AND e.user_id = $1
)

       ORDER BY
         r.created_at DESC NULLS LAST,
         r.id DESC

       LIMIT 100`,
      [ownerId]
    );

    const rounds = rows.map(row => {
      const {
        game_players,
        game_holes,
        settings_json,
        ...round
      } = row;

      let score_label = "Open";

      if (round.finished_at) {
        try {
          const viewer = game_players.find(
            p => Number(p.user_id) === ownerId
          );

          const summary = summariseGameRound(
            row,
            game_players,
            game_holes
          );

          score_label = gameRoundCardScore(
            row,
            summary,
            viewer
          );

        } catch (err) {
          console.warn(
            "GAME ROUND CARD SCORE:",
            round.round_id,
            err.message
          );
        }
      }

      return {
        ...round,
        score_label
      };
    });

    return res.json({
      ok: true,
      rounds
    });

  } catch (err) {
    console.error("LIST GAME ROUNDS:", err);

    return res.status(500).json({
      ok: false,
      error: "game_round_list_failed"
    });
  }
});

// ============================================================
// GAME STATISTICS — READ ONLY
// ============================================================

router.get("/rounds/stats", async (req, res) => {
  try {
    const userId = Number(req.user.id);

    const individualRounds =
      await getFinishedIndividualGames(db, userId);

    // Completed traditional Stroke Play rounds.
    // Retain the existing completion rules.

    const { rows: legacyRounds } = await db.query(
      `
      SELECT
        r.id,
        r.created_at,
        r.holes AS holes_count,
        'stroke_play' AS game_format

      FROM rounds r

      WHERE r.linked_master_round_id IS NULL

AND NOT EXISTS (
  SELECT 1
  FROM round_user_exclusions e
  WHERE e.round_id = r.id
    AND e.user_id = $1
)

        AND NOT EXISTS (
          SELECT 1
          FROM round_games g
          WHERE g.round_id = r.id
            AND g.game_format <> 'stroke_play'
        )

        AND (
          r.user_id = $1

          OR EXISTS (
            SELECT 1
            FROM round_participants rp
            WHERE rp.round_id = r.id
              AND rp.user_id = $1
          )
        )

        AND (
          r.finished_at IS NOT NULL

          OR (
            SELECT COUNT(*)
            FROM round_holes rh

            WHERE rh.round_id = r.id

              AND NOT EXISTS (
                SELECT 1

                FROM generate_series(
                  1,
                  GREATEST(
                    1,
                    COALESCE(r.players_count, 1)
                  )
                ) AS slot(player_number)

                WHERE NOT (
                  (
                    slot.player_number = 1

                    AND rh.strokes IS NOT NULL
                  )

                  OR (
                    rh.strokes_by_player IS NOT NULL

                    AND rh.strokes_by_player
                      ? slot.player_number::text
                  )
                )
              )
          ) >= r.holes
        )

      ORDER BY r.created_at DESC, r.id DESC
      `,
      [userId]
    );

    // Completed game rounds for the registered participant.

    const { rows: gameRounds } = await db.query(
      `
      SELECT
        r.id,
        r.course,
        r.state,
        r.holes AS holes_count,
        r.created_at,
        r.finished_at,
        g.game_format,
        g.use_handicap,
        g.settings_json,
        g.course_snapshot,

        (
          SELECT COALESCE(
            jsonb_agg(
              to_jsonb(p)
              ORDER BY p.player_number
            ),
            '[]'::jsonb
          )
          FROM round_game_players p
          WHERE p.round_id = r.id
        ) AS players,

        (
          SELECT COALESCE(
            jsonb_agg(
              to_jsonb(h)
              ORDER BY h.hole_number
            ),
            '[]'::jsonb
          )
          FROM round_game_holes h
          WHERE h.round_id = r.id
        ) AS saved_holes

      FROM rounds r

      JOIN round_games g
        ON g.round_id = r.id

            WHERE EXISTS (
        SELECT 1
        FROM round_game_players rp
        WHERE rp.round_id = r.id
          AND rp.user_id = $1
      )

        AND r.linked_master_round_id IS NULL
AND r.finished_at IS NOT NULL
AND g.game_format <> 'stroke_play'

AND NOT EXISTS (
  SELECT 1
  FROM round_user_exclusions e
  WHERE e.round_id = r.id
    AND e.user_id = $1
)

      ORDER BY r.created_at DESC, r.id DESC
      `,
      [userId]
    );

    const teamRounds = [];

    const completedGames = legacyRounds.map(r => ({
      ...r,
      category: "individual"
    }));

    const completedIndividualIds = new Set();

    for (const game of gameRounds) {

      const summary = summariseGameRound(
        {
          ...game,
          holes: game.holes_count
        },
        game.players,
        game.saved_holes
      );

      if (summary.complete !== true) continue;

      const myPlayer = game.players.find(
        p => Number(p.user_id) === userId
      );

      if (!myPlayer) continue;

      const individualMatch =
        game.game_format === "match_play" &&
        game.players.length === 2 &&
        game.players.some(
          p => Number(p.team_number) === 1
        ) &&
        game.players.some(
          p => Number(p.team_number) === 2
        );

      const individual =
        game.game_format === "stableford" ||
        game.game_format === "net_stroke_play" ||
        individualMatch;

      completedGames.push({
        id: game.id,
        game_format: game.game_format,
        created_at: game.created_at,
        holes_count: game.holes_count,
        category: individual
          ? "individual"
          : "team"
      });

      if (individual) {
        completedIndividualIds.add(
          String(game.id)
        );

        continue;
      }

      teamRounds.push({
        id: game.id,
        course: game.course,
        state: game.state,
        created_at: game.created_at,
        finished_at: game.finished_at,
        game_format: game.game_format,
        holes_count: game.holes_count,
        players_count: game.players.length,
        use_handicap: game.use_handicap,

        my_player_number:
          myPlayer.player_number,

        my_team_number:
          myPlayer.team_number,

        players: game.players.map(p => ({
          player_number: p.player_number,
          player_name: p.player_name,
          team_number: p.team_number
        })),

        summary
      });
    }

    completedGames.sort(
      (a, b) =>
        new Date(b.created_at).getTime() -
        new Date(a.created_at).getTime()
    );

    const formatCounts = Object.fromEntries(
      [
        "stroke_play",
        "net_stroke_play",
        "stableford",
        "match_play",
        "scramble",
        "ambrose",
        "best_ball",
        "shamble",
        "wolf",
        "vegas"
      ].map(format => [format, 0])
    );

    for (const game of completedGames) {
      if (
        Object.hasOwn(
          formatCounts,
          game.game_format
        )
      ) {
        formatCounts[game.game_format]++;
      }
    }

    return res.json({
      ok: true,

      individual_rounds: individualRounds.filter(
        r => completedIndividualIds.has(
          String(r.id)
        )
      ),

      team_rounds: teamRounds,

      completed_games: completedGames,

      format_counts: formatCounts
    });

  } catch (err) {
    console.error("GAME STATS:", err);

    return res.status(500).json({
      ok: false,
      error: "game_stats_failed"
    });
  }
});

// Reopen a game with its frozen course and player snapshots.

router.get("/rounds/:roundId", async (req, res) => {
  try {
    if (!validUserId(req.params.roundId)) {
      return res.status(400).json({
        ok: false,
        error: "invalid_round_id"
      });
    }

    const { rows } = await db.query(
      `SELECT
        r.id AS round_id,
         (r.user_id = $2) AS is_owner,
         r.course, r.layout, r.state,
         r.holes AS holes_count, r.nine_loop,
         r.players_count, r.player_names,
         r.created_at, r.finished_at,
         g.game_format, g.rules_version, g.use_handicap,
         g.settings_json, g.course_snapshot,
         (
           SELECT COALESCE(
             jsonb_agg(to_jsonb(p) ORDER BY p.player_number),
             '[]'::jsonb
           )
           FROM round_game_players p
           WHERE p.round_id = r.id
         ) AS players,
         (
           SELECT COALESCE(
             jsonb_agg(to_jsonb(h) ORDER BY h.hole_number),
             '[]'::jsonb
           )
           FROM round_game_holes h
           WHERE h.round_id = r.id
         ) AS holes
       FROM rounds r
       JOIN round_games g ON g.round_id = r.id
              WHERE r.id = $1
         AND (
           r.user_id = $2

           OR (
             r.finished_at IS NOT NULL

             AND EXISTS (
               SELECT 1
               FROM round_game_players rp
               WHERE rp.round_id = r.id
                 AND rp.user_id = $2
             )
           )
         )
         AND r.linked_master_round_id IS NULL
         AND g.game_format <> 'stroke_play'`,
      [
        Number(req.params.roundId),
        Number(req.user.id)
      ]
    );

    if (!rows.length) {
      return res.status(404).json({
        ok: false,
        error: "game_round_not_found"
      });
    }

        const round = rows[0];

    const summary = summariseGameRound(
      {
        ...round,
        holes: round.holes_count
      },
      round.players,
      round.holes
    );

    return res.json({
      ok: true,
      round,
      summary
    });

  } catch (err) {
    console.error("OPEN GAME ROUND:", err);

    return res.status(500).json({
      ok: false,
      error: "game_round_load_failed"
    });
  }
});

// Owner only.
// Never delete an ordinary round through this API.

router.delete("/rounds/:roundId", async (req, res) => {
  try {
    if (!validUserId(req.params.roundId)) {
      return res.status(400).json({
        ok: false,
        error: "invalid_round_id"
      });
    }

    const { rows } = await db.query(
      `DELETE FROM rounds r
       USING round_games g
       WHERE r.id = $1
         AND r.user_id = $2
         AND r.linked_master_round_id IS NULL
         AND g.round_id = r.id
         AND g.game_format <> 'stroke_play'
         AND NOT EXISTS (
           SELECT 1 FROM round_holes h
           WHERE h.round_id = r.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM round_participants p
           WHERE p.round_id = r.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM round_shots s
           WHERE s.round_id = r.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM round_shot_greens sg
           WHERE sg.round_id = r.id
         )
       RETURNING r.id`,
      [
        Number(req.params.roundId),
        Number(req.user.id)
      ]
    );

    if (!rows.length) {
      return res.status(404).json({
        ok: false,
        error: "game_round_not_found_or_protected"
      });
    }

    return res.json({
      ok: true,
      deleted: 1,
      round_id: rows[0].id
    });

  } catch (err) {
    console.error("DELETE GAME ROUND:", err);

    return res.status(500).json({
      ok: false,
      error: "game_round_delete_failed"
    });
  }
});

// ============================================================
// FINISH GAME ROUND
// ============================================================

// Finish a completed game without modifying legacy score tables.

router.post("/rounds/:roundId/finish", async (req, res) => {
  const ownerId = Number(req.user?.id);
  const roundId = Number(req.params.roundId);

  if (!validUserId(ownerId)) {
    return res.status(401).json({
      ok: false,
      error: "unauthorised"
    });
  }

  if (!validUserId(req.params.roundId)) {
    return res.status(400).json({
      ok: false,
      error: "invalid_round_id"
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
         r.id,
         r.holes,
         r.finished_at,
         g.game_format,
         g.rules_version,
         g.use_handicap,
         g.course_snapshot,
         g.settings_json
       FROM rounds r
       JOIN round_games g
         ON g.round_id = r.id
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

    const { rows: players } = await client.query(
      `SELECT *
       FROM round_game_players
       WHERE round_id = $1
       ORDER BY player_number`,
      [roundId]
    );

    const { rows: holes } = await client.query(
      `SELECT *
       FROM round_game_holes
       WHERE round_id = $1
       ORDER BY hole_number`,
      [roundId]
    );

    if (
      !players.length ||
      ![9, 18].includes(game.holes) ||
      holes.length !== game.holes ||
      !holes.every(
        (h, i) => h.hole_number === i + 1
      )
    ) {
      throw new Error(
        "Incomplete saved game configuration."
      );
    }

    const summary = summariseGameRound(
      game,
      players,
      holes
    );

    if (summary.complete !== true) {
      await client.query("ROLLBACK");

      transactionOpen = false;

      return res.status(400).json({
        ok: false,
        error: "Complete the game before finishing the round."
      });
    }

        const { rows: [finished] } = await client.query(
      `UPDATE rounds
       SET finished_at = COALESCE(
             finished_at,
             NOW()
           ),

           completed_at = CASE
             WHEN finished_at IS NULL
               AND started_at IS NOT NULL
               AND started_at <= NOW()
             THEN NOW()
             ELSE completed_at
           END,

           duration_seconds = CASE
             WHEN finished_at IS NULL
               AND started_at IS NOT NULL
               AND started_at <= NOW()
             THEN FLOOR(
               EXTRACT(EPOCH FROM (NOW() - started_at))
             )::integer
             ELSE duration_seconds
           END,

           duration_source = CASE
             WHEN finished_at IS NULL
               AND started_at IS NOT NULL
               AND started_at <= NOW()
             THEN 'recorded'
             ELSE duration_source
           END

       WHERE id = $1
         AND user_id = $2

       RETURNING
         id AS round_id,
         finished_at,
         started_at,
         completed_at,
         duration_seconds,
         duration_source`,
      [roundId, ownerId]
    );

    if (!finished) {
      throw new Error(
        "Round could not be finished."
      );
    }

    await client.query("COMMIT");

    transactionOpen = false;

    return res.json({
      ok: true,
      round: finished,
      summary
    });

  } catch (err) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");

      } catch (rollbackError) {
        discardClient = rollbackError;
      }
    }

    console.error(
      "FINISH GAME ROUND:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "game_round_finish_failed"
    });

  } finally {
    if (client) {
      client.release(discardClient);
    }
  }
});

router.put(
  "/rounds/:roundId/holes/:holeNumber",
  createGameHoleHandler(db)
);

// ============================================================
// APPLE WATCH GAME SCORING
// ============================================================

router.put(
  "/rounds/:roundId/watch/holes/:holeNumber",
  createGameHoleHandler(db, {
    watch: true
  })
);

export default router;
