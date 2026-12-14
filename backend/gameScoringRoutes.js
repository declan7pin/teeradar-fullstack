// backend/gameScoringRoutes.js

import express from "express";
import db from "./db.js";
import { requireAuth } from "./auth.js";

import {
  GAME_RULES_VERSION,
  getAvailableGameFormats,
  getGameDefinition,
  isValidGameFormat,
  validateGameSetup,
  normaliseHandicap,
  calculatePlayingHandicap,
} from "./gameScoring.js";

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

router.post("/preview", async (req, res) => {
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
      // PLAYING HANDICAP PREVIEW
      // ======================================================
      //
      // Course rating, slope and team allowances will be
      // integrated separately in later stages.
      //
      // For now, use the casual TeeRadar handicap.
      // ======================================================

      const playingHandicap =
        useHandicap &&
        handicap !== null
          ? calculatePlayingHandicap({
              handicap,

              holes: Number(holes),
            })
          : null;

      // ======================================================
      // TEAM ASSIGNMENT PREVIEW
      // ======================================================

      let teamNumber = null;

      if (
        definition.teamBased &&
        input.team_number !== undefined &&
        input.team_number !== null
      ) {
        const suppliedTeam = Number(
          input.team_number
        );

        if (
          !["number", "string"].includes(
            typeof input.team_number
          ) ||
          !Number.isInteger(suppliedTeam) ||
          suppliedTeam < 1 ||
          suppliedTeam > 4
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

        handicap_source: handicapSource,

        handicap_status: handicapStatus,

        requires_manual_handicap:
          requiresManualHandicap,

        team_number: teamNumber,
      });
    }

    // ========================================================
    // RETURN GAME PREVIEW
    // ========================================================

    return res.json({
      ok: true,

      preview_only: true,

      handicap_setup_complete:
        missingHandicaps.length === 0,

      rules_version: GAME_RULES_VERSION,

      game: {
        format,

        name: definition.name,

        holes: Number(holes),

        players_count: resolvedPlayers.length,

        use_handicap: useHandicap,

        team_based: definition.teamBased,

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
});

export default router;
