import db from "./db.js";

import {
  normaliseGolfApiState
} from "./golfApiQuota.js";

// ============================================================
// AUTOMATIC IMPORT CONFIGURATION
// ============================================================

export const AUTOMATIC_STATES = Object.freeze([
  "WA",
  "VIC",
  "NSW",
  "QLD"
]);

export const STATE_MONTHLY_CALL_LIMIT = 10;

// ============================================================
// STATE ALIASES
// ============================================================

const STATE_ALIASES = Object.freeze({
  WA: ["WA", "WESTERN AUSTRALIA"],
  VIC: ["VIC", "VICTORIA"],
  NSW: ["NSW", "NEW SOUTH WALES"],
  QLD: ["QLD", "QUEENSLAND"]
});

// ============================================================
// SELECT COURSES REQUIRING DOWNLOAD
// ============================================================

export async function getAutomaticImportCandidates(
  state,
  limit = 10
) {

  const normalisedState =
    normaliseGolfApiState(state);

  if (!AUTOMATIC_STATES.includes(normalisedState)) {
    throw new Error(
      "Invalid automatic import state"
    );
  }

  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new Error(
      "Invalid automatic import candidate limit"
    );
  }

  const result = await db.query(`
    SELECT
      golfapi_course_id,
      golfapi_club_id,
      club_name,
      course_name,
      city,
      state,
      country,
      num_holes,
      has_gps,
      course_data_loaded,
      coordinates_loaded

    FROM golf_api_courses

    WHERE LOWER(TRIM(country)) = 'australia'

      AND UPPER(TRIM(state)) = ANY($1::text[])

      AND (
        course_data_loaded IS NOT TRUE

        OR (
          has_gps IS TRUE
          AND coordinates_loaded IS NOT TRUE
        )
      )

      AND NOT EXISTS (
        SELECT 1
        FROM golf_api_import_leases AS lease
        WHERE lease.course_id =
          golf_api_courses.golfapi_course_id
          AND lease.expires_at > NOW()
      )

    ORDER BY

      CASE
        WHEN course_data_loaded IS TRUE
          THEN 0
        ELSE 1
      END,

      club_name ASC NULLS LAST,
      course_name ASC NULLS LAST,
      golfapi_course_id ASC

    LIMIT $2
  `, [
    STATE_ALIASES[normalisedState],
    limit
  ]);

  return result.rows;
}

// ============================================================
// PREVIEW AUTOMATIC IMPORT QUEUE
// ============================================================

export async function previewAutomaticImports(
  limitPerState = 5
) {

  const results = [];

  for (const state of AUTOMATIC_STATES) {

    const courses =
      await getAutomaticImportCandidates(
        state,
        limitPerState
      );

    results.push({
      state,
      candidates: courses
    });

  }

  return results;
}
