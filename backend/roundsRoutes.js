// backend/roundsRoutes.js
import express from "express";
import db from "./db.js";
import {
  getFinishedIndividualGames
} from "./gameStats.js";
import { requireAuth } from "./auth.js";

// ✅ ADDED: record round_played into Postgres analytics
import { recordEvent } from "./analytics.js";

// ✅ Push notification when a friend starts a round
import { sendMobilePushToEmail } from "./pushRoutes.js";

// ✅ OPTIONAL: email admin when a new course is submitted
import { Resend } from "resend";

const router = express.Router();
router.use(express.json());
// ============================================================
// PROTECT EXISTING STROKE PLAY SCORING AND STATISTICS
// ============================================================

function legacyRoundOnly(roundIdSql) {

  return `NOT EXISTS (
    SELECT 1
    FROM round_games game_guard
    WHERE game_guard.round_id = ${roundIdSql}
      AND game_guard.game_format <> 'stroke_play'
  )`;

}
// -------------------------------------------------
// TeeRadar — Standardise club names
// -------------------------------------------------
function normaliseClubName(value) {
  if (value == null) return null;

  const club = String(value).trim();
  if (!club) return null;

  const key = club.toLowerCase().replace(/\s+/g, "");

  const clubNames = {
    dr: "Driver",
    driver: "Driver",

    pw: "Pitching Wedge",
    pitchingwedge: "Pitching Wedge",

    gw: "Gap Wedge",
    gapwedge: "Gap Wedge",

    sw: "Sand Wedge",
    sandwedge: "Sand Wedge",

    lw: "Lob Wedge",
    lobwedge: "Lob Wedge",

    pt: "Putter",
    putter: "Putter"
  };

  if (clubNames[key]) {
    return clubNames[key];
  }

  // Woods: 3W -> 3 Wood
  const wood = key.match(/^(\d+)(w|wood)$/);
  if (wood) return `${wood[1]} Wood`;

  // Irons: 7i -> 7 Iron
  const iron = key.match(/^(\d+)(i|iron)$/);
  if (iron) return `${iron[1]} Iron`;

  // Hybrids: 4H -> 4 Hybrid
  const hybrid = key.match(/^(\d+)(h|hybrid)$/);
  if (hybrid) return `${hybrid[1]} Hybrid`;

  // Degree wedges: 56° -> 56° Wedge
  const wedge = key.match(/^(\d{2})(°|deg|°wedge|degreewedge)$/);
  if (wedge) return `${wedge[1]}° Wedge`;

  return club;
}


// -------------------------------------------------
// TeeRadar shot tracking table
// -------------------------------------------------

async function ensureRoundShotsTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS round_shots (
      id BIGSERIAL PRIMARY KEY,
      round_id BIGINT NOT NULL
        REFERENCES rounds(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL,
      player_number INTEGER NOT NULL,
      hole_number INTEGER NOT NULL,
      latitude DOUBLE PRECISION NOT NULL,
      longitude DOUBLE PRECISION NOT NULL,
      club VARCHAR(60),
      shot_type TEXT NOT NULL DEFAULT 'full',
      include_in_average BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT round_shots_player_valid
        CHECK (player_number BETWEEN 1 AND 4),
      CONSTRAINT round_shots_hole_valid
        CHECK (hole_number BETWEEN 1 AND 18),
      CONSTRAINT round_shots_lat_valid
        CHECK (latitude BETWEEN -90 AND 90),
      CONSTRAINT round_shots_lon_valid
        CHECK (longitude BETWEEN -180 AND 180)
    );

    CREATE INDEX IF NOT EXISTS round_shots_lookup_idx
      ON round_shots (
        round_id, user_id, hole_number, created_at, id
      );

    ALTER TABLE round_shots
      ADD COLUMN IF NOT EXISTS shot_type TEXT
      NOT NULL DEFAULT 'full';

    ALTER TABLE round_shots
      ADD COLUMN IF NOT EXISTS include_in_average BOOLEAN
      NOT NULL DEFAULT TRUE;
  `);
}

// -------------------------------------------------
// TeeRadar Ball on Green markers
// One saved marker per golfer, per hole, per round
// -------------------------------------------------
async function ensureRoundShotGreensTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS round_shot_greens (
      round_id BIGINT NOT NULL
        REFERENCES rounds(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL,
      player_number INTEGER NOT NULL,
      hole_number INTEGER NOT NULL,
      shot_id BIGINT NOT NULL
        REFERENCES round_shots(id) ON DELETE CASCADE,
      latitude DOUBLE PRECISION NOT NULL,
      longitude DOUBLE PRECISION NOT NULL,
      distance DOUBLE PRECISION,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (round_id, user_id, hole_number),
      CONSTRAINT round_shot_greens_player_valid
        CHECK (player_number BETWEEN 1 AND 4),
      CONSTRAINT round_shot_greens_hole_valid
        CHECK (hole_number BETWEEN 1 AND 18),
      CONSTRAINT round_shot_greens_lat_valid
        CHECK (latitude BETWEEN -90 AND 90),
      CONSTRAINT round_shot_greens_lon_valid
        CHECK (longitude BETWEEN -180 AND 180)
    );
  `);
}

// -------------------------------------------------
// ✅ OPTIONAL: Admin email alerts (Resend)
// -------------------------------------------------
const resendKey = (process.env.RESEND_API_KEY || "").trim();
const resend = resendKey ? new Resend(resendKey) : null;
const ADMIN_ALERT_EMAIL = (process.env.ADMIN_ALERT_EMAIL || "").trim(); // set to your TeeRadar inbox

async function sendAdminAlert(subject, html) {
  if (!resend || !ADMIN_ALERT_EMAIL) return;
  try {
    await resend.emails.send({
      from: "TeeRadar <no-reply@teeradar.com.au>", // must be a verified sender in Resend
      to: [ADMIN_ALERT_EMAIL],
      subject,
      html,
    });
  } catch (e) {
    console.warn("Admin alert email failed:", e?.message || e);
  }
}

// -------------------------------------------------
// ✅ Admin guard (uses req.isSuperAdmin set in server.js)
// -------------------------------------------------
function requireSuperAdmin(req, res, next) {
  try {
    const email = String(req.user?.email || "").trim().toLowerCase();
    const fn = req.isSuperAdmin;
    const ok = typeof fn === "function" ? !!fn(email) : false;
    if (!ok) return res.status(403).json({ ok: false, error: "forbidden" });
    return next();
  } catch {
    return res.status(403).json({ ok: false, error: "forbidden" });
  }
}

// -------------------------------------------------
// ✅ Normalisers (kept because DB template + pending submissions use them)
// -------------------------------------------------
function normalise(s) {
  return (s || "").toString().trim().toLowerCase();
}

// ✅ NEW: normalise course names so they match DB templates
// Removes trailing "(18 holes)" / "(9 holes)" etc.
function normaliseCourseName(s) {
  let x = (s || "").toString().trim().toLowerCase();

  x = x.replace(/\s*\(\s*\d+\s*holes?\s*\)\s*$/i, "");
  x = x.replace(/\s*\(\s*\d+\s*hole\s*\)\s*$/i, "");

  // ✅ make "front / back" match "front/back"
  x = x.replace(/\s*\/\s*/g, "/");

  // ✅ collapse whitespace
  x = x.replace(/\s+/g, " ").trim();

  return x;
}

async function getTemplateFromDbAnyState(course, holes, layout = null) {
  const baseName = normaliseCourseName(course);
  const layoutName = normaliseCourseName(layout);
  const h = Number(holes);

  if (!baseName || !h) return null;

  const possibleNames = new Set();
  possibleNames.add(baseName);

  if (layoutName) {
    possibleNames.add(normaliseCourseName(`${baseName} - ${layoutName}`));
    possibleNames.add(normaliseCourseName(`${baseName}-${layoutName}`));
  }

  const { rows } = await db.query(
    `
    SELECT id, name, state, holes, pars_json, dists_json, green_points_json,
       course_rating, slope_rating, tee_colour
FROM scorecard_courses
    WHERE holes = $1
    ORDER BY updated_at DESC NULLS LAST, id DESC;
    `,
    [h]
  );

  const matches = (rows || []).filter((r) => {
    const n = normaliseCourseName(r.name);
    return possibleNames.has(n);
  });

  if (matches.length !== 1) {
    console.log("⚠️ getTemplateFromDbAnyState no single match:", {
      course,
      layout,
      holes: h,
      possibleNames: Array.from(possibleNames),
      matches: matches.map((m) => ({
        id: m.id,
        name: m.name,
        state: m.state,
        holes: m.holes,
      })),
    });
    return null;
  }

  const match = matches[0];

  return {
    id: match.id,
    name: match.name,
    state: match.state,
    holes: match.holes,
    pars: Array.isArray(match.pars_json) ? match.pars_json : null,
   dists: Array.isArray(match.dists_json) ? match.dists_json : null,
green_points: Array.isArray(match.green_points_json)
  ? match.green_points_json
  : [],
course_rating: match.course_rating,
    slope_rating: match.slope_rating,
    tee_colour: match.tee_colour,
  };
}

// -------------------------------------------------
// ✅ NEW: Multi-player helpers (only adds support; doesn't break existing)
// -------------------------------------------------
function clampPlayers(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 1;
  return Math.max(1, Math.min(4, Math.floor(x)));
}

function cleanPlayerMap(obj) {
  if (!obj || typeof obj !== "object") return {};
  const out = {};
  for (let i = 1; i <= 4; i++) {
    const v = obj[String(i)];
    if (v === null || typeof v === "undefined" || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n)) out[String(i)] = n;
  }
  return out;
}

function cleanPlayerUserIds(arr, playersCount, ownerUserId) {
  const count = clampPlayers(playersCount);
  const out = new Array(count).fill(null);

  if (Array.isArray(arr)) {
    for (let i = 0; i < count; i++) {
      const raw = arr[i];

      if (
        raw === null ||
        typeof raw === "undefined" ||
        raw === ""
      ) {
        continue;
      }

      const id = Number(raw);

      if (
        Number.isFinite(id) &&
        id > 0
      ) {
        out[i] = id;
      }
    }
  }

  // Player 1 is always the logged-in owner.
  const ownerId = Number(ownerUserId);

  if (Number.isFinite(ownerId) && ownerId > 0) {
    out[0] = ownerId;
  }

  return out;
}

// -------------------------------------------------
// ✅ ensure rounds.player_names exists (Postgres)
// -------------------------------------------------
async function ensurePlayerNamesColumn() {
  try {
    await db.query(`
      ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS player_names jsonb DEFAULT '[]'::jsonb;
    `);
  } catch (e) {
    console.warn("ensurePlayerNamesColumn failed:", e?.message || e);
  }
}

async function ensureScorecardRatingColumns() {
  try {
    await db.query(`
      ALTER TABLE scorecard_courses
      ADD COLUMN IF NOT EXISTS course_rating numeric(4,1),
      ADD COLUMN IF NOT EXISTS slope_rating integer,
      ADD COLUMN IF NOT EXISTS tee_colour text;

      ALTER TABLE courses_pending
      ADD COLUMN IF NOT EXISTS course_rating numeric(4,1),
      ADD COLUMN IF NOT EXISTS slope_rating integer,
      ADD COLUMN IF NOT EXISTS tee_colour text;
    `);
  } catch (e) {
    console.warn("ensureScorecardRatingColumns failed:", e?.message || e);
  }
}

async function ensureTeeRadarHandicapColumns() {
  try {
    await db.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS teeradar_handicap numeric(5,1),
      ADD COLUMN IF NOT EXISTS teeradar_handicap_status text DEFAULT 'provisional',
      ADD COLUMN IF NOT EXISTS teeradar_handicap_rounds integer DEFAULT 0,
      ADD COLUMN IF NOT EXISTS teeradar_handicap_trend numeric(5,1),
      ADD COLUMN IF NOT EXISTS teeradar_handicap_updated_at timestamptz;
    `);
  } catch (e) {
    console.warn("ensureTeeRadarHandicapColumns failed:", e?.message || e);
  }
}

async function ensureSharedRoundColumns() {
  try {
    await db.query(`
      ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS player_user_ids jsonb DEFAULT '[]'::jsonb;

      ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS shared_upcoming_round_id integer;

      ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS linked_master_round_id integer;

      ALTER TABLE rounds
      ADD COLUMN IF NOT EXISTS linked_player_number integer;

      CREATE UNIQUE INDEX IF NOT EXISTS rounds_linked_master_user_unique
      ON rounds (linked_master_round_id, user_id)
      WHERE linked_master_round_id IS NOT NULL;
    `);
  } catch (e) {
    console.warn("ensureSharedRoundColumns failed:", e?.message || e);
  }
}

// -------------------------------------------------
// ✅ Shared scorecard participants
//
// ONE master round exists in rounds.
// Every TeeRadar account playing in that round gets
// one row here pointing to the SAME round_id.
// -------------------------------------------------
async function ensureRoundParticipantsTable() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS round_participants (
        id bigserial PRIMARY KEY,

        round_id bigint NOT NULL
          REFERENCES rounds(id)
          ON DELETE CASCADE,

        user_id bigint NOT NULL
          REFERENCES users(id)
          ON DELETE CASCADE,

        player_number integer NOT NULL,

        created_at timestamptz
          NOT NULL DEFAULT now(),

        UNIQUE (round_id, user_id),
        UNIQUE (round_id, player_number)
      );

      CREATE INDEX IF NOT EXISTS
        round_participants_user_round_idx
      ON round_participants (user_id, round_id);
    `);
  } catch (e) {
    console.warn(
      "ensureRoundParticipantsTable failed:",
      e?.message || e
    );

    throw e;
  }
}


// -------------------------------------------------
// ✅ Register every TeeRadar player against ONE
// shared master scorecard.
// -------------------------------------------------
async function registerRoundParticipants({
  roundId,
  ownerUserId,
  playerUserIds,
  playersCount,
}) {
  await ensureRoundParticipantsTable();

  const rid = Number(roundId);
  const ownerId = Number(ownerUserId);
  const count = clampPlayers(playersCount);

  if (
    !Number.isFinite(rid) ||
    rid <= 0 ||
    !Number.isFinite(ownerId) ||
    ownerId <= 0
  ) {
    return;
  }

  const ids = cleanPlayerUserIds(
    playerUserIds,
    count,
    ownerId
  );

  for (let i = 0; i < ids.length; i++) {
    const uid = Number(ids[i]);

    // Guest players have no TeeRadar user ID.
    if (
      !Number.isFinite(uid) ||
      uid <= 0
    ) {
      continue;
    }

    const playerNumber = i + 1;

    await db.query(
      `
      INSERT INTO round_participants (
        round_id,
        user_id,
        player_number
      )
      VALUES ($1, $2, $3)

      ON CONFLICT (round_id, user_id)
      DO UPDATE SET
        player_number =
          EXCLUDED.player_number;
      `,
      [
        rid,
        uid,
        playerNumber,
      ]
    );
  }
}

// -------------------------------------------------
// ✅ "complete" heuristic to count a round as played
// -------------------------------------------------
function isCompleteFromPayload(holesArr, holesCount) {
  if (!Array.isArray(holesArr)) return false;
  if (!Number.isFinite(Number(holesCount))) return false;

  if (holesArr.length < Number(holesCount)) return false;

  const strokesByHole = new Map();

  for (const h of holesArr) {
    const holeNum = Number(h?.hole_number ?? h?.hole ?? h?.number);
    if (!Number.isFinite(holeNum) || holeNum <= 0) continue;

    const strokesMap = cleanPlayerMap(h?.strokes_by_player || h?.strokesByPlayer || {});
    let strokesVal =
      typeof strokesMap["1"] !== "undefined"
        ? strokesMap["1"]
        : h?.strokes === null || typeof h?.strokes === "undefined" || h?.strokes === ""
          ? null
          : Number(h.strokes);

    strokesByHole.set(holeNum, Number.isFinite(Number(strokesVal)) ? Number(strokesVal) : null);
  }

  for (let i = 1; i <= Number(holesCount); i++) {
    const v = strokesByHole.get(i);
    if (!Number.isFinite(v)) return false;
  }

  return true;
}

// -------------------------------------------------
// ✅ Scorecard templates in DB (APPROVED only)
// -------------------------------------------------
async function getTemplateFromDb(course, state, holes) {
  const nameNorm = normaliseCourseName(course);
  const st = String(state || "").trim().toUpperCase();
  const h = Number(holes);

  const { rows } = await db.query(
    `
   SELECT id, name, state, holes, pars_json, dists_json, green_points_json,
       course_rating, slope_rating, tee_colour
FROM scorecard_courses
WHERE LOWER(name) = $1 AND state = $2 AND holes = $3
    LIMIT 1;
    `,
    [nameNorm, st, h]
  );

  if (!rows.length) return null;

  const r = rows[0];
  const pars = Array.isArray(r.pars_json) ? r.pars_json : null;
const dists = Array.isArray(r.dists_json) ? r.dists_json : null;
const greenPoints = Array.isArray(r.green_points_json)
  ? r.green_points_json
  : [];

  return {
  id: r.id,
  name: r.name,
  state: r.state,
  holes: r.holes,
  pars,
  dists,
  green_points: greenPoints,
  course_rating: r.course_rating,
  slope_rating: r.slope_rating,
  tee_colour: r.tee_colour,
};
}

function isCompleteTemplateArrays(pars, dists, holes) {
  if (!Array.isArray(pars) || pars.length !== holes) return false;
  if (!Array.isArray(dists) || dists.length !== holes) return false;

  for (let i = 0; i < holes; i++) {
    const p = Number(pars[i]);
    const d = Number(dists[i]);
    if (!Number.isFinite(p) || p < 3 || p > 6) return false;
    if (!Number.isFinite(d) || d < 40 || d > 800) return false;
  }
  return true;
}

function isCompleteParsArray(pars, holes) {
  if (!Array.isArray(pars)) return false;
  if (pars.length !== Number(holes)) return false;

  for (let i = 0; i < Number(holes); i++) {
    const p = Number(pars[i]);

    if (
      !Number.isFinite(p) ||
      p < 3 ||
      p > 6
    ) {
      return false;
    }
  }

  return true;
}
async function getTemplateFromDbLoose(course, state, holes) {
  const wanted = normaliseCourseName(course);
  const st = String(state || "").trim().toUpperCase();
  const h = Number(holes);

  if (!wanted || !st || !h) return null;

  const { rows } = await db.query(
    `
   SELECT id, name, state, holes, pars_json, dists_json, green_points_json,
       course_rating, slope_rating, tee_colour
FROM scorecard_courses
WHERE state = $1 AND holes = $2
    ORDER BY updated_at DESC NULLS LAST, id DESC;
    `,
    [st, h]
  );

  const match = (rows || []).find((r) => normaliseCourseName(r.name) === wanted);
  if (!match) return null;

  return {
    id: match.id,
    name: match.name,
    state: match.state,
    holes: match.holes,
    pars: Array.isArray(match.pars_json) ? match.pars_json : null,
    dists: Array.isArray(match.dists_json) ? match.dists_json : null,
    green_points: Array.isArray(match.green_points_json)
  ? match.green_points_json
  : [],
        course_rating: match.course_rating,
    slope_rating: match.slope_rating,
    tee_colour: match.tee_colour,
  };
}

function splitLayoutParts(layout) {
  return String(layout || "")
    .split("/")
    .map((x) => String(x || "").trim())
    .filter(Boolean);
}

async function getNineHoleTemplateForLayout(course, state, layoutPart) {
  const wantedCourse = normaliseCourseName(course);
  const wantedPart = String(layoutPart || "").trim().toLowerCase();
  const st = String(state || "").trim().toUpperCase();

  if (!wantedCourse || !wantedPart || !st) return null;

  const { rows } = await db.query(
    `
    SELECT id, name, state, holes, pars_json, dists_json, green_points_json,
       course_rating, slope_rating, tee_colour
FROM scorecard_courses
WHERE state = $1 AND holes = 9
    ORDER BY updated_at DESC NULLS LAST, id DESC;
    `,
    [st]
  );

  const match = (rows || []).find((r) => {
    const n = normaliseCourseName(r.name);
    return n.includes(wantedCourse) && n.includes(wantedPart);
  });

  if (!match) return null;

  return {
    id: match.id,
    name: match.name,
    state: match.state,
    holes: match.holes,
    pars: Array.isArray(match.pars_json) ? match.pars_json : null,
    dists: Array.isArray(match.dists_json) ? match.dists_json : null,
    green_points: Array.isArray(match.green_points_json)
  ? match.green_points_json
  : [],
    course_rating: match.course_rating,
    slope_rating: match.slope_rating,
    tee_colour: match.tee_colour,
  };
}
// -------------------------------------------------
// Helpers
// -------------------------------------------------
async function getRoundOwner(roundId) {
  const { rows } = await db.query(
    `
    SELECT
      id, user_id, course, layout, state, holes, par_mode,
players_count, player_names, player_user_ids,
shared_upcoming_round_id,
linked_master_round_id,
linked_player_number
    FROM rounds
WHERE id = $1
  AND ${legacyRoundOnly("rounds.id")}
LIMIT 1;
    `,
    [Number(roundId)]
  );
  return rows[0] || null;
}

async function getRoundWithHoles(roundId) {
  const roundRow = await db.query(
    `
    SELECT id, user_id, course, layout, state, holes, par_mode, created_at,
   players_count, player_names, player_user_ids,
   shared_upcoming_round_id,
   linked_master_round_id,
linked_player_number,
finished_at
    FROM rounds
WHERE id = $1
  AND ${legacyRoundOnly("rounds.id")}
LIMIT 1;
    `,
    [Number(roundId)]
  );

  if (!roundRow.rows.length) return null;

  const holesRows = await db.query(
    `
    SELECT hole_number, par, distance_m, strokes, putts,
           strokes_by_player, putts_by_player
    FROM round_holes
    WHERE round_id = $1
    ORDER BY hole_number ASC;
    `,
    [Number(roundId)]
  );

  return { round: roundRow.rows[0], holes: holesRows.rows || [] };
}

// -------------------------------------------------
// ✅ Shared live round permissions
// Owner OR a TeeRadar player attached to the round
// can open and score the same live scorecard.
// -------------------------------------------------
async function canUserAccessRound(roundId, userId) {
  const rid = Number(roundId);
  const uid = Number(userId);

  if (
    !Number.isFinite(rid) ||
    rid <= 0 ||
    !Number.isFinite(uid) ||
    uid <= 0
  ) {
    return false;
  }

  await ensureRoundParticipantsTable();

  const { rows } = await db.query(
    `
    SELECT 1
    FROM rounds r

    LEFT JOIN round_participants rp
      ON rp.round_id = r.id
      AND rp.user_id = $2

    WHERE r.id = $1
  AND ${legacyRoundOnly("r.id")}

  AND (
    r.user_id = $2
    OR rp.user_id = $2
  )

    LIMIT 1;
    `,
    [
      rid,
      uid,
    ]
  );

  return rows.length > 0;
}

// -------------------------------------------------
// ✅ Viewer relationship to ONE shared master round
//
// Returns:
// - can_access
// - is_owner
// - player_number
//
// ONE round stays in rounds.
// round_participants tells us which player slot belongs
// to the logged-in TeeRadar account.
// -------------------------------------------------
async function getRoundViewerAccess(
  roundId,
  userId
) {
  const rid = Number(roundId);
  const uid = Number(userId);

  if (
    !Number.isFinite(rid) ||
    rid <= 0 ||
    !Number.isFinite(uid) ||
    uid <= 0
  ) {
    return {
      can_access: false,
      is_owner: false,
      player_number: null,
    };
  }

  await ensureRoundParticipantsTable();

  const { rows } = await db.query(
    `
    SELECT
      r.user_id AS owner_user_id,

      CASE
        WHEN r.user_id = $2
          THEN TRUE
        ELSE FALSE
      END AS is_owner,

      COALESCE(
        rp.player_number,
        CASE
          WHEN r.user_id = $2
            THEN 1
          ELSE NULL
        END
      ) AS player_number

    FROM rounds r

    LEFT JOIN round_participants rp
      ON rp.round_id = r.id
      AND rp.user_id = $2

    WHERE r.id = $1
  AND ${legacyRoundOnly("r.id")}

  AND (
    r.user_id = $2
    OR rp.user_id = $2
  )

    LIMIT 1;
    `,
    [
      rid,
      uid,
    ]
  );

  if (!rows.length) {
    return {
      can_access: false,
      is_owner: false,
      player_number: null,
    };
  }

  const row =
    rows[0];

  return {
    can_access: true,
    is_owner:
      row.is_owner === true ||
      String(row.is_owner).toLowerCase() ===
        "true",

    player_number:
      Number.isFinite(
        Number(row.player_number)
      )
        ? Number(row.player_number)
        : null,
  };
}
// -------------------------------------------------
// ✅ Notify accepted friends when a golfer starts a round
// -------------------------------------------------
async function notifyFriendsRoundStarted({
  userId,
  roundId,
  course,
  layout,
}) {
  try {
    const golferRes = await db.query(
      `
      SELECT
        id,
        email,
        COALESCE(
          NULLIF(display_name, ''),
          split_part(email, '@', 1)
        ) AS name
      FROM users
      WHERE id = $1
      LIMIT 1;
      `,
      [Number(userId)]
    );

    const golfer = golferRes.rows[0];

    if (!golfer) {
      console.warn("FRIEND_STARTED_ROUND: golfer not found", {
        userId,
        roundId,
      });
      return;
    }

    const golferName =
      String(golfer.name || "").trim() || "Your friend";

    const friendsRes = await db.query(
      `
      SELECT DISTINCT
        u.id,
        u.email
      FROM user_friends uf
      JOIN users u
        ON u.id = CASE
          WHEN uf.requester_user_id = $1
            THEN uf.addressee_user_id
          ELSE uf.requester_user_id
        END
      WHERE uf.status = 'accepted'
        AND (
          uf.requester_user_id = $1
          OR uf.addressee_user_id = $1
        );
      `,
      [Number(userId)]
    );

    const friends = friendsRes.rows || [];

    if (!friends.length) {
      console.log("FRIEND_STARTED_ROUND: no accepted friends", {
        userId,
        roundId,
      });
      return;
    }

    const courseName =
      String(course || "").trim() || "their course";

    const layoutName =
      String(layout || "").trim();

    const locationText = layoutName
      ? `${courseName} (${layoutName})`
      : courseName;

    for (const friend of friends) {
      const friendEmail =
        String(friend.email || "").trim().toLowerCase();

      if (!friendEmail) continue;

      try {
        await sendMobilePushToEmail(friendEmail, {
  title: `${golferName} has started a round`,
  body: `${golferName} has started playing at ${locationText}. Tap to follow their live scorecard.`,
  url: `/friend-live-round.html?roundId=${encodeURIComponent(roundId)}&friendUserId=${encodeURIComponent(userId)}`,
  type: "FRIEND_STARTED_ROUND",
  meta: {
    roundId: String(roundId),
    friendUserId: String(userId),
  },
});

        console.log("✅ FRIEND_STARTED_ROUND push sent", {
          to: friendEmail,
          golferUserId: userId,
          roundId,
        });
      } catch (pushErr) {
        console.warn(
          "FRIEND_STARTED_ROUND push failed:",
          pushErr?.message || pushErr
        );
      }
    }
  } catch (err) {
    console.warn(
      "notifyFriendsRoundStarted failed:",
      err?.message || err
    );
  }
}

function isValidEmail(v) {
  const s = String(v || "").trim();
  if (!s) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}
function normaliseStateCode(v) {
  const s = String(v || "").trim().toUpperCase();
  const allowed = new Set(["WA", "NT", "QLD", "NSW", "VIC", "SA", "TAS", "ACT"]);
  return allowed.has(s) ? s : "";
}
function handicapDiffFromRound(row) {
  const holes = Number(row.holes || 0);
  const score = Number(row.total_score || 0);
  const par = Number(row.total_par || 0);
  const holesEntered = Number(row.holes_entered || 0);

  if (![9, 18].includes(holes)) {
    return null;
  }

  if (holesEntered < holes) {
    return null;
  }

  if (!Number.isFinite(score) || score <= 0) {
    return null;
  }

  if (!Number.isFinite(par) || par <= 0) {
    return null;
  }

  const courseRating = Number(row.course_rating);
  const slopeRating = Number(row.slope_rating);

  // ---------------------------------------------
  // Course rating + slope calculation
  // ---------------------------------------------
  if (
    Number.isFinite(courseRating) &&
    courseRating > 20 &&
    Number.isFinite(slopeRating) &&
    slopeRating >= 55 &&
    slopeRating <= 155
  ) {
    let adjustedScore = score;
    let adjustedRating = courseRating;

    if (holes === 9) {
      // Convert the SCORE to an 18-hole equivalent.
      adjustedScore = score * 2;

      /*
       * TeeRadar currently has a mixture of possible
       * 9-hole rating formats.
       *
       * A rating around 30–40 is genuinely a 9-hole rating
       * and should be doubled.
       *
       * A rating around 60–80 is already an 18-hole-style
       * rating and MUST NOT be doubled.
       */
      adjustedRating =
        courseRating < 50
          ? courseRating * 2
          : courseRating;
    }

    return (
      (adjustedScore - adjustedRating) *
      113 /
      slopeRating
    );
  }

  // ---------------------------------------------
  // Fallback when rating/slope isn't available
  // ---------------------------------------------
  const diff = score - par;

  return holes === 9
    ? diff * 2
    : diff;
}
async function recalculateTeeRadarHandicap(userId) {
  await ensureTeeRadarHandicapColumns();

  const { rows: legacyRows } =
  await db.query(
    `
    SELECT
      r.id,
      r.holes,
      r.course,
      r.state,
      r.created_at,

      COALESCE(
        SUM(
          CASE
            WHEN viewer.player_number = 1
              THEN COALESCE(
                rh.strokes,
                (
                  rh.strokes_by_player
                    ->> '1'
                )::int
              )

            ELSE (
              rh.strokes_by_player
                ->> viewer.player_number::text
            )::int
          END
        ),
        0
      )::int AS total_score,

      COALESCE(
        SUM(
          CASE
            WHEN (
              CASE
                WHEN viewer.player_number = 1
                  THEN COALESCE(
                    rh.strokes,
                    (
                      rh.strokes_by_player
                        ->> '1'
                    )::int
                  )

                ELSE (
                  rh.strokes_by_player
                    ->> viewer.player_number::text
                )::int
              END
            ) IS NOT NULL

            THEN rh.par
            ELSE NULL
          END
        ),
        0
      )::int AS total_par,

      COUNT(
        CASE
          WHEN (
            CASE
              WHEN viewer.player_number = 1
                THEN COALESCE(
                  rh.strokes,
                  (
                    rh.strokes_by_player
                      ->> '1'
                  )::int
                )

              ELSE (
                rh.strokes_by_player
                  ->> viewer.player_number::text
              )::int
            END
          ) IS NOT NULL

          THEN 1
        END
      )::int AS holes_entered,

      sc.course_rating,
      sc.slope_rating

    FROM rounds r

    JOIN LATERAL (
      SELECT
        COALESCE(
          rp.player_number,
          CASE
            WHEN r.user_id = $1
              THEN 1
            ELSE NULL
          END
        ) AS player_number

      FROM (
        SELECT 1
      ) dummy

      LEFT JOIN round_participants rp
        ON rp.round_id = r.id
        AND rp.user_id = $1

      LIMIT 1
    ) viewer
      ON viewer.player_number
        IS NOT NULL

    JOIN round_holes rh
      ON rh.round_id = r.id

    LEFT JOIN scorecard_courses sc
      ON LOWER(sc.name) =
        LOWER(r.course)

      AND sc.state =
        r.state

      AND sc.holes =
        r.holes

    WHERE
  r.linked_master_round_id
    IS NULL

  AND ${legacyRoundOnly("r.id")}

  AND (
    r.user_id = $1

        OR EXISTS (
          SELECT 1
          FROM round_participants rp2
          WHERE
            rp2.round_id = r.id
            AND rp2.user_id = $1
        )
      )

    GROUP BY
      r.id,
      viewer.player_number,
      sc.course_rating,
      sc.slope_rating

    ORDER BY
      r.created_at DESC

    LIMIT 50;
    `,
    [
      Number(userId),
    ]
  );

  // ============================================================
// INCLUDE COMPLETED INDIVIDUAL GAME FORMATS
// ============================================================

// Read individual game data separately from legacy Stroke Play.

const individualGames =
  await getFinishedIndividualGames(
    db,
    userId
  );

const individualRows = individualGames
  .filter(g => g.handicap_eligible === true)
  .map(g => ({
    id: g.id,

    holes: g.holes_count,

    course: g.course,
    state: g.state,

    created_at: g.created_at,

    total_score: g.total_score,
    total_par: g.total_par,

    holes_entered: g.holes_entered,

    course_rating: g.course_rating,
    slope_rating: g.slope_rating
  }));

// Combine both sources chronologically.
// Preserve the existing behaviour when no eligible games exist.

const rows = individualRows.length
  ? [
      ...(legacyRows || []),
      ...individualRows
    ]
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() -
          new Date(a.created_at).getTime()
      )
      .slice(0, 50)
  : legacyRows;

  const played = (rows || [])
    .map((r) => ({
      id: r.id,
      date: new Date(r.created_at || 0).getTime(),
      diff: handicapDiffFromRound(r),
    }))
    .filter((r) => Number.isFinite(r.diff))
    .sort((a, b) => b.date - a.date);
  console.log("🏌️ HANDICAP DEBUG", {
  userId,
  rawRounds: (rows || []).map((r) => ({
    id: r.id,
    course: r.course,
    state: r.state,
    holes: r.holes,
    total_score: r.total_score,
    total_par: r.total_par,
    holes_entered: r.holes_entered,
    course_rating: r.course_rating,
    slope_rating: r.slope_rating,
  })),
  played,
});

  if (!played.length) {
    await db.query(
      `
      UPDATE users
      SET
        teeradar_handicap = NULL,
        teeradar_handicap_status = 'provisional',
        teeradar_handicap_rounds = 0,
        teeradar_handicap_trend = NULL,
        teeradar_handicap_updated_at = now()
      WHERE id = $1;
      `,
      [Number(userId)]
    );

    return {
      handicap: null,
      status: "provisional",
      rounds: 0,
      trend: null,
    };
  }

  const recent20 = played.slice(0, 20);

  const bestCount =
  recent20.length >= 20 ? 8 :
  recent20.length >= 10 ? 4 :
  recent20.length >= 6 ? 2 :
  recent20.length;

  const best = recent20
    .slice()
    .sort((a, b) => Number(a.diff) - Number(b.diff))
    .slice(0, bestCount);

  const avg = best.reduce((sum, r) => sum + Number(r.diff), 0) / best.length;
  console.log("🏌️ HANDICAP RESULT", {
  userId,
  playedCount: played.length,
  bestCount,
  best,
  averageDifferential: avg,
  calculatedHandicap: Number((avg * 0.93).toFixed(1)),
});
  // TeeRadar Handicap V1:
// Uses best recent score differentials.
// 9-hole rounds are already doubled to an 18-hole equivalent.
// 0.93 keeps it close to real handicap behaviour without course rating/slope yet.
const handicap =
  Number((avg * 0.93).toFixed(1));

  const last3 = played.slice(0, 3);
  const prev3 = played.slice(3, 6);

  let trend = null;

if (last3.length >= 3) {
  const lastAvg = last3.reduce((sum, r) => sum + Number(r.diff), 0) / last3.length;

  // Store last 3 average as handicap-style number
  trend =
  Number((lastAvg * 0.93).toFixed(1));
}

  const status = played.length >= 3 ? "confirmed" : "provisional";

  await db.query(
    `
    UPDATE users
    SET
      teeradar_handicap = $2,
      teeradar_handicap_status = $3,
      teeradar_handicap_rounds = $4,
      teeradar_handicap_trend = $5,
      teeradar_handicap_updated_at = now()
    WHERE id = $1;
    `,
    [
      Number(userId),
      handicap,
      status,
      played.length,
      Number.isFinite(Number(trend)) ? trend : null,
    ]
  );

  return {
    handicap,
    status,
    rounds: played.length,
    trend,
  };
}
// -------------------------------------------------
// ✅ Template endpoints
// Mounted at /api/rounds, so:
// - GET  /api/rounds/templates
// - POST /api/rounds/templates/submit/:roundId
// - Admin: GET  /api/rounds/admin/pending-courses
// - Admin: POST /api/rounds/admin/pending-courses/:id/approve
// -------------------------------------------------
router.get("/templates", async (req, res) => {
  try {
  await ensureScorecardRatingColumns();

  const { rows } = await db.query(
      `
      SELECT id, name, state, holes, pars_json, dists_json, green_points_json,
       course_rating, slope_rating, tee_colour, updated_at
FROM scorecard_courses
      ORDER BY state ASC, name ASC, holes ASC;
      `
    );

    return res.json({
      ok: true,
      courses: rows.map((r) => ({
        id: r.id,
        name: r.name,
        state: r.state,
        holes: r.holes,
        pars: Array.isArray(r.pars_json) ? r.pars_json : [],
dists: Array.isArray(r.dists_json) ? r.dists_json : [],
green_points: Array.isArray(r.green_points_json)
  ? r.green_points_json
  : [],
updatedAt: r.updated_at,
        course_rating: r.course_rating,
slope_rating: r.slope_rating,
tee_colour: r.tee_colour,
      })),
    });
  } catch (err) {
    console.error("GET /api/rounds/templates error:", err);
    return res.status(500).json({ ok: false, error: "internal error" });
  }
});

// User submits a course template based on their saved round
router.post("/templates/submit/:roundId", requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const roundId = Number(req.params.roundId);

    if (!userId) return res.status(401).json({ ok: false, error: "unauthorised" });
    if (!Number.isFinite(roundId) || roundId <= 0) {
      return res.status(400).json({ ok: false, error: "invalid round id" });
    }

    const owner = await getRoundOwner(roundId);
    if (!owner) return res.status(404).json({ ok: false, error: "round not found" });
    if (owner.user_id !== userId) return res.status(403).json({ ok: false, error: "forbidden" });

    const holesCount = Number(owner.holes);
    const courseName = String(owner.course || "").trim();
    const stateCode = String(owner.state || "").trim().toUpperCase();

    const { rows } = await db.query(
      `
      SELECT hole_number, par, distance_m
      FROM round_holes
      WHERE round_id = $1
      ORDER BY hole_number ASC;
      `,
      [roundId]
    );

    const pars = new Array(holesCount).fill(null);
    const dists = new Array(holesCount).fill(null);

    for (const r of rows) {
      const i = Number(r.hole_number) - 1;
      if (i < 0 || i >= holesCount) continue;
      pars[i] = r.par === null || typeof r.par === "undefined" ? null : Number(r.par);
      dists[i] =
        r.distance_m === null || typeof r.distance_m === "undefined" ? null : Number(r.distance_m);
    }

    if (!isCompleteParsArray(pars, holesCount)) {
  return res.status(400).json({
    ok: false,
    error: "template_incomplete",
    message: `Every hole needs a valid par. Expected ${holesCount} pars.`,
  });
}

    // If already approved template exists, short-circuit
    const existing = await getTemplateFromDb(courseName, stateCode, holesCount);
    if (existing?.id) {
      return res.json({ ok: true, alreadyApproved: true, courseId: existing.id });
    }

    // ✅ NO DUPES + capture *submitted* email (user must type it)
const nameNorm = normaliseCourseName(courseName);

const submittedEmailRaw = String(req.body?.email || "").trim().toLowerCase();
const submittedEmail = submittedEmailRaw ? submittedEmailRaw : null;

if (!submittedEmail || !isValidEmail(submittedEmail)) {
  return res.status(400).json({
    ok: false,
    error: "email_required",
    message: "Please enter a valid email address before submitting.",
  });
}

    // ✅ IMPORTANT:
    // courses_pending has a PARTIAL unique index for OPEN rows:
    // (name, state, holes) WHERE approved_at IS NULL AND rejected_at IS NULL
    // So ON CONFLICT must include the same WHERE clause.
    const ins = await db.query(
      `
      INSERT INTO courses_pending (
        name, state, holes, pars_json, dists_json,
        submitted_by_user_id, submitted_by_email
      )
      VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)
      ON CONFLICT (name, state, holes)
      WHERE approved_at IS NULL AND rejected_at IS NULL
      DO UPDATE SET
        pars_json = EXCLUDED.pars_json,
        dists_json = EXCLUDED.dists_json,
        submitted_by_user_id = COALESCE(courses_pending.submitted_by_user_id, EXCLUDED.submitted_by_user_id),
        submitted_by_email   = COALESCE(courses_pending.submitted_by_email,   EXCLUDED.submitted_by_email)
      RETURNING id;
      `,
      [
        nameNorm,
        stateCode,
        holesCount,
        JSON.stringify(pars),
        JSON.stringify(dists),
        Number(userId),
        submittedEmail,
      ]
    );

    const pendingId = ins.rows[0]?.id;

    // ✅ contributor history (auto-linked)
    try {
      await db.query(
        `
        INSERT INTO scorecard_course_contributions
          (action, name, state, holes, pending_id, actor_user_id, actor_email)
        VALUES
          ('SUBMITTED', $1, $2, $3, $4, $5, $6);
        `,
        [nameNorm, stateCode, holesCount, Number(pendingId), Number(userId), submittedEmail]
      );
    } catch (e) {
      console.warn("contribution log (SUBMITTED) failed:", e?.message || e);
    }

    await sendAdminAlert(
      `New user course submitted: ${courseName} (${holesCount})`,
      `
        <p><b>New course submitted</b></p>
        <p>
          <b>Name:</b> ${courseName}<br/>
          <b>State:</b> ${stateCode}<br/>
          <b>Holes:</b> ${holesCount}<br/>
          <b>Pending ID:</b> ${pendingId}<br/>
          <b>Submitted by user_id:</b> ${userId}<br/>
<b>User email:</b> ${submittedEmail}
        </p>
        <p>Approve it in Analytics → Pending Courses.</p>
      `
    );

    return res.json({ ok: true, pendingId });
  } catch (err) {
    console.error("POST /api/rounds/templates/submit/:roundId error:", err);
    return res.status(500).json({ ok: false, error: "internal error", detail: err?.message });
  }
});

// Admin: list pending submissions
router.get("/admin/pending-courses", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      `
      SELECT id, name, state, holes, submitted_by_user_id, submitted_by_email, created_at
      FROM courses_pending
      WHERE approved_at IS NULL AND rejected_at IS NULL
      ORDER BY created_at DESC
      LIMIT 500;
      `
    );
    return res.json({ ok: true, pending: rows });
  } catch (err) {
    console.error("GET /api/rounds/admin/pending-courses error:", err);
    return res.status(500).json({ ok: false, error: "internal error" });
  }
});
// ✅ Admin: get ONE pending submission (detail for modal)
router.get("/admin/pending-courses/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const { rows } = await db.query(
      `
      SELECT
        id, name, state, holes,
        pars_json, dists_json,
        submitted_by_user_id, submitted_by_email,
        created_at
      FROM courses_pending
      WHERE id = $1 AND approved_at IS NULL AND rejected_at IS NULL
      LIMIT 1;
      `,
      [id]
    );

    if (!rows.length) return res.status(404).json({ ok: false, error: "not_found" });

    const p = rows[0];

    // ✅ shape matches your frontend normaliser: (data.ok && data.template)
    return res.json({
      ok: true,
      template: {
        id: p.id,
        name: p.name,
        state: p.state,
        holes: p.holes,
        pars: Array.isArray(p.pars_json) ? p.pars_json : [],
        distances_m: Array.isArray(p.dists_json) ? p.dists_json : [], // flat distances array
        submitted_by_user_id: p.submitted_by_user_id,
        submitted_by_email: p.submitted_by_email,
        created_at: p.created_at,
      },
    });
  } catch (err) {
    console.error("GET /api/rounds/admin/pending-courses/:id error:", err);
    return res.status(500).json({ ok: false, error: "internal error" });
  }
});
// -------------------------------------------------
// ✅ Admin: manage APPROVED scorecard courses (edit / delete)
// -------------------------------------------------

// List approved scorecard courses
router.get(
  "/admin/scorecard-courses",
  requireAuth,
  requireSuperAdmin,
  async (req, res) => {
    try {
      await ensureScorecardRatingColumns();

      const { rows } = await db.query(
        `
        SELECT
          sc.id,
          sc.name,
          sc.state,
          sc.holes,
          sc.pars_json,
          sc.dists_json,
          sc.course_rating,
          sc.slope_rating,
          sc.tee_colour,
          sc.green_points_json,
          sc.updated_at,

          COALESCE(
            (
              SELECT COUNT(DISTINCT r.id)::int
              FROM rounds r
WHERE
  ${legacyRoundOnly("r.id")}
  AND UPPER(COALESCE(r.state, '')) =
    UPPER(COALESCE(sc.state, ''))

                AND r.holes = sc.holes

                AND LOWER(
                  TRIM(
                    REGEXP_REPLACE(
                      COALESCE(r.course, ''),
                      '\\s*\$begin:math:text$\\\\s\*\\\\d\+\\\\s\*holes\?\\\\s\*\\$end:math:text$\\s*$',
                      '',
                      'i'
                    )
                  )
                ) =
                LOWER(
                  TRIM(
                    REGEXP_REPLACE(
                      COALESCE(sc.name, ''),
                      '\\s*\$begin:math:text$\\\\s\*\\\\d\+\\\\s\*holes\?\\\\s\*\\$end:math:text$\\s*$',
                      '',
                      'i'
                    )
                  )
                )

                AND EXISTS (
                  SELECT 1
                  FROM round_holes rh
                  WHERE rh.round_id = r.id
                    AND (
                      rh.strokes IS NOT NULL

                      OR (
                        rh.strokes_by_player IS NOT NULL
                        AND rh.strokes_by_player <> '{}'::jsonb
                      )
                    )
                )
            ),
            0
          ) AS scorecards_saved

        FROM scorecard_courses sc

        ORDER BY
          sc.state ASC,
          sc.name ASC,
          sc.holes ASC;
        `
      );

      return res.json({
        ok: true,
        courses: rows,
      });

    } catch (err) {
      console.error(
        "GET /api/rounds/admin/scorecard-courses error:",
        err
      );

      return res.status(500).json({
        ok: false,
        error: "internal error",
        detail: err?.message,
      });
    }
  }
);

// Manually add an approved scorecard course
router.post("/admin/scorecard-courses", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    await ensureScorecardRatingColumns();

    const nameRaw = String(req.body?.name || "").trim();
    const state = normaliseStateCode(req.body?.state);
    const holes = Number(req.body?.holes);

    const pars = Array.isArray(req.body?.pars) ? req.body.pars.map(Number) : [];
    const dists = Array.isArray(req.body?.distances_m)
      ? req.body.distances_m.map(Number)
      : Array.isArray(req.body?.dists)
        ? req.body.dists.map(Number)
        : [];

    const courseRatingRaw = req.body?.course_rating;
    const slopeRatingRaw = req.body?.slope_rating;
    const teeColour = String(req.body?.tee_colour || "").trim() || null;

    const name = normaliseCourseName(nameRaw);

    if (!name) return res.status(400).json({ ok: false, error: "name_required" });
    if (!state) return res.status(400).json({ ok: false, error: "state_required" });
    if (![9, 18].includes(holes)) return res.status(400).json({ ok: false, error: "invalid_holes" });

    if (!isCompleteParsArray(pars, holes)) {
  return res.status(400).json({
    ok: false,
    error: "template_incomplete",
    message: `Every hole needs a valid par. Expected ${holes} pars.`,
  });
}

    const courseRating =
      courseRatingRaw === null || typeof courseRatingRaw === "undefined" || courseRatingRaw === ""
        ? null
        : Number(courseRatingRaw);

    const slopeRating =
      slopeRatingRaw === null || typeof slopeRatingRaw === "undefined" || slopeRatingRaw === ""
        ? null
        : Number(slopeRatingRaw);

    if (courseRating !== null && !Number.isFinite(courseRating)) {
      return res.status(400).json({ ok: false, error: "invalid_course_rating" });
    }

    if (
      slopeRating !== null &&
      (!Number.isFinite(slopeRating) || slopeRating < 55 || slopeRating > 155)
    ) {
      return res.status(400).json({ ok: false, error: "invalid_slope_rating" });
    }

    const up = await db.query(
      `
      INSERT INTO scorecard_courses (
        name, state, holes, pars_json, dists_json,
        course_rating, slope_rating, tee_colour, updated_at
      )
      VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,now())
      ON CONFLICT (name, state, holes)
      DO UPDATE SET
        pars_json = EXCLUDED.pars_json,
        dists_json = EXCLUDED.dists_json,
        course_rating = EXCLUDED.course_rating,
        slope_rating = EXCLUDED.slope_rating,
        tee_colour = EXCLUDED.tee_colour,
        updated_at = now()
      RETURNING
        id, name, state, holes, course_rating, slope_rating, tee_colour, updated_at;
      `,
      [
        name,
        state,
        holes,
        JSON.stringify(pars),
        JSON.stringify(dists),
        Number.isFinite(courseRating) ? courseRating : null,
        Number.isFinite(slopeRating) ? slopeRating : null,
        teeColour,
      ]
    );

    return res.json({ ok: true, course: up.rows[0] });
  } catch (err) {
    console.error("POST /api/rounds/admin/scorecard-courses error:", err);
    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail: err?.message,
    });
  }
});

// Edit an approved scorecard course (name + state)
router.patch("/admin/scorecard-courses/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    await ensureScorecardRatingColumns();

    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const cur = await db.query(
  `
  SELECT
  id,
  name,
  state,
  holes,
  pars_json,
  dists_json,
  course_rating,
  slope_rating,
  tee_colour,
  green_points_json
FROM scorecard_courses
      WHERE id = $1
      LIMIT 1;
      `,
      [id]
    );

    if (!cur.rows.length) {
      return res.status(404).json({ ok: false, error: "not_found" });
    }

    const existing = cur.rows[0];

    const nameRaw = String(req.body?.name || "").trim();
    const stateRaw = String(req.body?.state || "").trim().toUpperCase();
    
    const hasPars =
  Object.prototype.hasOwnProperty.call(req.body || {}, "pars");

const parsRaw = req.body?.pars;

   const hasCourseRating =
  Object.prototype.hasOwnProperty.call(req.body || {}, "course_rating");

const hasSlopeRating =
  Object.prototype.hasOwnProperty.call(req.body || {}, "slope_rating");

const hasTeeColour =
  Object.prototype.hasOwnProperty.call(req.body || {}, "tee_colour");

const hasGreenPoints =
  Object.prototype.hasOwnProperty.call(req.body || {}, "green_points_json");

const courseRatingRaw = req.body?.course_rating;
const slopeRatingRaw = req.body?.slope_rating;
const teeColourRaw = req.body?.tee_colour;

const greenPointsRaw = req.body?.green_points_json;

    const newName = nameRaw
      ? normaliseCourseName(nameRaw)
      : String(existing.name || "").trim();

    const newState = stateRaw
      ? normaliseStateCode(stateRaw)
      : String(existing.state || "").trim().toUpperCase();
      
      const newPars = hasPars
  ? (
      Array.isArray(parsRaw)
        ? parsRaw.map(Number)
        : []
    )
  : (
      Array.isArray(existing.pars_json)
        ? existing.pars_json
        : []
    );
    
    if (!isCompleteParsArray(newPars, Number(existing.holes))) {
  return res.status(400).json({
    ok: false,
    error: "invalid_pars",
    message: `Expected ${existing.holes} valid hole pars.`,
  });
}

    const newCourseRating = hasCourseRating
  ? (
      courseRatingRaw === null ||
      courseRatingRaw === ""
        ? null
        : Number(courseRatingRaw)
    )
  : existing.course_rating;

const newSlopeRating = hasSlopeRating
  ? (
      slopeRatingRaw === null ||
      slopeRatingRaw === ""
        ? null
        : Number(slopeRatingRaw)
    )
  : existing.slope_rating;

const newTeeColour = hasTeeColour
  ? (String(teeColourRaw || "").trim() || null)
  : existing.tee_colour;

const newGreenPoints = hasGreenPoints
  ? greenPointsRaw
  : existing.green_points_json;
    if (hasGreenPoints) {
  if (!Array.isArray(newGreenPoints)) {
    return res.status(400).json({
      ok: false,
      error: "invalid_green_points",
      message: "green_points_json must be an array.",
    });
  }

  if (newGreenPoints.length > Number(existing.holes)) {
    return res.status(400).json({
      ok: false,
      error: "too_many_green_points",
    });
  }

  for (const point of newGreenPoints) {
    const hole = Number(point?.hole);

    if (
      !Number.isFinite(hole) ||
      hole < 1 ||
      hole > Number(existing.holes)
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_green_point_hole",
      });
    }

    for (const key of ["front", "middle", "back"]) {
      if (
        point?.[key] !== null &&
        typeof point?.[key] !== "undefined" &&
        typeof point[key] !== "string"
      ) {
        return res.status(400).json({
          ok: false,
          error: "invalid_green_point_coordinate",
        });
      }
    }
  }
}

    if (!newName) {
      return res.status(400).json({ ok: false, error: "name_required" });
    }

    if (!newState) {
      return res.status(400).json({ ok: false, error: "state_required" });
    }

    if (
  newCourseRating !== null &&
  typeof newCourseRating !== "undefined" &&
  !Number.isFinite(Number(newCourseRating))
) {
  return res.status(400).json({
    ok: false,
    error: "invalid_course_rating",
  });
}

if (
  newSlopeRating !== null &&
  typeof newSlopeRating !== "undefined" &&
  (
    !Number.isFinite(Number(newSlopeRating)) ||
    Number(newSlopeRating) < 55 ||
    Number(newSlopeRating) > 155
  )
) {
  return res.status(400).json({
    ok: false,
    error: "invalid_slope_rating",
  });
}

    try {
      const up = await db.query(
        `
        UPDATE scorecard_courses
SET
  name = $2,
  state = $3,
  pars_json = $4::jsonb,
  course_rating = $5,
  slope_rating = $6,
  tee_colour = $7,
  green_points_json = $8::jsonb,
  updated_at = now()
WHERE id = $1
        RETURNING
  id,
  name,
  state,
  holes,
  pars_json,
  course_rating,
  slope_rating,
  tee_colour,
  green_points_json,
  updated_at;
        `,
        [
  id,
  newName,
  newState,

  JSON.stringify(newPars),

  newCourseRating,
  newSlopeRating,
  newTeeColour,

  JSON.stringify(
    Array.isArray(newGreenPoints)
      ? newGreenPoints
      : []
  ),
]
      );

      return res.json({ ok: true, course: up.rows[0] });
    } catch (e) {
      const msg = String(e?.message || "").toLowerCase();
      if (msg.includes("duplicate") || msg.includes("unique")) {
        return res.status(409).json({ ok: false, error: "name_conflict" });
      }
      throw e;
    }
  } catch (err) {
    console.error("PATCH /api/rounds/admin/scorecard-courses/:id error:", err);
    return res.status(500).json({ ok: false, error: "internal error", detail: err?.message });
  }
});

// Delete an approved scorecard course
router.delete("/admin/scorecard-courses/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const del = await db.query(`DELETE FROM scorecard_courses WHERE id = $1;`, [id]);
    return res.json({ ok: true, deleted: del.rowCount || 0 });
  } catch (err) {
    console.error("DELETE /api/rounds/admin/scorecard-courses/:id error:", err);
    return res.status(500).json({ ok: false, error: "internal error" });
  }
});
// Admin: approve pending -> upsert into scorecard_courses + log contribution
router.post("/admin/pending-courses/:id/approve", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const { rows } = await db.query(
      `
      SELECT id, name, state, holes, pars_json, dists_json, submitted_by_user_id, submitted_by_email
      FROM courses_pending
      WHERE id = $1 AND approved_at IS NULL AND rejected_at IS NULL
      LIMIT 1;
      `,
      [id]
    );

    if (!rows.length) return res.status(404).json({ ok: false, error: "not_found" });

    const p = rows[0];

    // ✅ allow admin overrides before approval
    const overrideNameRaw = String(req.body?.name || "").trim();
    const overrideStateRaw = String(req.body?.state || "").trim().toUpperCase();

    const approvedName = overrideNameRaw ? normaliseCourseName(overrideNameRaw) : String(p.name || "").trim();
    const approvedState = overrideStateRaw || String(p.state || "").trim().toUpperCase();
    const approvedHoles = Number(p.holes);

    if (!approvedName) {
      return res.status(400).json({ ok: false, error: "name_required" });
    }

    if (!approvedState) {
      return res.status(400).json({ ok: false, error: "state_required" });
    }

    await db.query("BEGIN");
    await ensureScorecardRatingColumns();

const courseRating =
  req.body?.course_rating === null || typeof req.body?.course_rating === "undefined" || req.body?.course_rating === ""
    ? null
    : Number(req.body.course_rating);

const slopeRating =
  req.body?.slope_rating === null || typeof req.body?.slope_rating === "undefined" || req.body?.slope_rating === ""
    ? null
    : Number(req.body.slope_rating);

const teeColour = String(req.body?.tee_colour || "").trim() || null;

    const up = await db.query(
      `
      INSERT INTO scorecard_courses (
  name, state, holes, pars_json, dists_json,
  course_rating, slope_rating, tee_colour
)
VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8)
ON CONFLICT (name, state, holes)
DO UPDATE SET
  pars_json = EXCLUDED.pars_json,
  dists_json = EXCLUDED.dists_json,
  course_rating = EXCLUDED.course_rating,
  slope_rating = EXCLUDED.slope_rating,
  tee_colour = EXCLUDED.tee_colour,
  updated_at = now()
RETURNING id;
      `,
      [
  approvedName,
  approvedState,
  approvedHoles,
  JSON.stringify(p.pars_json),
  JSON.stringify(p.dists_json),
  Number.isFinite(courseRating) ? courseRating : null,
  Number.isFinite(slopeRating) ? slopeRating : null,
  teeColour
]
    );

    const approvedCourseId = up.rows[0]?.id || null;

    const approverId = Number(req.user?.id || 0) || null;
    const approverEmail = String(req.user?.email || "").trim().toLowerCase() || null;

    await db.query(
      `
      UPDATE courses_pending
      SET
        name = $2,
        state = $3,
        approved_at = now(),
        approved_by_user_id = $4,
        approved_by_email = $5
      WHERE id = $1;
      `,
      [id, approvedName, approvedState, approverId, approverEmail]
    );

    try {
      await db.query(
        `
        INSERT INTO scorecard_course_contributions
          (action, name, state, holes, pending_id, approved_course_id, actor_user_id, actor_email)
        VALUES
          ('APPROVED', $1, $2, $3, $4, $5, $6, $7);
        `,
        [
          approvedName,
          approvedState,
          approvedHoles,
          Number(id),
          approvedCourseId,
          approverId,
          approverEmail
        ]
      );
    } catch (e) {
      console.warn("contribution log (APPROVED) failed:", e?.message || e);
    }

    await db.query("COMMIT");

    return res.json({
      ok: true,
      approvedCourseId,
      name: approvedName,
      state: approvedState,
      holes: approvedHoles
    });
  } catch (err) {
    try { await db.query("ROLLBACK"); } catch {}
    console.error("POST /api/rounds/admin/pending-courses/:id/approve error:", err);
    return res.status(500).json({ ok: false, error: "internal error", detail: err?.message });
  }
});

// -------------------------------------------------
// ✅ Reusable round creator
// Used by POST /api/rounds and later by bookingRoutes.js
// -------------------------------------------------
export async function createRoundWithSeededHoles({
  userId,
  course,
  provider_course_id = null,
  layout = null,
  state = null,
  holes = 18,
  par_mode = "published",
  publishedPars = null,
  players_count = 1,
  player_names = null,
  player_user_ids = null,
  shared_upcoming_round_id = null,

  // Direct scorecard sharing
  linked_master_round_id = null,
  linked_player_number = null,
}) {
  const holesNum = Number(holes);

  if (!userId) {
    return { ok: false, status: 401, error: "unauthorised" };
  }

  if (!course || !String(course).trim()) {
    return { ok: false, status: 400, error: "course is required" };
  }

  if (![9, 18].includes(holesNum)) {
    return { ok: false, status: 400, error: "holes must be 9 or 18" };
  }

  let stateCode =
    (state || "").toString().trim().toUpperCase() || null;

  const layoutName =
    (layout || "").toString().trim() || null;

  const mode =
    (par_mode || "").toString().trim().toLowerCase() || "published";

  const playersCount = clampPlayers(players_count);

  let playerNames = [];

  if (Array.isArray(player_names)) {
    playerNames = player_names.map((x) =>
      String(x || "").trim()
    );
  }

  playerNames.length = playersCount;

  if (typeof playerNames[0] !== "string") {
    playerNames[0] = "";
  }

  let pars = null;
  let dists = null;

  // -------------------------------------------------
  // ✅ Try approved templates first
  // -------------------------------------------------
  if (mode === "published") {
    let t = null;

    if (stateCode) {
      // 1) exact course/state/holes match
      t = await getTemplateFromDb(
        String(course),
        stateCode,
        holesNum
      );

      // 2) looser name match if exact failed
      if (!t) {
        t = await getTemplateFromDbLoose(
          String(course),
          stateCode,
          holesNum
        );
      }
    }

    // 3) If booking-created round has no state,
    // auto-find the approved template
    if (!t && !stateCode) {
      t = await getTemplateFromDbAnyState(
        String(course),
        holesNum,
        layoutName
      );

      if (t?.state) {
        stateCode =
          String(t.state || "").trim().toUpperCase() || null;
      }
    }

    if (
      t &&
      Array.isArray(t.pars) &&
      t.pars.length === holesNum
    ) {
      pars = t.pars.slice(0, holesNum);
    }

    if (
      t &&
      Array.isArray(t.dists) &&
      t.dists.length === holesNum
    ) {
      dists = t.dists.slice(0, holesNum);
    }

    // 4) 18-hole routed fallback from two
    // approved 9-hole templates
    if (
      (!pars || !dists) &&
      holesNum === 18 &&
      layoutName &&
      stateCode
    ) {
      const parts = splitLayoutParts(layoutName);

      if (parts.length === 2) {
        const frontT = await getNineHoleTemplateForLayout(
          course,
          stateCode,
          parts[0]
        );

        const backT = await getNineHoleTemplateForLayout(
          course,
          stateCode,
          parts[1]
        );

        if (
          frontT &&
          backT &&
          Array.isArray(frontT.pars) &&
          frontT.pars.length === 9 &&
          Array.isArray(backT.pars) &&
          backT.pars.length === 9
        ) {
          pars = frontT.pars
            .slice(0, 9)
            .concat(backT.pars.slice(0, 9));
        }

        if (
          frontT &&
          backT &&
          Array.isArray(frontT.dists) &&
          frontT.dists.length === 9 &&
          Array.isArray(backT.dists) &&
          backT.dists.length === 9
        ) {
          dists = frontT.dists
            .slice(0, 9)
            .concat(backT.dists.slice(0, 9));
        }
      }
    }

    // 5) 9-hole routed fallback
    if (
      (!pars || !dists) &&
      holesNum === 9 &&
      layoutName &&
      stateCode
    ) {
      const t9 = await getNineHoleTemplateForLayout(
        course,
        stateCode,
        layoutName
      );

      if (
        t9 &&
        Array.isArray(t9.pars) &&
        t9.pars.length === 9
      ) {
        pars = t9.pars.slice(0, 9);
      }

      if (
        t9 &&
        Array.isArray(t9.dists) &&
        t9.dists.length === 9
      ) {
        dists = t9.dists.slice(0, 9);
      }
    }

    console.log(
      "🧩 createRoundWithSeededHoles template lookup:",
      {
        course: String(course).trim(),
        layout: layoutName,
        state: stateCode,
        holes: holesNum,
        foundPars: !!pars,
        foundDists: !!dists,
        parsCount: Array.isArray(pars) ? pars.length : 0,
        distsCount: Array.isArray(dists) ? dists.length : 0,
      }
    );
  }

  // -------------------------------------------------
  // ✅ Legacy optional fallback
  // -------------------------------------------------
  if (
    mode === "published" &&
    !pars &&
    Array.isArray(publishedPars) &&
    publishedPars.length === holesNum
  ) {
    const tmp = publishedPars.map((p) =>
      p === null || p === undefined || p === ""
        ? null
        : Number(p)
    );

    if (
      tmp.every(
        (p) => p === null || Number.isFinite(p)
      )
    ) {
      pars = tmp;
    }
  }

  const finalParMode =
    Array.isArray(pars) && pars.length === holesNum
      ? "published"
      : "blank";

  await ensurePlayerNamesColumn();
  await ensureSharedRoundColumns();

  const playerUserIds = cleanPlayerUserIds(
    player_user_ids,
    playersCount,
    userId
  );

  let insertedRoundId = null;

  // -------------------------------------------------
  // ✅ TRANSACTION
  // One dedicated Postgres connection for:
  // BEGIN -> round insert -> hole inserts -> COMMIT
  // -------------------------------------------------
  const client = await db.connect();

  try {
    try {
      await client.query("BEGIN");

      const roundInsert = await client.query(
        `
        INSERT INTO rounds (
  user_id,
  course,
  provider_course_id,
  layout,
  state,
  holes,
          par_mode,
          players_count,
          player_names,
          player_user_ids,
          shared_upcoming_round_id,
          linked_master_round_id,
          linked_player_number,
          started_at
        )
       VALUES (
  $1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,
  CASE WHEN $12::integer IS NULL THEN NOW() ELSE NULL END
)
        RETURNING
  id,
  user_id,
  course,
  provider_course_id,
  layout,
  state,
          holes,
          par_mode,
          created_at,
          players_count,
          player_names,
          player_user_ids,
          shared_upcoming_round_id,
          linked_master_round_id,
          linked_player_number;
        `,
        [
  Number(userId),
  String(course).trim(),
  provider_course_id
    ? String(provider_course_id).trim()
    : null,
  layoutName,
  stateCode,
  holesNum,
          finalParMode,
          playersCount,
          JSON.stringify(playerNames),
          JSON.stringify(playerUserIds),

          shared_upcoming_round_id
            ? Number(shared_upcoming_round_id)
            : null,

          linked_master_round_id
            ? Number(linked_master_round_id)
            : null,

          linked_player_number
            ? Number(linked_player_number)
            : null,
        ]
      );

      const round =
        roundInsert.rows?.[0] || null;

      if (!round || !round.id) {
        throw new Error("round_insert_failed");
      }

      insertedRoundId = Number(round.id);

      // -------------------------------------------------
      // Seed every hole inside SAME transaction/client
      // -------------------------------------------------
      for (let i = 1; i <= holesNum; i++) {
        const parVal = pars
          ? Number.isFinite(Number(pars[i - 1]))
            ? Number(pars[i - 1])
            : null
          : null;

        const distVal = dists
          ? Number.isFinite(Number(dists[i - 1]))
            ? Number(dists[i - 1])
            : null
          : null;

        await client.query(
          `
          INSERT INTO round_holes (
            round_id,
            hole_number,
            par,
            distance_m,
            strokes,
            putts,
            strokes_by_player,
            putts_by_player
          )
          VALUES (
            $1,
            $2,
            $3,
            $4,
            NULL,
            NULL,
            '{}'::jsonb,
            '{}'::jsonb
          )
          ON CONFLICT (round_id, hole_number)
          DO NOTHING;
          `,
          [
            insertedRoundId,
            i,
            parVal,
            distVal,
          ]
        );
      }

      await client.query("COMMIT");
    } catch (transactionErr) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        console.warn(
          "createRoundWithSeededHoles rollback failed:",
          rollbackErr?.message || rollbackErr
        );
      }

      throw transactionErr;
    }
  } catch (err) {
    console.error(
      "createRoundWithSeededHoles transaction failed:",
      err?.message || err,
      {
        insertedRoundId,
        userId,
        course,
        layoutName,
        stateCode,
        holesNum,
      }
    );

    return {
      ok: false,
      status: 500,
      error:
        err?.message === "round_insert_failed"
          ? "round_insert_failed"
          : "create_round_with_seeded_holes_failed",
      detail: err?.message || String(err || ""),
    };
  } finally {
    // ✅ Always return this connection to the pool
    client.release();
  }

  // -------------------------------------------------
  // Transaction is finished and client is released.
  // Everything below can safely use normal db.query().
  // -------------------------------------------------

  // -------------------------------------------------
  // ✅ Make this SAME scorecard available to every
  // TeeRadar player attached to the round.
  // -------------------------------------------------
  try {
    await registerRoundParticipants({
      roundId: insertedRoundId,
      ownerUserId: Number(userId),
      playerUserIds,
      playersCount,
    });
  } catch (participantErr) {
    console.warn(
      "Could not register round participants:",
      participantErr?.message || participantErr
    );
  }

  try {
    const verifyRound = await db.query(
  `
  SELECT
    id,
    user_id,
    course,
    provider_course_id,
    layout,
    state,
        holes,
        par_mode,
        created_at,
        players_count,
        player_names,
        player_user_ids,
        shared_upcoming_round_id,
        linked_master_round_id,
        linked_player_number
      FROM rounds
      WHERE id = $1
      LIMIT 1;
      `,
      [insertedRoundId]
    );

    if (!verifyRound.rows.length) {
      console.error(
        "createRoundWithSeededHoles: round missing after commit",
        {
          insertedRoundId,
          userId,
          course,
          layoutName,
          stateCode,
          holesNum,
        }
      );

      return {
        ok: false,
        status: 500,
        error: "round_not_found_after_commit",
      };
    }

    const holesRows = await db.query(
      `
      SELECT
        hole_number,
        par,
        distance_m,
        strokes,
        putts,
        strokes_by_player,
        putts_by_player
      FROM round_holes
      WHERE round_id = $1
      ORDER BY hole_number ASC;
      `,
      [insertedRoundId]
    );

    console.log(
      "✅ createRoundWithSeededHoles created round:",
      {
        roundId: insertedRoundId,
        userId,
        course: String(course).trim(),
        layout: layoutName,
        state: stateCode,
        holes: holesNum,
        par_mode: finalParMode,
        templateUsed: !!(pars && dists),
      }
    );

    return {
      ok: true,
      status: 200,
      round: verifyRound.rows[0],
      holes: holesRows.rows || [],
      scorecardUsed: !!pars,
      templateUsed: !!(pars && dists),
    };
  } catch (err) {
    console.error(
      "createRoundWithSeededHoles post-commit failed:",
      err?.message || err,
      {
        insertedRoundId,
        userId,
        course,
        layoutName,
        stateCode,
        holesNum,
      }
    );

    return {
      ok: false,
      status: 500,
      error: "create_round_with_seeded_holes_failed",
      detail: err?.message || String(err || ""),
    };
  }
}
// -------------------------------------------------
// Routes (mounted at /api/rounds)
// -------------------------------------------------

// -------------------------------------------------
// BALL ON GREEN — SAVE / LOAD / CLEAR
// -------------------------------------------------

router.put("/:id/shot-green/:hole", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);
    const hole = Number(req.params.hole);
    const shotId = Number(req.body?.shot_id);
    const latitude = Number(req.body?.latitude);
    const longitude = Number(req.body?.longitude);
    const distance = req.body?.distance == null
      ? null
      : Number(req.body.distance);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({ ok: false, error: "unauthorised" });
    }

    if (!Number.isInteger(roundId) || roundId <= 0 ||
        !Number.isInteger(hole) || hole < 1 || hole > 18 ||
        !Number.isSafeInteger(shotId) || shotId <= 0 ||
        !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
        (distance !== null && (!Number.isFinite(distance) || distance < 0))) {
      return res.status(400).json({ ok: false, error: "invalid_green_marker" });
    }

    const access = await getRoundViewerAccess(roundId, userId);
    if (!access.can_access || !access.player_number) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }

    const round = await getRoundOwner(roundId);
    if (!round || hole > Number(round.holes)) {
      return res.status(400).json({ ok: false, error: "invalid_hole_number" });
    }

    await ensureRoundShotsTable();
    await ensureRoundShotGreensTable();

    const result = await db.query(`
      INSERT INTO round_shot_greens (
        round_id, user_id, player_number, hole_number,
        shot_id, latitude, longitude, distance
      )
      SELECT $1, $2, $3, $4, s.id, $6, $7, $8
      FROM round_shots s
      WHERE s.id = $5
        AND s.round_id = $1
        AND s.user_id = $2
        AND s.hole_number = $4
      ON CONFLICT (round_id, user_id, hole_number)
      DO UPDATE SET
        player_number = EXCLUDED.player_number,
        shot_id = EXCLUDED.shot_id,
        latitude = EXCLUDED.latitude,
        longitude = EXCLUDED.longitude,
        distance = EXCLUDED.distance,
        recorded_at = NOW()
      RETURNING *;
    `, [
      roundId, userId, access.player_number, hole,
      shotId, latitude, longitude, distance
    ]);

    if (!result.rows.length) {
      return res.status(404).json({ ok: false, error: "shot_not_found" });
    }

    return res.json({ ok: true, green: result.rows[0] });
  } catch (err) {
    console.error("Save green marker error:", err);
    return res.status(500).json({ ok: false, error: "internal_error" });
  }
});

router.get("/:id/shot-green/:hole", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);
    const hole = Number(req.params.hole);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({ ok: false, error: "unauthorised" });
    }

    if (!Number.isInteger(roundId) || roundId <= 0 ||
        !Number.isInteger(hole) || hole < 1 || hole > 18) {
      return res.status(400).json({ ok: false, error: "invalid_request" });
    }

    const access = await getRoundViewerAccess(roundId, userId);
    if (!access.can_access) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }

    await ensureRoundShotsTable();
    await ensureRoundShotGreensTable();

    const result = await db.query(`
      SELECT *
      FROM round_shot_greens
      WHERE round_id = $1 AND user_id = $2 AND hole_number = $3
      LIMIT 1;
    `, [roundId, userId, hole]);

    return res.json({
      ok: true,
      green: result.rows[0] || null
    });
  } catch (err) {
    console.error("Get green marker error:", err);
    return res.status(500).json({ ok: false, error: "internal_error" });
  }
});

router.delete("/:id/shot-green/:hole", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);
    const hole = Number(req.params.hole);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({ ok: false, error: "unauthorised" });
    }

    if (!Number.isInteger(roundId) || roundId <= 0 ||
        !Number.isInteger(hole) || hole < 1 || hole > 18) {
      return res.status(400).json({ ok: false, error: "invalid_request" });
    }

    const access = await getRoundViewerAccess(roundId, userId);
    if (!access.can_access) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }

    await ensureRoundShotsTable();
    await ensureRoundShotGreensTable();

    await db.query(`
      DELETE FROM round_shot_greens
      WHERE round_id = $1 AND user_id = $2 AND hole_number = $3;
    `, [roundId, userId, hole]);

    return res.json({ ok: true, deleted: true });
  } catch (err) {
    console.error("Clear green marker error:", err);
    return res.status(500).json({ ok: false, error: "internal_error" });
  }
});

// -------------------------------------------------
// TeeRadar Shot Tracking
// Manual GPS shot positions, optional club
// -------------------------------------------------

// SAVE SHOT
router.post("/:id/shots", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);
    const holeNumber = Number(req.body?.hole_number);
    const latitude = Number(req.body?.latitude);
    const longitude = Number(req.body?.longitude);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false, error: "unauthorised"
      });
    }

    if (!Number.isInteger(roundId) || roundId <= 0) {
      return res.status(400).json({
        ok: false, error: "invalid_round_id"
      });
    }

    if (
  !Number.isInteger(holeNumber) ||
  req.body?.latitude == null ||
  req.body?.longitude == null ||
  !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 ||
      longitude < -180 || longitude > 180
    ) {
      return res.status(400).json({
        ok: false, error: "invalid_shot_position"
      });
    }

    const access = await getRoundViewerAccess(
      roundId, userId
    );

    if (!access.can_access || !access.player_number) {
      return res.status(403).json({
        ok: false, error: "forbidden"
      });
    }

    const round = await getRoundOwner(roundId);

    if (!round || holeNumber < 1 ||
        holeNumber > Number(round.holes)) {
      return res.status(400).json({
        ok: false, error: "invalid_hole_number"
      });
    }

    const club = normaliseClubName(req.body?.club);

    if (club && club.length > 60) {
      return res.status(400).json({
        ok: false, error: "invalid_club"
      });
    }

    await ensureRoundShotsTable();

    const result = await db.query(`
      INSERT INTO round_shots (
        round_id, user_id, player_number,
        hole_number, latitude, longitude, club
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *;
    `, [
      roundId, userId, access.player_number,
      holeNumber, latitude, longitude, club
    ]);

    return res.status(201).json({
      ok: true,
      shot: result.rows[0]
    });
  } catch (err) {
    console.error("Save shot error:", err);
    return res.status(500).json({
      ok: false, error: "internal_error"
    });
  }
});

// -------------------------------------------------
// MY STATS — PACE OF PLAY
// -------------------------------------------------

router.get("/stats/pace-of-play", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);

    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised"
      });
    }

    const { rows } = await db.query(`
      SELECT
        r.id,
        r.holes,
        r.duration_seconds,
        r.duration_source,
        COALESCE(
          r.completed_at,
          r.finished_at,
          r.created_at
        ) AS round_date

      FROM rounds r

      WHERE r.linked_master_round_id IS NULL
        AND r.holes IN (9, 18)
        AND r.duration_seconds IS NOT NULL
        AND r.duration_seconds >= 0
        AND r.duration_source IN ('recorded', 'estimated')

        AND (
          r.user_id = $1

          OR EXISTS (
            SELECT 1
            FROM round_participants p
            WHERE p.round_id = r.id
              AND p.user_id = $1
          )

          OR EXISTS (
            SELECT 1
            FROM round_game_players p
            WHERE p.round_id = r.id
              AND p.user_id = $1
          )

          OR EXISTS (
            SELECT 1
            FROM rounds linked
            WHERE linked.linked_master_round_id = r.id
              AND linked.user_id = $1
          )
        )

      ORDER BY round_date DESC, r.id DESC
    `, [userId]);

    return res.json({
      ok: true,
      rounds: rows
    });

  } catch (err) {
    console.error("Pace of play statistics failed:", err);

    return res.status(500).json({
      ok: false,
      error: "pace_of_play_failed"
    });
  }
});

// -------------------------------------------------
// MY STATS — TRACKED CLUB SHOTS
// -------------------------------------------------
router.get("/stats/club-shots", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised"
      });
    }

    await ensureRoundShotsTable();
    await ensureRoundShotGreensTable();


    const result = await db.query(`
      SELECT
  s.id,
  s.round_id,
  s.hole_number,
  s.club,
  s.latitude,
  s.longitude,
  s.created_at,
  s.shot_type,
  s.include_in_average,
        LEAD(s.latitude) OVER (
          PARTITION BY s.round_id, s.user_id, s.hole_number
          ORDER BY s.created_at, s.id
        ) AS next_latitude,
        LEAD(s.longitude) OVER (
          PARTITION BY s.round_id, s.user_id, s.hole_number
          ORDER BY s.created_at, s.id
        ) AS next_longitude,
        g.latitude AS green_latitude,
        g.longitude AS green_longitude
      FROM round_shots s
      LEFT JOIN round_shot_greens g
        ON g.round_id = s.round_id
        AND g.user_id = s.user_id
        AND g.hole_number = s.hole_number
      WHERE s.user_id = $1
  AND ${legacyRoundOnly("s.round_id")}
ORDER BY s.created_at, s.id
    `, [userId]);

    function distanceMetres(lat1, lon1, lat2, lon2) {
      const R = 6371000;
      const rad = Math.PI / 180;

      const dLat = (lat2 - lat1) * rad;
      const dLon = (lon2 - lon1) * rad;

      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1 * rad) *
        Math.cos(lat2 * rad) *
        Math.sin(dLon / 2) ** 2;

      return R * 2 * Math.atan2(
        Math.sqrt(a),
        Math.sqrt(Math.max(0, 1 - a))
      );
    }

    const clubs = new Map();
    let totalShots = 0;
    let longestShot = 0;

    for (const shot of result.rows) {
  const club = normaliseClubName(shot.club);
  if (!club) continue;

      totalShots++;

      if (!clubs.has(club)) {
        clubs.set(club, {
  club,
  times_used: 0,

  // Shot classifications
  full_shots: 0,
  chip_pitch_shots: 0,
  punch_recovery_shots: 0,
  gps_error_shots: 0,
  other_shots: 0,
  excluded_shots: 0,

  // Distance statistics
  measured_shots: 0,
  total_distance: 0,
  longest_shot: 0,

  history: []
});
      }

      const stats = clubs.get(club);
stats.times_used++;

// -------------------------------------------------
// COUNT SHOTS BY CLASSIFICATION
// -------------------------------------------------
const shotType = String(shot.shot_type || "full")
  .trim()
  .toLowerCase();

const includeInAverage = shot.include_in_average === true;

switch (shotType) {
  case "chip_pitch":
    stats.chip_pitch_shots++;
    break;

  case "punch_recovery":
    stats.punch_recovery_shots++;
    break;

  case "gps_error":
    stats.gps_error_shots++;
    break;

  case "other":
    stats.other_shots++;
    break;

  case "full":
  default:
    stats.full_shots++;
    break;
}

if (!includeInAverage) {
  stats.excluded_shots++;
}

      const nextLat = shot.next_latitude ?? shot.green_latitude;
      const nextLon = shot.next_longitude ?? shot.green_longitude;

      let distance = null;

      if (nextLat != null && nextLon != null) {
        distance = distanceMetres(
          Number(shot.latitude),
          Number(shot.longitude),
          Number(nextLat),
          Number(nextLon)
        );
      }

      // -------------------------------------------------
// VALIDATE GPS DISTANCE
// -------------------------------------------------
const validDistance =
  distance != null &&
  Number.isFinite(distance) &&
  distance > 0 &&
  distance <= 500;

if (!validDistance) {
  distance = null;
}

// -------------------------------------------------
// ONLY INCLUDED SHOTS AFFECT DISTANCE STATISTICS
// -------------------------------------------------
if (validDistance && includeInAverage) {
  stats.measured_shots++;
  stats.total_distance += distance;

  stats.longest_shot = Math.max(
    stats.longest_shot,
    distance
  );

  longestShot = Math.max(
    longestShot,
    distance
  );
}

     
stats.history.push({
  id: shot.id,
  round_id: shot.round_id,

  hole_number: shot.hole_number,
  date: shot.created_at,

  // Shot classification
  shot_type: shotType,
  include_in_average: includeInAverage,

  // GPS distance is preserved even when excluded
  distance_metres:
    distance == null ? null : Math.round(distance)
});
    }

   const clubStats = [...clubs.values()].map(stats => ({
  club: stats.club,
  times_used: stats.times_used,

  // Shot classification counts
  full_shots: stats.full_shots,
  chip_pitch_shots: stats.chip_pitch_shots,
  punch_recovery_shots: stats.punch_recovery_shots,
  gps_error_shots: stats.gps_error_shots,
  other_shots: stats.other_shots,
  excluded_shots: stats.excluded_shots,

  // Distance statistics — included shots only
  measured_shots: stats.measured_shots,

  average_distance_metres: stats.measured_shots
    ? Math.round(
        stats.total_distance / stats.measured_shots
      )
    : null,

  longest_shot_metres: stats.measured_shots
    ? Math.round(stats.longest_shot)
    : null,

  // Preserve all shot history
  history: stats.history.reverse()
}));

    clubStats.sort((a, b) =>
      b.times_used - a.times_used ||
      a.club.localeCompare(b.club)
    );

    return res.json({
      ok: true,
      total_tracked_shots: result.rows.length,
      shots_with_club: totalShots,
      clubs_used: clubStats.length,
      longest_shot_metres:
        longestShot > 0 ? Math.round(longestShot) : null,
      clubs: clubStats
    });

  } catch (err) {
    console.error("Club stats error:", err);

    return res.status(500).json({
      ok: false,
      error: "internal_error"
    });
  }
});

// -------------------------------------------------
// MY STATS — UPDATE TRACKED SHOT CLASSIFICATION
// -------------------------------------------------
router.patch("/shots/:shotId/classification", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const shotId = Number(req.params.shotId);

    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised"
      });
    }

    if (!Number.isSafeInteger(shotId) || shotId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid_shot_id"
      });
    }

    const allowedTypes = [
      "full",
      "chip_pitch",
      "punch_recovery",
      "gps_error",
      "other"
    ];

    const shotType = req.body?.shot_type;

    if (
      typeof shotType !== "string" ||
      !allowedTypes.includes(shotType)
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_shot_type"
      });
    }

    // Default inclusion depends on the classification.
    // The player can explicitly override this.
    const defaultInclude = shotType === "full";

    const requestedInclude = req.body?.include_in_average;

    if (
      requestedInclude !== undefined &&
      typeof requestedInclude !== "boolean"
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_include_in_average"
      });
    }

    const includeInAverage =
      requestedInclude === undefined
        ? defaultInclude
        : requestedInclude;

    await ensureRoundShotsTable();

    const result = await db.query(`
      UPDATE round_shots
      SET
        shot_type = $1,
        include_in_average = $2
      WHERE id = $3
  AND user_id = $4
  AND ${legacyRoundOnly("round_shots.round_id")}
RETURNING
        id,
        round_id,
        hole_number,
        club,
        shot_type,
        include_in_average
    `, [
      shotType,
      includeInAverage,
      shotId,
      userId
    ]);

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "shot_not_found"
      });
    }

    return res.json({
      ok: true,
      shot: result.rows[0]
    });

  } catch (err) {
    console.error("Shot classification update error:", err);

    return res.status(500).json({
      ok: false,
      error: "internal_error"
    });
  }
});

// GET MY SHOTS FOR A ROUND
router.get("/:id/shots", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false, error: "unauthorised"
      });
    }

    if (!Number.isInteger(roundId) || roundId <= 0) {
      return res.status(400).json({
        ok: false, error: "invalid_round_id"
      });
    }

    const access = await getRoundViewerAccess(
      roundId, userId
    );

    if (!access.can_access) {
      return res.status(403).json({
        ok: false, error: "forbidden"
      });
    }

    await ensureRoundShotsTable();

    const result = await db.query(`
      SELECT *
      FROM round_shots
      WHERE round_id = $1 AND user_id = $2
      ORDER BY hole_number, created_at, id;
    `, [roundId, userId]);

    return res.json({
      ok: true,
      shots: result.rows
    });
  } catch (err) {
    console.error("Get shots error:", err);
    return res.status(500).json({
      ok: false, error: "internal_error"
    });
  }
});

// EDIT MY SHOT
router.patch("/:id/shots/:shotId", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);
    const shotId = Number(req.params.shotId);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false, error: "unauthorised"
      });
    }

    if (!Number.isInteger(roundId) || roundId <= 0 ||
        !Number.isInteger(shotId) || shotId <= 0) {
      return res.status(400).json({
        ok: false, error: "invalid_id"
      });
    }

    const access = await getRoundViewerAccess(
      roundId, userId
    );

    if (!access.can_access) {
      return res.status(403).json({
        ok: false, error: "forbidden"
      });
    }

    await ensureRoundShotsTable();

    const current = await db.query(`
      SELECT *
      FROM round_shots
      WHERE id = $1 AND round_id = $2 AND user_id = $3;
    `, [shotId, roundId, userId]);

    if (!current.rows.length) {
      return res.status(404).json({
        ok: false, error: "shot_not_found"
      });
    }

    const existing = current.rows[0];
    const body = req.body || {};

    const latitude = body.latitude === undefined
      ? existing.latitude : Number(body.latitude);
    const longitude = body.longitude === undefined
      ? existing.longitude : Number(body.longitude);

    const club = normaliseClubName(
  body.club === undefined ? existing.club : body.club
);

    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 ||
      longitude < -180 || longitude > 180 ||
      (club && club.length > 60)
    ) {
      return res.status(400).json({
        ok: false, error: "invalid_shot"
      });
    }

    const result = await db.query(`
      UPDATE round_shots
      SET latitude = $1, longitude = $2, club = $3
      WHERE id = $4 AND round_id = $5 AND user_id = $6
      RETURNING *;
    `, [latitude, longitude, club, shotId, roundId, userId]);

    return res.json({
      ok: true,
      shot: result.rows[0]
    });
  } catch (err) {
    console.error("Edit shot error:", err);
    return res.status(500).json({
      ok: false, error: "internal_error"
    });
  }
});

// DELETE MY SHOT
router.delete("/:id/shots/:shotId", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);
    const shotId = Number(req.params.shotId);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false, error: "unauthorised"
      });
    }

    if (!Number.isInteger(roundId) || roundId <= 0 ||
        !Number.isInteger(shotId) || shotId <= 0) {
      return res.status(400).json({
        ok: false, error: "invalid_id"
      });
    }

    const access = await getRoundViewerAccess(
      roundId, userId
    );

    if (!access.can_access) {
      return res.status(403).json({
        ok: false, error: "forbidden"
      });
    }

    await ensureRoundShotsTable();

    const result = await db.query(`
      DELETE FROM round_shots
      WHERE id = $1 AND round_id = $2 AND user_id = $3
      RETURNING id;
    `, [shotId, roundId, userId]);

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false, error: "shot_not_found"
      });
    }

    return res.json({
      ok: true,
      deleted: true
    });
  } catch (err) {
    console.error("Delete shot error:", err);
    return res.status(500).json({
      ok: false, error: "internal_error"
    });
  }
});


// Create a new round + seed holes (pars + dists if approved template exists; otherwise blank)
router.post("/", requireAuth, async (req, res) => {
  const userId = req.user?.id;

  try {
   const {
  course,
  provider_course_id = null,
  layout = null,
  state = null,
  holes = 18,
  par_mode = "published",
  publishedPars = null,
  players_count = 1,
  player_names = null,
  player_user_ids = null,
  shared_upcoming_round_id = null,
} = req.body || {};

    const result = await createRoundWithSeededHoles({
  userId,
  course,
  provider_course_id,
  layout,
  state,
  holes,
      par_mode,
      publishedPars,
      players_count,
      player_names,
      player_user_ids,
      shared_upcoming_round_id,
    });

    if (!result?.ok) {
  return res.status(result?.status || 400).json({
    ok: false,
    error: result?.error || "invalid_request",
  });
}


return res.json(result);
  } catch (err) {
    console.error("POST /api/rounds error:", err);
    return res.status(500).json({ ok: false, error: "internal error", detail: err?.message });
  }
});

// Alias for older frontend
router.post("/create", requireAuth, async (req, res) => {
  req.url = "/";
  return router.handle(req, res);
});

// -------------------------------------------------
// List my rounds
//
// Returns:
// - rounds         = my normal round history
// - active_rounds  = shared live scorecards
// - handicap       = my TeeRadar handicap
// -------------------------------------------------
router.get("/", requireAuth, async (req, res) => {
  try {
    const userId =
      Number(req.user?.id);

    if (
      !Number.isFinite(userId) ||
      userId <= 0
    ) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    await ensureTeeRadarHandicapColumns();
    await ensureSharedRoundColumns();
    await ensureRoundParticipantsTable();

   
    let freshHandicap =
      null;

    try {
      freshHandicap =
        await recalculateTeeRadarHandicap(
          userId
        );
    } catch (err) {
      console.warn(
        "Could not recalculate handicap on rounds load:",
        err?.message || err
      );
    }

    const roundsRes =
      await db.query(
        `
        SELECT
          r.id,
          r.user_id,
          r.course,
          r.layout,
          r.state,
          r.holes,
          r.par_mode,
          r.created_at,
          r.players_count,
          r.player_names,
          r.player_user_ids,
          r.shared_upcoming_round_id,
          r.finished_at,

          CASE
            WHEN r.user_id = $1
              THEN TRUE
            ELSE FALSE
          END AS is_owner,

          COALESCE(
            rp.player_number,
            CASE
              WHEN r.user_id = $1
                THEN 1
              ELSE NULL
            END
          ) AS player_number,

      
          COALESCE(
            (
              SELECT COUNT(*)::int

              FROM round_holes rh

              WHERE rh.round_id = r.id

                AND (
                  CASE
                    WHEN COALESCE(
                      rp.player_number,
                      CASE
                        WHEN r.user_id = $1
                          THEN 1
                        ELSE NULL
                      END
                    ) = 1

                    THEN (
                      rh.strokes IS NOT NULL

                      OR (
                        rh.strokes_by_player
                          IS NOT NULL

                        AND rh.strokes_by_player
                          ? '1'
                      )
                    )

                    ELSE (
                      rh.strokes_by_player
                        IS NOT NULL

                      AND rh.strokes_by_player
                        ? COALESCE(
                            rp.player_number,
                            0
                          )::text
                    )
                  END
                )
            ),
            0
          ) AS scored_holes,

          CASE
            WHEN COALESCE(
              (
                SELECT COUNT(*)::int

                FROM round_holes rh

                WHERE rh.round_id = r.id

                  AND NOT EXISTS (
                    SELECT 1

                    FROM generate_series(
                      1,
                      GREATEST(
                        1,
                        COALESCE(
                          r.players_count,
                          1
                        )
                      )
                    ) AS player_slot(
                      player_number
                    )

                    WHERE NOT (
                      (
                        player_slot.player_number = 1

                        AND (
                          rh.strokes IS NOT NULL

                          OR (
                            rh.strokes_by_player
                              IS NOT NULL

                            AND rh.strokes_by_player
                              ? '1'
                          )
                        )
                      )

                      OR (
                        rh.strokes_by_player
                          IS NOT NULL

                        AND rh.strokes_by_player
                          ? player_slot.player_number::text
                      )
                    )
                  )
              ),
              0
            ) >= r.holes

            THEN TRUE
            ELSE FALSE
          END AS is_complete

        FROM rounds r

        LEFT JOIN round_participants rp
          ON rp.round_id = r.id
          AND rp.user_id = $1

        WHERE
  r.linked_master_round_id
    IS NULL

  AND ${legacyRoundOnly("r.id")}

  AND (
    r.user_id = $1
    OR rp.user_id = $1
  )

        ORDER BY
          r.created_at DESC

        LIMIT 200;
        `,
        [userId]
      );

    const allRounds =
      roundsRes.rows || [];

    // -------------------------------------------------
    // RECENT ROUNDS
    //
    // Only move the master scorecard here once EVERY
    // player has completed EVERY hole.
    // -------------------------------------------------
    const rounds =
  allRounds.filter(
    (round) =>
      Boolean(round.finished_at) ||
      round.is_complete === true ||
      String(
        round.is_complete
      ).toLowerCase() === "true"
  );

    // -------------------------------------------------
    // ROUND IN PROGRESS
    //
    // If even one player is missing one hole, the
    // master scorecard remains here for everybody.
    // -------------------------------------------------
    const activeRounds =
  allRounds.filter(
    (round) =>
      !round.finished_at &&
      !(
        round.is_complete === true ||
        String(
          round.is_complete
        ).toLowerCase() === "true"
      )
  );

    console.log(
      "🏌️ GET /api/rounds",
      {
        userId,

        totalRoundsFound:
          allRounds.length,

        recentRoundsReturned:
          rounds.length,

        activeRoundsReturned:
          activeRounds.length,

        handicap:
          freshHandicap,
      }
    );

    return res.json({
      ok: true,

      // Completed shared/normal rounds
      rounds,

      // Incomplete shared/normal rounds
      active_rounds:
        activeRounds,

      handicap: {
        value:
          freshHandicap?.handicap ??
          null,

        status:
          freshHandicap?.status ||
          "provisional",

        rounds:
          Number(
            freshHandicap?.rounds || 0
          ),

        trend:
          freshHandicap?.trend ??
          null,
      },
    });

  } catch (err) {
    console.error(
      "GET /api/rounds error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail:
        err?.message ||
        String(err),
    });
  }
});
router.get("/mine", requireAuth, async (req, res) => {
  req.url = "/";
  return router.handle(req, res);
});

// -------------------------------------------------
// Friend profile: rounds + stats
// GET /api/rounds/friend/:friendUserId/profile
// -------------------------------------------------
router.get("/friend/:friendUserId/profile", requireAuth, async (req, res) => {
  try {
    const myUserId = Number(req.user?.id);
    const friendUserId = Number(req.params.friendUserId);

    if (!myUserId) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (!Number.isFinite(friendUserId) || friendUserId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid friend user id",
      });
    }

    // -------------------------------------------------
    // Make sure these two users are actually friends
    // -------------------------------------------------
    const friendship = await db.query(
      `
      SELECT id
      FROM user_friends
      WHERE status = 'accepted'
        AND (
          (requester_user_id = $1 AND addressee_user_id = $2)
          OR
          (requester_user_id = $2 AND addressee_user_id = $1)
        )
      LIMIT 1;
      `,
      [myUserId, friendUserId]
    );

    if (!friendship.rows.length) {
      return res.status(403).json({
        ok: false,
        error: "not_friends",
      });
    }

    // -------------------------------------------------
    // Friend details
    // -------------------------------------------------
    const friendRes = await db.query(
      `
      SELECT
        id,
        email,
        COALESCE(NULLIF(display_name, ''), email) AS name
      FROM users
      WHERE id = $1
      LIMIT 1;
      `,
      [friendUserId]
    );

    const friend = friendRes.rows[0] || null;

    const displayName =
      friend?.name && !String(friend.name).includes("@")
        ? String(friend.name)
        : friend?.email
          ? String(friend.email).split("@")[0]
          : "Friend";

    // -------------------------------------------------
    // Load rounds for a user.
    //
    // IMPORTANT:
    // This includes:
    //   - rounds they own
    //   - rounds where they are Player 2 / 3 / 4
    //
    // It also reads their correct score slot from
    // strokes_by_player / putts_by_player.
    // -------------------------------------------------
    async function loadUserRounds(userId, limit = 50) {
      const result = await db.query(
        `
        SELECT
          r.id,
          r.course,
          r.layout,
          r.state,
          r.holes,
          r.created_at,
          r.players_count,
          r.player_names,

          CASE
            WHEN r.user_id = $1 THEN 1
            ELSE rp.player_number
          END AS player_number,

          COALESCE(
            SUM(
              CASE
                WHEN (
                  CASE
                    WHEN r.user_id = $1 THEN 1
                    ELSE rp.player_number
                  END
                ) = 1
                THEN COALESCE(
                  NULLIF(rh.strokes_by_player ->> '1', '')::int,
                  rh.strokes
                )
                ELSE NULLIF(
                  rh.strokes_by_player ->>
                  (
                    CASE
                      WHEN r.user_id = $1 THEN 1
                      ELSE rp.player_number
                    END
                  )::text,
                  ''
                )::int
              END
            ),
            0
          )::int AS total_score,

          COALESCE(
            SUM(rh.par),
            0
          )::int AS total_par,

          COALESCE(
            SUM(
              CASE
                WHEN (
                  CASE
                    WHEN r.user_id = $1 THEN 1
                    ELSE rp.player_number
                  END
                ) = 1
                THEN COALESCE(
                  NULLIF(rh.putts_by_player ->> '1', '')::int,
                  rh.putts
                )
                ELSE NULLIF(
                  rh.putts_by_player ->>
                  (
                    CASE
                      WHEN r.user_id = $1 THEN 1
                      ELSE rp.player_number
                    END
                  )::text,
                  ''
                )::int
              END
            ),
            0
          )::int AS total_putts,

          COUNT(
            CASE
              WHEN
                CASE
                  WHEN (
                    CASE
                      WHEN r.user_id = $1 THEN 1
                      ELSE rp.player_number
                    END
                  ) = 1
                  THEN COALESCE(
                    NULLIF(rh.strokes_by_player ->> '1', '')::int,
                    rh.strokes
                  )
                  ELSE NULLIF(
                    rh.strokes_by_player ->>
                    (
                      CASE
                        WHEN r.user_id = $1 THEN 1
                        ELSE rp.player_number
                      END
                    )::text,
                    ''
                  )::int
                END IS NOT NULL
              THEN 1
            END
          )::int AS holes_entered,

          COALESCE(
            SUM(
              CASE
                WHEN
                  (
                    CASE
                      WHEN (
                        CASE
                          WHEN r.user_id = $1 THEN 1
                          ELSE rp.player_number
                        END
                      ) = 1
                      THEN COALESCE(
                        NULLIF(rh.strokes_by_player ->> '1', '')::int,
                        rh.strokes
                      )
                      ELSE NULLIF(
                        rh.strokes_by_player ->>
                        (
                          CASE
                            WHEN r.user_id = $1 THEN 1
                            ELSE rp.player_number
                          END
                        )::text,
                        ''
                      )::int
                    END
                  ) = rh.par - 2
                THEN 1
                ELSE 0
              END
            ),
            0
          )::int AS eagles,

          COALESCE(
            SUM(
              CASE
                WHEN
                  (
                    CASE
                      WHEN (
                        CASE
                          WHEN r.user_id = $1 THEN 1
                          ELSE rp.player_number
                        END
                      ) = 1
                      THEN COALESCE(
                        NULLIF(rh.strokes_by_player ->> '1', '')::int,
                        rh.strokes
                      )
                      ELSE NULLIF(
                        rh.strokes_by_player ->>
                        (
                          CASE
                            WHEN r.user_id = $1 THEN 1
                            ELSE rp.player_number
                          END
                        )::text,
                        ''
                      )::int
                    END
                  ) = rh.par - 1
                THEN 1
                ELSE 0
              END
            ),
            0
          )::int AS birdies,

          COALESCE(
            SUM(
              CASE
                WHEN
                  (
                    CASE
                      WHEN (
                        CASE
                          WHEN r.user_id = $1 THEN 1
                          ELSE rp.player_number
                        END
                      ) = 1
                      THEN COALESCE(
                        NULLIF(rh.strokes_by_player ->> '1', '')::int,
                        rh.strokes
                      )
                      ELSE NULLIF(
                        rh.strokes_by_player ->>
                        (
                          CASE
                            WHEN r.user_id = $1 THEN 1
                            ELSE rp.player_number
                          END
                        )::text,
                        ''
                      )::int
                    END
                  ) = rh.par
                THEN 1
                ELSE 0
              END
            ),
            0
          )::int AS pars

        FROM rounds r

        LEFT JOIN round_participants rp
          ON rp.round_id = r.id
         AND rp.user_id = $1

        LEFT JOIN round_holes rh
          ON rh.round_id = r.id

        WHERE r.linked_master_round_id IS NULL
  AND ${legacyRoundOnly("r.id")}
  AND (
    r.user_id = $1
    OR rp.user_id = $1
  )

        GROUP BY
          r.id,
          rp.player_number

        ORDER BY r.created_at DESC
        LIMIT $2;
        `,
        [userId, limit]
      );

      return (result.rows || []).map((r) => {
        const totalScore = Number(r.total_score || 0);
        const totalPar = Number(r.total_par || 0);
        const totalPutts = Number(r.total_putts || 0);
        const holesEntered = Number(r.holes_entered || 0);
        const holes = Number(r.holes || 0);

        const complete =
          holes > 0 &&
          holesEntered >= holes &&
          totalScore > 0;

        return {
          ...r,
          player_number: Number(r.player_number || 1),
          total_score: totalScore,
          total_par: totalPar,
          total_putts: totalPutts,
          holes_entered: holesEntered,
          complete,
          score_vs_par:
            complete && totalPar > 0
              ? totalScore - totalPar
              : null,
          eagles: Number(r.eagles || 0),
          birdies: Number(r.birdies || 0),
          pars: Number(r.pars || 0),
        };
      });
    }

    // Friend's rounds
    const rounds = await loadUserRounds(friendUserId, 50);

    // Logged-in user's rounds for comparison
    const myRounds = await loadUserRounds(myUserId, 50);

    // -------------------------------------------------
    // Stats builder
    // -------------------------------------------------
    function buildStats(roundList) {
      const completed = (roundList || []).filter(
        (r) => r.complete === true
      );

      const completed9 = completed.filter(
        (r) => Number(r.holes) === 9
      );

      const completed18 = completed.filter(
        (r) => Number(r.holes) === 18
      );

      function avg(list, key) {
        if (!list.length) return null;

        return Math.round(
          list.reduce(
            (sum, r) => sum + Number(r[key] || 0),
            0
          ) / list.length
        );
      }

      function best(list) {
        if (!list.length) return null;

        const scores = list
          .map((r) => Number(r.total_score || 0))
          .filter((n) => n > 0);

        return scores.length
          ? Math.min(...scores)
          : null;
      }

      return {
        rounds_played: completed.length,
        total_rounds: roundList.length,

        best_score_9: best(completed9),
        best_score_18: best(completed18),

        average_score_9: avg(
          completed9,
          "total_score"
        ),

        average_score_18: avg(
          completed18,
          "total_score"
        ),

        average_putts_9: avg(
          completed9,
          "total_putts"
        ),

        average_putts_18: avg(
          completed18,
          "total_putts"
        ),

        total_eagles: completed.reduce(
          (sum, r) =>
            sum + Number(r.eagles || 0),
          0
        ),

        total_birdies: completed.reduce(
          (sum, r) =>
            sum + Number(r.birdies || 0),
          0
        ),

        total_pars: completed.reduce(
          (sum, r) =>
            sum + Number(r.pars || 0),
          0
        ),
      };
    }

    const friendStats = buildStats(rounds);
    const myStats = buildStats(myRounds);

    return res.json({
      ok: true,

      friend: {
        ...(friend || {}),
        name: friend?.name || displayName,
      },

      stats: friendStats,

      myStats,

      compareStats: {
        me: myStats,
        friend: friendStats,
      },

      rounds,
    });
  } catch (err) {
    console.error(
      "GET /api/rounds/friend/:friendUserId/profile error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail: err?.message,
    });
  }
});

// -------------------------------------------------
// Friend can view a friend's round scorecard
//
// Supports:
// - rounds owned by the friend
// - shared master rounds where the friend is
//   Player 2 / 3 / 4
// -------------------------------------------------
router.get("/friend/:friendUserId/round/:roundId", requireAuth, async (req, res) => {
  try {
    const myUserId = Number(req.user?.id);
    const friendUserId = Number(req.params.friendUserId);
    const roundId = Number(req.params.roundId);

    if (!myUserId) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (!Number.isFinite(friendUserId) || friendUserId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid_friend_user_id",
      });
    }

    if (!Number.isFinite(roundId) || roundId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid_round_id",
      });
    }

    // Confirm the viewer and target user are friends.
    const friendship = await db.query(
      `
      SELECT id
      FROM user_friends
      WHERE status = 'accepted'
        AND (
          (requester_user_id = $1 AND addressee_user_id = $2)
          OR
          (requester_user_id = $2 AND addressee_user_id = $1)
        )
      LIMIT 1;
      `,
      [myUserId, friendUserId]
    );

    if (!friendship.rows.length) {
      return res.status(403).json({
        ok: false,
        error: "not_friends",
      });
    }

    // -------------------------------------------------
    // Work out which player slot belongs to the friend.
    //
    // Owner = Player 1
    // Shared participant = their round_participants slot
    // -------------------------------------------------
    const accessRes = await db.query(
      `
      SELECT
        r.id,
        r.user_id AS owner_user_id,

        CASE
          WHEN r.user_id = $2 THEN 1
          ELSE rp.player_number
        END AS player_number

      FROM rounds r

      LEFT JOIN round_participants rp
        ON rp.round_id = r.id
       AND rp.user_id = $2

      WHERE r.id = $1
  AND r.linked_master_round_id IS NULL
  AND ${legacyRoundOnly("r.id")}
  AND (
          r.user_id = $2
          OR rp.user_id = $2
        )

      LIMIT 1;
      `,
      [roundId, friendUserId]
    );

    if (!accessRes.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "round_not_found",
      });
    }

    const playerNumber = Number(
      accessRes.rows[0].player_number || 1
    );

    const data = await getRoundWithHoles(roundId);

    if (!data) {
      return res.status(404).json({
        ok: false,
        error: "round_not_found",
      });
    }

    // -------------------------------------------------
    // Return the friend's own score in each hole.
    //
    // This is important because getRoundWithHoles()
    // contains the shared master scorecard.
    // -------------------------------------------------
    const holes = (data.holes || []).map((hole) => {
      const strokesByPlayer =
        hole.strokes_by_player &&
        typeof hole.strokes_by_player === "object"
          ? hole.strokes_by_player
          : {};

      const puttsByPlayer =
        hole.putts_by_player &&
        typeof hole.putts_by_player === "object"
          ? hole.putts_by_player
          : {};

      let playerStrokes = null;
      let playerPutts = null;

      if (playerNumber === 1) {
        playerStrokes =
          strokesByPlayer["1"] ??
          hole.strokes ??
          null;

        playerPutts =
          puttsByPlayer["1"] ??
          hole.putts ??
          null;
      } else {
        playerStrokes =
          strokesByPlayer[String(playerNumber)] ??
          null;

        playerPutts =
          puttsByPlayer[String(playerNumber)] ??
          null;
      }

      return {
        ...hole,

        // Keep full shared values available
        strokes_by_player: strokesByPlayer,
        putts_by_player: puttsByPlayer,

        // But expose the selected friend's values as
        // the normal strokes/putts fields so the
        // existing frontend can render the scorecard.
        strokes:
          playerStrokes === null
            ? null
            : Number(playerStrokes),

        putts:
          playerPutts === null
            ? null
            : Number(playerPutts),
      };
    });

    return res.json({
      ok: true,

      round: {
        ...data.round,

        // Tell frontend which participant is being viewed.
        player_number: playerNumber,
        viewed_user_id: friendUserId,
      },

      holes,
    });
  } catch (err) {
    console.error(
      "GET /api/rounds/friend/:friendUserId/round/:roundId error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail: err?.message,
    });
  }
});

router.post("/from-upcoming/:upcomingId", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const upcomingId = Number(req.params.upcomingId);

    if (!userId) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (!Number.isFinite(upcomingId) || upcomingId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid_upcoming_id",
      });
    }

    await ensureSharedRoundColumns();

    // -------------------------------------------------
    // 1. Confirm this user belongs to the upcoming round
    // -------------------------------------------------
    const { rows } = await db.query(
      `
      SELECT *
      FROM upcoming_rounds ur
      WHERE ur.id = $1
        AND (
          ur.user_id = $2
          OR EXISTS (
            SELECT 1
            FROM upcoming_round_shares s
            WHERE s.upcoming_round_id = ur.id
              AND s.shared_with_user_id = $2
          )
        )
      LIMIT 1;
      `,
      [upcomingId, userId]
    );

    if (!rows.length) {
      return res.status(404).json({
        ok: false,
        error: "upcoming_round_not_found",
      });
    }

    const upcoming = rows[0];

    // -------------------------------------------------
    // 2. Get all TeeRadar participants
    // Owner first, then shared friends.
    // -------------------------------------------------
    const participantsRes = await db.query(
      `
      SELECT DISTINCT ON (participant_id)
        participant_id AS id,
        email,
        name,
        sort_order
      FROM (
        SELECT
          u.id AS participant_id,
          u.email,
          COALESCE(
            NULLIF(u.display_name, ''),
            split_part(u.email, '@', 1)
          ) AS name,
          0 AS sort_order
        FROM upcoming_rounds ur
        JOIN users u
          ON u.id = ur.user_id
        WHERE ur.id = $1

        UNION ALL

        SELECT
          u.id AS participant_id,
          u.email,
          COALESCE(
            NULLIF(u.display_name, ''),
            split_part(u.email, '@', 1)
          ) AS name,
          1 AS sort_order
        FROM upcoming_round_shares s
        JOIN users u
          ON u.id = s.shared_with_user_id
        WHERE s.upcoming_round_id = $1
      ) participants_raw
      ORDER BY participant_id, sort_order ASC;
      `,
      [upcomingId]
    );

    let participants = participantsRes.rows || [];

    // Owner first for Player 1, then everyone else.
    participants.sort((a, b) => {
      const aSort = Number(a.sort_order || 0);
      const bSort = Number(b.sort_order || 0);

      if (aSort !== bSort) {
        return aSort - bSort;
      }

      return String(a.name || "").localeCompare(
        String(b.name || "")
      );
    });

    participants = participants.slice(0, 4);

    if (!participants.length) {
      return res.status(500).json({
        ok: false,
        error: "no_participants",
      });
    }

    const playerNames = participants.map(
      (p) =>
        String(
          p.name ||
          p.email ||
          "Player"
        ).trim()
    );

    const playerUserIds = participants.map(
      (p) => Number(p.id)
    );

    const playersCount = clampPlayers(
      participants.length
    );

    // -------------------------------------------------
    // 3. Check whether ONE shared live round already
    // exists for this upcoming round.
    //
    // IMPORTANT:
    // We deliberately do NOT filter by user_id.
    // Every participant must receive the SAME round.
    // -------------------------------------------------
    const existingRoundRes = await db.query(
      `
      SELECT id
      FROM rounds
      WHERE shared_upcoming_round_id = $1
  AND linked_master_round_id IS NULL
  AND ${legacyRoundOnly("rounds.id")}
ORDER BY created_at ASC, id ASC
      LIMIT 1;
      `,
      [upcomingId]
    );

    let roundId = null;

    if (existingRoundRes.rows.length) {
      roundId = Number(
        existingRoundRes.rows[0].id
      );

      // Keep participant information current in case
      // somebody was added to the upcoming round after
      // the scorecard was first created.
      await db.query(
        `
        UPDATE rounds
        SET
          players_count = $2,
          player_names = $3::jsonb,
          player_user_ids = $4::jsonb
        WHERE id = $1;
        `,
        [
          roundId,
          playersCount,
          JSON.stringify(playerNames),
          JSON.stringify(playerUserIds),
        ]
      );

      await registerRoundParticipants({
  roundId,
  ownerUserId: Number(upcoming.user_id),
  playerUserIds,
  playersCount,
});

      console.log(
        "🟩 FROM_UPCOMING using existing shared round",
        {
          upcomingId,
          roundId,
          requestedByUserId: userId,
          playerUserIds,
        }
      );
    } else {
      // -------------------------------------------------
      // 4. No scorecard exists yet.
      //
      // Create ONE round owned by the upcoming-round
      // creator, containing every TeeRadar participant.
      // -------------------------------------------------
      const ownerUserId =
        Number(upcoming.user_id);

      const result =
        await createRoundWithSeededHoles({
          userId: ownerUserId,
          course: upcoming.course,
          state: upcoming.state,
          holes: upcoming.holes || 18,
          layout: null,
          par_mode: "published",

          players_count: playersCount,
          player_names: playerNames,
          player_user_ids: playerUserIds,

          shared_upcoming_round_id: upcomingId,
        });

      if (!result?.ok || !result?.round?.id) {
        return res.status(
          result?.status || 500
        ).json({
          ok: false,
          error:
            result?.error ||
            "shared_round_not_created",
          detail: result?.detail,
        });
      }

      roundId = Number(result.round.id);

      console.log(
        "🟩 FROM_UPCOMING created shared round",
        {
          upcomingId,
          roundId,
          ownerUserId,
          requestedByUserId: userId,
          playerUserIds,
        }
      );
    }

    // -------------------------------------------------
    // 5. Return THE SAME scorecard to whoever pressed
    // Start/Open.
    // -------------------------------------------------
    const data =
      await getRoundWithHoles(roundId);

    if (!data?.round) {
      return res.status(500).json({
        ok: false,
        error: "shared_round_not_found",
      });
    }

    return res.json({
      ok: true,
      roundId: data.round.id,
      round: data.round,
      holes: data.holes || [],
      participants,
    });
  } catch (err) {
    console.error(
      "POST /api/rounds/from-upcoming/:upcomingId error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail: err?.message,
    });
  }
});

// -------------------------------------------------
// Save and finish a round, including incomplete rounds.
// Does not modify scores, putts or tracked shots.
// -------------------------------------------------
router.post("/:id/finish", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised"
      });
    }

    if (!Number.isInteger(roundId) || roundId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid round id"
      });
    }

    const access = await getRoundViewerAccess(
      roundId,
      userId
    );

    if (!access.can_access || !access.is_owner) {
      return res.status(403).json({
        ok: false,
        error: "Only the round owner can finish this shared round."
      });
    }

        const result = await db.query(
      `
      UPDATE rounds
      SET finished_at = COALESCE(finished_at, NOW()),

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
        AND linked_master_round_id IS NULL

      RETURNING
        id,
        finished_at,
        started_at,
        completed_at,
        duration_seconds,
        duration_source;
      `,
      [roundId, userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "round not found"
      });
    }

    return res.json({
      ok: true,
      round: result.rows[0]
    });

  } catch (err) {
    console.error("Finish round failed:", err);

    return res.status(500).json({
      ok: false,
      error: "Could not finish round"
    });
  }
});
// Get one round + holes (must own it)
router.get("/:id", requireAuth, async (req, res) => {
  try {
    const userId =
      Number(req.user?.id);

    const roundId =
      Number(req.params.id);

    if (
      !Number.isFinite(userId) ||
      userId <= 0
    ) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (
      !Number.isFinite(roundId) ||
      roundId <= 0
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid round id",
      });
    }

    const access =
      await getRoundViewerAccess(
        roundId,
        userId
      );

    if (!access.can_access) {
      return res.status(403).json({
        ok: false,
        error: "forbidden",
      });
    }

    const data =
      await getRoundWithHoles(
        roundId
      );

    if (!data) {
      return res.status(404).json({
        ok: false,
        error: "round not found",
      });
    }

    /*
     * Add viewer-specific metadata.
     *
     * Important:
     * Do NOT change the actual owner/user_id.
     */
    const round = {
      ...data.round,

      is_owner:
        access.is_owner,

      player_number:
        access.player_number,
    };

    return res.json({
      ok: true,

      round,

      holes:
        data.holes,
    });

  } catch (err) {
    console.error(
      "GET /api/rounds/:id error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
    });
  }
});

// Bulk save all holes
router.put("/:id", requireAuth, async (req, res) => {
  try {
    const userId =
      Number(req.user?.id);

    const roundId =
      Number(req.params.id);

    if (
      !Number.isFinite(userId) ||
      userId <= 0
    ) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (
      !Number.isFinite(roundId) ||
      roundId <= 0
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid round id",
      });
    }

    const owner =
      await getRoundOwner(
        roundId
      );

    if (!owner) {
      return res.status(404).json({
        ok: false,
        error: "round not found",
      });
    }

    // -------------------------------------------------
    // ✅ FULL ROUND BULK SAVE = OWNER ONLY
    //
    // Player 2–4 must use:
    //
    // PUT /api/rounds/:id/hole/:n
    //
    // This protects the ONE shared master scorecard
    // from stale full-round saves coming from another
    // participant's phone.
    // -------------------------------------------------
    if (
      Number(owner.user_id) !==
      userId
    ) {
      return res.status(403).json({
        ok: false,
        error:
          "owner_only_bulk_save",
      });
    }

    // -------------------------------------------------
    // Check whether this round had any scores BEFORE
    // this save.
    //
    // If it had none, and this save adds the first
    // score, friends should receive the existing
    // "started a round" notification.
    // -------------------------------------------------
    const beforeStartCheck =
      await db.query(
        `
        SELECT
          COUNT(*)::int
            AS scored_holes

        FROM round_holes

        WHERE round_id = $1

          AND (
            strokes IS NOT NULL

            OR (
              strokes_by_player
                IS NOT NULL

              AND strokes_by_player
                <> '{}'::jsonb
            )
          );
        `,
        [
          roundId,
        ]
      );

    const hadStartedBefore =
      Number(
        beforeStartCheck
          .rows[0]
          ?.scored_holes || 0
      ) > 0;

    const holes =
      req.body?.holes;

    if (!Array.isArray(holes)) {
      return res.status(400).json({
        ok: false,
        error:
          "holes array is required",
      });
    }

    const newPlayersCount =
      clampPlayers(
        req.body?.players_count ??
        req.body?.playersCount ??
        owner.players_count ??
        1
      );

    let newPlayerNames = [];

    if (
      Array.isArray(
        req.body?.player_names
      )
    ) {
      newPlayerNames =
        req.body.player_names.map(
          (x) =>
            String(
              x || ""
            ).trim()
        );
    }

    newPlayerNames.length =
      newPlayersCount;

    await ensurePlayerNamesColumn();
    await ensureSharedRoundColumns();

    const incomingPlayerUserIds =
      Array.isArray(
        req.body?.player_user_ids
      )
        ? req.body.player_user_ids
        : owner.player_user_ids;

    const newPlayerUserIds =
      cleanPlayerUserIds(
        incomingPlayerUserIds,
        newPlayersCount,
        owner.user_id
      );

    /*
     * Keep round_participants aligned with the
     * authoritative master round.
     */
    await registerRoundParticipants({
      roundId,
      ownerUserId:
        Number(owner.user_id),

      playerUserIds:
        newPlayerUserIds,

      playersCount:
        newPlayersCount,
    });

   const client = await db.connect();

try {
  await client.query("BEGIN");

  // -------------------------------------------------
  // Update round metadata inside the transaction.
  // -------------------------------------------------
  await client.query(
      `
      UPDATE rounds

      SET
        players_count = $2,
        player_names = $3::jsonb,
        player_user_ids = $4::jsonb

      WHERE id = $1;
      `,
      [
        roundId,
        newPlayersCount,
        JSON.stringify(
          newPlayerNames
        ),
        JSON.stringify(
          newPlayerUserIds
        ),
      ]
    );

    // -------------------------------------------------
    // Save every supplied hole.
    //
    // Because this route is now OWNER ONLY, replacing
    // the full player maps here is safe.
    //
    // Participants never use this route.
    // -------------------------------------------------
    for (const h of holes) {
      const holeNum =
        Number(
          h?.hole_number ??
          h?.hole ??
          h?.number
        );

      if (
        !Number.isFinite(
          holeNum
        ) ||
        holeNum <= 0
      ) {
        continue;
      }

      const parVal =
        h?.par === null ||
        typeof h?.par ===
          "undefined" ||
        h?.par === ""
          ? null
          : Number(h.par);

      const distVal =
        h?.distance_m === null ||
        typeof h?.distance_m ===
          "undefined" ||
        h?.distance_m === ""
          ? (
              h?.distance === null ||
              typeof h?.distance ===
                "undefined" ||
              h?.distance === ""
                ? null
                : Number(
                    h.distance
                  )
            )
          : Number(
              h.distance_m
            );

      const strokesMap =
        cleanPlayerMap(
          h?.strokes_by_player ||
          h?.strokesByPlayer ||
          {}
        );

      const puttsMap =
        cleanPlayerMap(
          h?.putts_by_player ||
          h?.puttsByPlayer ||
          {}
        );

      /*
       * Legacy compatibility:
       *
       * round_holes.strokes / putts represent
       * Player 1.
       */
      const strokesVal =
        typeof strokesMap["1"] !==
        "undefined"
          ? strokesMap["1"]
          : (
              h?.strokes === null ||
              typeof h?.strokes ===
                "undefined" ||
              h?.strokes === ""
                ? null
                : Number(
                    h.strokes
                  )
            );

      const puttsVal =
        typeof puttsMap["1"] !==
        "undefined"
          ? puttsMap["1"]
          : (
              h?.putts === null ||
              typeof h?.putts ===
                "undefined" ||
              h?.putts === ""
                ? null
                : Number(
                    h.putts
                  )
            );

      await client.query(
        `
        INSERT INTO round_holes (
          round_id,
          hole_number,
          par,
          distance_m,
          strokes,
          putts,
          strokes_by_player,
          putts_by_player
        )

        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7::jsonb,
          $8::jsonb
        )

        ON CONFLICT (
          round_id,
          hole_number
        )

        DO UPDATE SET
          par =
            EXCLUDED.par,

          distance_m =
            EXCLUDED.distance_m,

          strokes =
            EXCLUDED.strokes,

          putts =
            EXCLUDED.putts,

          strokes_by_player =
            EXCLUDED.strokes_by_player,

          putts_by_player =
            EXCLUDED.putts_by_player;
        `,
        [
          roundId,
          holeNum,

          Number.isFinite(
            parVal
          )
            ? parVal
            : null,

          Number.isFinite(
            distVal
          )
            ? distVal
            : null,

          Number.isFinite(
            strokesVal
          )
            ? strokesVal
            : null,

          Number.isFinite(
            puttsVal
          )
            ? puttsVal
            : null,

          JSON.stringify(
            strokesMap
          ),

          JSON.stringify(
            puttsMap
          ),
        ]
      );
    }

        await client.query("COMMIT");

  } catch (transactionErr) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      console.warn(
        "PUT /api/rounds/:id rollback failed:",
        rollbackErr?.message || rollbackErr
      );
    }

    throw transactionErr;

  } finally {
    client.release();
  }

  const data =
    await getRoundWithHoles(
      roundId
    );

    // -------------------------------------------------
    // Existing "friend started round" notification
    // -------------------------------------------------
    if (!hadStartedBefore) {
      const hasScoreNow =
        (holes || []).some(
          (h) => {
            const strokesMap =
              cleanPlayerMap(
                h?.strokes_by_player ||
                h?.strokesByPlayer ||
                {}
              );

            if (
              Object.keys(
                strokesMap
              ).length > 0
            ) {
              return true;
            }

            const strokes =
              h?.strokes === null ||
              typeof h?.strokes ===
                "undefined" ||
              h?.strokes === ""
                ? null
                : Number(
                    h.strokes
                  );

            return Number.isFinite(
              strokes
            );
          }
        );

      if (hasScoreNow) {
        try {
          await notifyFriendsRoundStarted({
            /*
             * This route is owner-only, but explicitly
             * use the master round owner anyway.
             */
            userId:
              Number(
                owner.user_id
              ),

            roundId,

            course:
              data?.round?.course,

            layout:
              data?.round?.layout,
          });

        } catch (notifyErr) {
          console.warn(
            "FRIEND_STARTED_ROUND notification failed:",
            notifyErr?.message ||
            notifyErr
          );
        }
      }
    }

    // -------------------------------------------------
    // Analytics
    //
    // Bulk save is owner-only, so this records the
    // master's Player 1 round completion.
    //
    // We'll handle participant completion/stats through
    // the shared participant architecture separately.
    // -------------------------------------------------
    try {
      const holesCount =
        Number(
          data?.round?.holes
        );

      const complete =
        isCompleteFromPayload(
          holes,
          holesCount
        );

      if (complete) {
        await recordEvent({
          type:
            "round_played",

          userId:
            String(
              owner.user_id
            ),

          courseName:
            data?.round?.course ||
            null,

          roundId:
            Number(roundId),
        });
      }

    } catch (e) {
      console.warn(
        "round_played analytics failed:",
        e?.message || e
      );
    }

    // -------------------------------------------------
    // Recalculate Player 1 / owner's handicap.
    //
    // Once we replace the handicap query with the new
    // participant-aware version, each participant will
    // also get their own player slot counted correctly.
    // -------------------------------------------------
    let handicap = null;

    try {
      handicap =
        await recalculateTeeRadarHandicap(
          Number(
            owner.user_id
          )
        );

    } catch (hErr) {
      console.warn(
        "TeeRadar handicap recalculation failed:",
        hErr?.message || hErr
      );
    }

    return res.json({
      ok: true,

      round:
        data.round,

      holes:
        data.holes,

      handicap,
    });

  } catch (err) {
  console.error(
    "PUT /api/rounds/:id error:",
    err
  );

  return res.status(500).json({
    ok: false,
    error: "internal error",
    detail:
      err?.message,
  });
}
});

// -------------------------------------------------
// ✅ Collaborative single-hole update
//
// Updates ONE hole only.
//
// For shared live rounds:
// - owner and attached TeeRadar players can score
// - each user only writes to their own player slot
// - another player's existing score is preserved
//
// This prevents two phones from overwriting each
// other's scorecard data with stale full-round saves.
// -------------------------------------------------

router.put("/:id/hole/:n", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);
    const holeNum = Number(req.params.n);

    if (!Number.isFinite(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (!Number.isFinite(roundId) || roundId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid round id",
      });
    }

    if (!Number.isFinite(holeNum) || holeNum <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid hole number",
      });
    }

    await ensureSharedRoundColumns();

    const owner = await getRoundOwner(roundId);

    if (!owner) {
      return res.status(404).json({
        ok: false,
        error: "round not found",
      });
    }

    // Owner or attached TeeRadar participant.
    const canAccess = await canUserAccessRound(
      roundId,
      userId
    );

    if (!canAccess) {
      return res.status(403).json({
        ok: false,
        error: "forbidden",
      });
    }

    const holesCount = Number(owner.holes || 0);

    if (
      Number.isFinite(holesCount) &&
      holesCount > 0 &&
      holeNum > holesCount
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid hole number",
      });
    }

    // Identify the logged-in player's slot.
    await ensureRoundParticipantsTable();

    const participantRes = await db.query(
      `
      SELECT player_number
      FROM round_participants
      WHERE round_id = $1
        AND user_id = $2
      LIMIT 1;
      `,
      [roundId, userId]
    );

    let attachedPlayerNumber = null;

    if (participantRes.rows.length) {
      attachedPlayerNumber = Number(
        participantRes.rows[0].player_number
      );
    }

    // Backwards compatibility for old rounds.
    if (
      !Number.isFinite(attachedPlayerNumber) &&
      Number(owner.user_id) === userId
    ) {
      attachedPlayerNumber = 1;
    }

    if (!Number.isFinite(attachedPlayerNumber)) {
      return res.status(403).json({
        ok: false,
        error: "player_not_attached_to_round",
      });
    }

    // Any attached participant can score any player.
    const requestedPlayerNumber = Number(
      req.body?.player_number
    );

    const playerNumber =
      Number.isInteger(requestedPlayerNumber) &&
      requestedPlayerNumber >= 1 &&
      requestedPlayerNumber <=
        clampPlayers(owner.players_count || 1)
        ? String(requestedPlayerNumber)
        : String(attachedPlayerNumber);

    const {
      strokes,
      putts,
      par,
      distance_m,
      distance,
    } = req.body || {};

    // Only modify fields explicitly supplied.
    const hasStrokes =
  Object.prototype.hasOwnProperty.call(
    req.body || {},
    "strokes"
  );

const strokesIfMissing =
  req.body?.strokes_if_missing === true;

const hasPutts =
  Object.prototype.hasOwnProperty.call(
    req.body || {},
    "putts"
  );

    const strokesVal =
      strokes === null ||
      typeof strokes === "undefined" ||
      strokes === ""
        ? null
        : Number(strokes);

    const puttsVal =
      putts === null ||
      typeof putts === "undefined" ||
      putts === ""
        ? null
        : Number(putts);

    const parVal =
      par === null ||
      typeof par === "undefined" ||
      par === ""
        ? null
        : Number(par);

    const distValRaw =
      typeof distance_m !== "undefined"
        ? distance_m
        : distance;

    const distVal =
      distValRaw === null ||
      typeof distValRaw === "undefined" ||
      distValRaw === ""
        ? null
        : Number(distValRaw);

    // Check whether the round had already started.
    const beforeStartCheck = await db.query(
      `
      SELECT COUNT(*)::int AS scored_holes
      FROM round_holes
      WHERE round_id = $1
        AND (
          strokes IS NOT NULL
          OR (
            strokes_by_player IS NOT NULL
            AND strokes_by_player <> '{}'::jsonb
          )
        );
      `,
      [roundId]
    );

    const hadStartedBefore =
      Number(
        beforeStartCheck.rows[0]?.scored_holes || 0
      ) > 0;

    const client = await db.connect();

    let savedHole = null;

    try {
      await client.query("BEGIN");

      // Ensure the hole exists.
      await client.query(
        `
        INSERT INTO round_holes (
          round_id,
          hole_number,
          par,
          distance_m,
          strokes,
          putts,
          strokes_by_player,
          putts_by_player
        )
        VALUES (
          $1,
          $2,
          NULL,
          NULL,
          NULL,
          NULL,
          '{}'::jsonb,
          '{}'::jsonb
        )
        ON CONFLICT (round_id, hole_number)
        DO NOTHING;
        `,
        [roundId, holeNum]
      );

      // Update only the requested player's key
      // and only the supplied score fields.
      const result = await client.query(
        `
        UPDATE round_holes
        SET
          par = COALESCE($4, par),

          distance_m = COALESCE(
            $5,
            distance_m
          ),

          strokes_by_player =
  CASE
    WHEN NOT $10::boolean THEN
      strokes_by_player

    WHEN $12::boolean AND (
      COALESCE(
        strokes_by_player ->> $3::text,
        CASE
          WHEN $3::text = '1' THEN strokes::text
          ELSE NULL
        END
      ) IS NOT NULL
    ) THEN
      strokes_by_player

    WHEN $6::boolean THEN
                COALESCE(
                  strokes_by_player,
                  '{}'::jsonb
                ) - $3::text

              ELSE
                jsonb_set(
                  COALESCE(
                    strokes_by_player,
                    '{}'::jsonb
                  ),
                  ARRAY[$3::text],
                  to_jsonb($7::integer),
                  true
                )
            END,

          putts_by_player =
            CASE
              WHEN NOT $11::boolean THEN
                putts_by_player

              WHEN $8::boolean THEN
                COALESCE(
                  putts_by_player,
                  '{}'::jsonb
                ) - $3::text

              ELSE
                jsonb_set(
                  COALESCE(
                    putts_by_player,
                    '{}'::jsonb
                  ),
                  ARRAY[$3::text],
                  to_jsonb($9::integer),
                  true
                )
            END,

          -- Legacy columns represent Player 1.
          strokes =
  CASE
    WHEN $3::text = '1'
      AND $10::boolean
      AND NOT (
        $12::boolean AND
        COALESCE(
          strokes_by_player ->> $3::text,
          strokes::text
        ) IS NOT NULL
      )
      THEN $7
    ELSE strokes
  END,

          putts =
            CASE
              WHEN $3::text = '1'
                AND $11::boolean
                THEN $9
              ELSE putts
            END

        WHERE
          round_id = $1
          AND hole_number = $2

        RETURNING
          hole_number,
          par,
          distance_m,
          strokes,
          putts,
          strokes_by_player,
          putts_by_player;
        `,
        [
          roundId,
          holeNum,
          playerNumber,

          Number.isFinite(parVal)
            ? parVal
            : null,

          Number.isFinite(distVal)
            ? distVal
            : null,

          !Number.isFinite(strokesVal),

          Number.isFinite(strokesVal)
            ? strokesVal
            : null,

          !Number.isFinite(puttsVal),

          Number.isFinite(puttsVal)
            ? puttsVal
            : null,

          hasStrokes,
          hasPutts,
          strokesIfMissing,
        ]
      );

      savedHole = result.rows[0] || null;

      await client.query("COMMIT");

    } catch (transactionErr) {
      try {
        await client.query("ROLLBACK");
      } catch {}

      throw transactionErr;

    } finally {
      client.release();
    }

    // Preserve existing friend notification.
    if (
      !hadStartedBefore &&
      hasStrokes &&
      Number.isFinite(strokesVal)
    ) {
      try {
        await notifyFriendsRoundStarted({
          userId: Number(owner.user_id),
          roundId,
          course: owner.course,
          layout: owner.layout,
        });
      } catch (notifyErr) {
        console.warn(
          "FRIEND_STARTED_ROUND notification failed:",
          notifyErr?.message || notifyErr
        );
      }
    }

    console.log(
      "✅ collaborative hole saved",
      {
        roundId,
        holeNum,
        userId,
        playerNumber,
        hasStrokes,
        hasPutts,
        strokes: hasStrokes
          ? strokesVal
          : "unchanged",
        putts: hasPutts
          ? puttsVal
          : "unchanged",
      }
    );

    return res.json({
      ok: true,
      roundId,
      holeNumber: holeNum,
      playerNumber: Number(playerNumber),
      hole: savedHole,
    });

  } catch (err) {
    console.error(
      "PUT /api/rounds/:id/hole/:n error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail: err?.message,
    });
  }
});


// -------------------------------------------------
// Remove a shared round from MY account only
//
// Participant only:
// - does NOT delete the master round
// - does NOT delete hole scores
// - does NOT affect other players
// - removes this round from My Rounds
// - removes it from Friends activity/stats
// - removes it from this user's handicap history
// -------------------------------------------------
router.delete("/:id/participation", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);

    if (
      !Number.isFinite(userId) ||
      userId <= 0
    ) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (
      !Number.isFinite(roundId) ||
      roundId <= 0
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid round id",
      });
    }

    await ensureRoundParticipantsTable();
    await ensureSharedRoundColumns();

    // ---------------------------------------------
    // Load the master round.
    // ---------------------------------------------
    const roundRes = await db.query(
      `
      SELECT
        id,
        user_id,
        player_user_ids
      FROM rounds
WHERE id = $1
  AND linked_master_round_id IS NULL
  AND ${legacyRoundOnly("rounds.id")}
LIMIT 1;
      `,
      [roundId]
    );

    if (!roundRes.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "round not found",
      });
    }

    const round = roundRes.rows[0];

    // ---------------------------------------------
    // Owner must use normal Delete Round.
    // This route is only for Player 2 / 3 / 4.
    // ---------------------------------------------
    if (Number(round.user_id) === userId) {
      return res.status(400).json({
        ok: false,
        error: "owner_cannot_remove_participation",
      });
    }

    // ---------------------------------------------
    // Find this user's player slot.
    // ---------------------------------------------
    const participantRes = await db.query(
      `
      SELECT player_number
      FROM round_participants
      WHERE round_id = $1
        AND user_id = $2
      LIMIT 1;
      `,
      [roundId, userId]
    );

    if (!participantRes.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "participation_not_found",
      });
    }

    const playerNumber =
      Number(participantRes.rows[0].player_number);

    await db.query("BEGIN");

    try {
      // -------------------------------------------
      // Remove their participant relationship.
      // -------------------------------------------
      await db.query(
        `
        DELETE FROM round_participants
        WHERE round_id = $1
          AND user_id = $2;
        `,
        [roundId, userId]
      );

      // -------------------------------------------
      // Also clear their TeeRadar user ID from the
      // master round's player_user_ids slot.
      //
      // IMPORTANT:
      // We do NOT remove the player slot itself.
      // Their historical score remains on the
      // master scorecard for the other players.
      // -------------------------------------------
      let playerUserIds = [];

      if (Array.isArray(round.player_user_ids)) {
        playerUserIds = [...round.player_user_ids];
      } else {
        try {
          playerUserIds =
            JSON.parse(round.player_user_ids || "[]");

          if (!Array.isArray(playerUserIds)) {
            playerUserIds = [];
          }
        } catch (_) {
          playerUserIds = [];
        }
      }

      const slotIndex = playerNumber - 1;

      if (
        slotIndex >= 0 &&
        slotIndex < playerUserIds.length
      ) {
        playerUserIds[slotIndex] = null;

        await db.query(
          `
          UPDATE rounds
          SET player_user_ids = $2::jsonb
          WHERE id = $1;
          `,
          [
            roundId,
            JSON.stringify(playerUserIds),
          ]
        );
      }

      await db.query("COMMIT");
    } catch (txErr) {
      await db.query("ROLLBACK");
      throw txErr;
    }

    // ---------------------------------------------
    // Recalculate THIS user's handicap now that
    // the round no longer belongs to their history.
    // ---------------------------------------------
    let handicap = null;

    try {
      handicap =
        await recalculateTeeRadarHandicap(userId);
    } catch (hErr) {
      console.warn(
        "TeeRadar handicap recalculation after participation removal failed:",
        hErr?.message || hErr
      );
    }

    return res.json({
      ok: true,
      removed: true,
      round_id: roundId,
      player_number: playerNumber,
      handicap,
    });
  } catch (err) {
    console.error(
      "DELETE /api/rounds/:id/participation error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail: err?.message,
    });
  }
});

// -------------------------------------------------
// Remove a shared round from MY account only
//
// Participant only:
// - does NOT delete the master round
// - does NOT delete hole scores
// - does NOT affect other players
// - removes this round from My Rounds
// - removes it from Friends activity/stats
// -------------------------------------------------
router.delete("/:id/participation", requireAuth, async (req, res) => {
  try {
    const userId = Number(req.user?.id);
    const roundId = Number(req.params.id);

    if (!Number.isFinite(userId) || userId <= 0) {
      return res.status(401).json({
        ok: false,
        error: "unauthorised",
      });
    }

    if (!Number.isFinite(roundId) || roundId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "invalid round id",
      });
    }

    await ensureRoundParticipantsTable();
    await ensureSharedRoundColumns();

    // Find the master round.
    const roundRes = await db.query(
      `
      SELECT
        id,
        user_id,
        player_user_ids
      FROM rounds
WHERE id = $1
  AND linked_master_round_id IS NULL
  AND ${legacyRoundOnly("rounds.id")}
LIMIT 1;
      `,
      [roundId]
    );

    if (!roundRes.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "round not found",
      });
    }

    const round = roundRes.rows[0];

    // The master owner must use the normal delete route.
    if (Number(round.user_id) === userId) {
      return res.status(400).json({
        ok: false,
        error: "owner_cannot_remove_participation",
      });
    }

    // Make sure this user is actually attached to the round.
    const participantRes = await db.query(
      `
      SELECT player_number
      FROM round_participants
      WHERE round_id = $1
        AND user_id = $2
      LIMIT 1;
      `,
      [roundId, userId]
    );

    if (!participantRes.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "participation_not_found",
      });
    }

    const playerNumber =
      Number(participantRes.rows[0].player_number);

    await db.query("BEGIN");

    try {
      // Remove this user's link to the master round.
      await db.query(
        `
        DELETE FROM round_participants
        WHERE round_id = $1
          AND user_id = $2;
        `,
        [roundId, userId]
      );

      // Also clear this user's slot from player_user_ids so the
      // master round no longer considers this account attached.
      let playerUserIds = [];

      if (Array.isArray(round.player_user_ids)) {
        playerUserIds = [...round.player_user_ids];
      } else {
        try {
          playerUserIds =
            JSON.parse(round.player_user_ids || "[]");

          if (!Array.isArray(playerUserIds)) {
            playerUserIds = [];
          }
        } catch (_) {
          playerUserIds = [];
        }
      }

      const slotIndex = playerNumber - 1;

      if (
        slotIndex >= 0 &&
        slotIndex < playerUserIds.length
      ) {
        playerUserIds[slotIndex] = null;

        await db.query(
          `
          UPDATE rounds
          SET player_user_ids = $2::jsonb
          WHERE id = $1;
          `,
          [
            roundId,
            JSON.stringify(playerUserIds),
          ]
        );
      }

      await db.query("COMMIT");
    } catch (txErr) {
      await db.query("ROLLBACK");
      throw txErr;
    }

    // Recalculate this user's TeeRadar handicap now that
    // the round is no longer part of their history.
    let handicap = null;

    try {
      handicap =
        await recalculateTeeRadarHandicap(userId);
    } catch (hErr) {
      console.warn(
        "TeeRadar handicap recalculation after participation removal failed:",
        hErr?.message || hErr
      );
    }

    return res.json({
      ok: true,
      removed: true,
      round_id: roundId,
      player_number: playerNumber,
      handicap,
    });
  } catch (err) {
    console.error(
      "DELETE /api/rounds/:id/participation error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "internal error",
      detail: err?.message,
    });
  }
});

// Delete a round (must own it)
router.delete("/:id", requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id;
    const roundId = Number(req.params.id);

    if (!userId) return res.status(401).json({ ok: false, error: "unauthorised" });
    if (!Number.isFinite(roundId) || roundId <= 0) {
      return res.status(400).json({ ok: false, error: "invalid round id" });
    }

    const owner = await getRoundOwner(roundId);
    if (!owner) return res.status(404).json({ ok: false, error: "round not found" });
    if (owner.user_id !== userId) return res.status(403).json({ ok: false, error: "forbidden" });

    const result = await db.query(`DELETE FROM rounds WHERE id = $1`, [roundId]);

let handicap = null;

try {
  handicap = await recalculateTeeRadarHandicap(userId);
} catch (hErr) {
  console.warn("TeeRadar handicap recalculation after delete failed:", hErr?.message || hErr);
}

return res.json({ ok: true, deleted: result.rowCount || 0, handicap });
  } catch (err) {
    console.error("DELETE /api/rounds/:id error:", err);
    return res.status(500).json({ ok: false, error: "internal error" });
  }
});

export default router;
