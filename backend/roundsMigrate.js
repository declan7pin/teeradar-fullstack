// backend/roundsMigrate.js
import db from "./db.js";

// Creates tables if they don't exist (safe to run every boot)
export async function ensureRoundsTables() {
  const sql = `
    CREATE TABLE IF NOT EXISTS rounds (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,

      course TEXT NOT NULL,
      layout TEXT,
      state TEXT,

      holes INTEGER NOT NULL,
      par_mode TEXT NOT NULL,
      players_count INTEGER NOT NULL DEFAULT 1,
      player_names JSONB NOT NULL DEFAULT '[]'::jsonb,

      created_at TIMESTAMP DEFAULT NOW(),

      CONSTRAINT fk_round_user
        FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS round_holes (
      id SERIAL PRIMARY KEY,
      round_id INTEGER NOT NULL,

      hole_number INTEGER NOT NULL,
      par INTEGER,
      distance_m INTEGER,
      strokes INTEGER,
      putts INTEGER,
      strokes_by_player JSONB NOT NULL DEFAULT '{}'::jsonb,
      putts_by_player JSONB NOT NULL DEFAULT '{}'::jsonb,

      CONSTRAINT fk_round
        FOREIGN KEY (round_id)
        REFERENCES rounds(id)
        ON DELETE CASCADE,

      CONSTRAINT unique_round_hole
        UNIQUE (round_id, hole_number)
    );

    CREATE INDEX IF NOT EXISTS idx_rounds_user
      ON rounds(user_id);

    CREATE INDEX IF NOT EXISTS idx_round_holes_round
      ON round_holes(round_id);

          -- =====================================================
    -- ROUND DURATION TRACKING
    -- =====================================================

    ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;

    ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

    ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS duration_seconds INTEGER;

        ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS duration_source TEXT;

    -- =====================================================
    -- PERSONAL ROUND EXCLUSIONS
    -- Preserve master rounds and other players' scores
    -- =====================================================

    CREATE TABLE IF NOT EXISTS round_user_exclusions (
      round_id INTEGER NOT NULL
        REFERENCES rounds(id) ON DELETE CASCADE,

      user_id INTEGER NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,

      excluded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      PRIMARY KEY (round_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_round_user_exclusions_user
      ON round_user_exclusions(user_id);

    -- Safe upgrades
    ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS players_count INTEGER NOT NULL DEFAULT 1;

    ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS player_names JSONB NOT NULL DEFAULT '[]'::jsonb;

    ALTER TABLE round_holes
      ADD COLUMN IF NOT EXISTS distance_m INTEGER;

    ALTER TABLE round_holes
      ADD COLUMN IF NOT EXISTS strokes_by_player JSONB NOT NULL DEFAULT '{}'::jsonb;

    ALTER TABLE round_holes
      ADD COLUMN IF NOT EXISTS putts_by_player JSONB NOT NULL DEFAULT '{}'::jsonb;

    -- =====================================================
    -- TEERADAR GAME FORMATS
    -- Independent from existing stroke and putt scoring
    -- =====================================================

    CREATE TABLE IF NOT EXISTS round_games (
      round_id INTEGER PRIMARY KEY
        REFERENCES rounds(id) ON DELETE CASCADE,

      game_format TEXT NOT NULL DEFAULT 'stroke_play'
        CHECK (game_format IN (
          'stroke_play',
          'net_stroke_play',
          'stableford',
          'match_play',
          'scramble',
          'ambrose',
          'best_ball',
          'shamble',
          'wolf',
          'vegas'
        )),

      rules_version INTEGER NOT NULL DEFAULT 1,

      use_handicap BOOLEAN NOT NULL DEFAULT FALSE,

      settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,

      course_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- =====================================================
    -- GAME PLAYERS AND HANDICAP SNAPSHOTS
    -- =====================================================

    CREATE TABLE IF NOT EXISTS round_game_players (
      round_id INTEGER NOT NULL
        REFERENCES round_games(round_id) ON DELETE CASCADE,

      player_number INTEGER NOT NULL
        CHECK (player_number BETWEEN 1 AND 4),

      user_id INTEGER
        REFERENCES users(id) ON DELETE SET NULL,

      player_name TEXT NOT NULL,

      handicap_snapshot NUMERIC(5,2),

      playing_handicap INTEGER,

      handicap_source TEXT NOT NULL DEFAULT 'none'
        CHECK (handicap_source IN (
          'teeradar',
          'manual',
          'none'
        )),

      team_number INTEGER
        CHECK (
          team_number IS NULL
          OR team_number BETWEEN 1 AND 4
        ),

      settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      PRIMARY KEY (round_id, player_number)
    );

    -- =====================================================
    -- GAME-SPECIFIC HOLE DATA
    -- =====================================================

    CREATE TABLE IF NOT EXISTS round_game_holes (
      round_id INTEGER NOT NULL
        REFERENCES round_games(round_id) ON DELETE CASCADE,

      hole_number INTEGER NOT NULL
        CHECK (hole_number BETWEEN 1 AND 18),

      team_scores JSONB NOT NULL DEFAULT '{}'::jsonb,

      player_game_data JSONB NOT NULL DEFAULT '{}'::jsonb,

      hole_game_data JSONB NOT NULL DEFAULT '{}'::jsonb,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      PRIMARY KEY (round_id, hole_number)
    );

    -- =====================================================
    -- GAME FORMAT INDEXES
    -- =====================================================

    CREATE INDEX IF NOT EXISTS idx_round_games_format
      ON round_games(game_format);

    CREATE INDEX IF NOT EXISTS idx_round_game_players_user
      ON round_game_players(user_id);
  `;

  await db.query(sql);

  console.log("✅ Rounds tables ready (rounds, round_holes)");
    console.log("✅ Personal round exclusions table ready");

  console.log(
    "✅ Game format tables ready (round_games, round_game_players, round_game_holes)"
  );
}

/**
 * Scorecard template + pending + contribution history tables
 */
export async function ensureScorecardTemplatesTables() {
  const LOCK_KEY = 246813579;

  const lockRes = await db.query(
    "SELECT pg_try_advisory_lock($1) AS locked;",
    [LOCK_KEY]
  );

  if (!lockRes.rows?.[0]?.locked) {
    console.log("ℹ️ scorecard template migration already running elsewhere");
    return;
  }

  try {
    const sql = `
      -- Approved templates (global)
      CREATE TABLE IF NOT EXISTS scorecard_courses (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        state TEXT NOT NULL,
        holes INTEGER NOT NULL,
        pars_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        dists_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        green_points_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE (name, state, holes)
      );

      CREATE INDEX IF NOT EXISTS scorecard_courses_state_idx
        ON scorecard_courses (state);

      CREATE UNIQUE INDEX IF NOT EXISTS scorecard_courses_uq_lower
        ON scorecard_courses (LOWER(name), state, holes);

      -- Pending submissions
      CREATE TABLE IF NOT EXISTS courses_pending (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        state TEXT NOT NULL,
        holes INTEGER NOT NULL,
        pars_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        dists_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        green_points_json JSONB NOT NULL DEFAULT '[]'::jsonb,

        submitted_by_user_id INTEGER,
        submitted_by_email TEXT,

        created_at TIMESTAMPTZ DEFAULT now(),
        approved_at TIMESTAMPTZ,
        approved_by_user_id INTEGER,
        approved_by_email TEXT,
        rejected_at TIMESTAMPTZ,
        rejected_by_user_id INTEGER,
        rejected_by_email TEXT,
        reject_reason TEXT
      );

      CREATE INDEX IF NOT EXISTS courses_pending_state_idx
        ON courses_pending (state);

      CREATE INDEX IF NOT EXISTS courses_pending_created_idx
        ON courses_pending (created_at DESC);

      -- Safe upgrades
      ALTER TABLE scorecard_courses
        ADD COLUMN IF NOT EXISTS green_points_json JSONB NOT NULL DEFAULT '[]'::jsonb;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS green_points_json JSONB NOT NULL DEFAULT '[]'::jsonb;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS submitted_by_user_id INTEGER;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS submitted_by_email TEXT;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS approved_by_user_id INTEGER;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS approved_by_email TEXT;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS rejected_by_user_id INTEGER;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS rejected_by_email TEXT;

      ALTER TABLE courses_pending
        ADD COLUMN IF NOT EXISTS reject_reason TEXT;

      -- ONLY create this AFTER rejected_at exists
      CREATE UNIQUE INDEX IF NOT EXISTS courses_pending_uq_open
        ON courses_pending (name, state, holes)
        WHERE approved_at IS NULL AND rejected_at IS NULL;

      -- Contributor history
      CREATE TABLE IF NOT EXISTS scorecard_course_contributions (
        id BIGSERIAL PRIMARY KEY,
        action TEXT NOT NULL,
        name TEXT NOT NULL,
        state TEXT NOT NULL,
        holes INTEGER NOT NULL,

        pending_id BIGINT,
        approved_course_id BIGINT,

        actor_user_id INTEGER,
        actor_email TEXT,

        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS scorecard_contrib_lookup_idx
        ON scorecard_course_contributions (
          LOWER(name),
          state,
          holes,
          created_at DESC
        );
    `;

    await db.query(sql);

    console.log("✅ scorecard templates tables ready");
  } finally {
    await db.query("SELECT pg_advisory_unlock($1);", [LOCK_KEY]);
  }
}
