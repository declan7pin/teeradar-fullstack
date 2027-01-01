import db from "./db.js";

import {
  normaliseGolfApiState
} from "./golfApiQuota.js";

// ============================================================
// CONFIGURATION
// ============================================================

export const AUTOMATIC_STATES = Object.freeze([
  "WA",
  "VIC",
  "NSW",
  "QLD"
]);

export const STATE_MONTHLY_CALL_LIMIT = 10;

const DEMAND_LOOKBACK_DAYS = 90;

const STATE_ALIASES = Object.freeze({
  WA: ["WA", "WESTERN AUSTRALIA"],
  VIC: ["VIC", "VICTORIA"],
  NSW: ["NSW", "NEW SOUTH WALES"],
  QLD: ["QLD", "QUEENSLAND"]
});

// ============================================================
// COURSE NAME NORMALISATION
// ============================================================

function normalisedNameSQL(column) {

  return `
    LOWER(
      TRIM(
        REGEXP_REPLACE(
          REGEXP_REPLACE(
            ${column},
            '[(](9|18)[[:space:]]+holes?[^)]*[)]$',
            '',
            'i'
          ),
          '[[:space:]]+',
          ' ',
          'g'
        )
      )
    )
  `;
}

// ============================================================
// SELECT AUTOMATIC IMPORT CANDIDATES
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

    WITH analytics_names AS (

      SELECT

        CASE
          WHEN type = 'round_created'
          THEN SPLIT_PART(course_name, ' - ', 1)
          ELSE course_name
        END AS base_name,

        type,
        n

      FROM analytics_daily_summary

      WHERE day >= CURRENT_DATE - $3::int

        AND type IN (
          'search_course',
          'course_booking_click',
          'round_created'
        )

        AND NULLIF(TRIM(course_name), '') IS NOT NULL

    ),

    demand AS (

      SELECT

        ${normalisedNameSQL("base_name")}
          AS course_key,

        COALESCE(
          SUM(n) FILTER (
            WHERE type = 'search_course'
          ),
          0
        ) AS searches,

        COALESCE(
          SUM(n) FILTER (
            WHERE type = 'course_booking_click'
          ),
          0
        ) AS booking_clicks,

        COALESCE(
          SUM(n) FILTER (
            WHERE type = 'round_created'
          ),
          0
        ) AS rounds_created

      FROM analytics_names

      GROUP BY 1

    ),

    candidates AS (

      SELECT

        c.golfapi_course_id,
        c.golfapi_club_id,
        c.club_name,
        c.course_name,
        c.city,
        c.state,
        c.country,
        c.num_holes,
        c.has_gps,
        c.course_data_loaded,
        c.coordinates_loaded,

        COALESCE(
          NULLIF(TRIM(c.golfapi_club_id), ''),
          NULLIF(LOWER(TRIM(c.club_name)), ''),
          c.golfapi_course_id
        ) AS club_key,

        GREATEST(
          COALESCE(club.searches, 0),
          COALESCE(course.searches, 0)
        ) AS searches,

        GREATEST(
          COALESCE(club.booking_clicks, 0),
          COALESCE(course.booking_clicks, 0)
        ) AS booking_clicks,

        GREATEST(
          COALESCE(club.rounds_created, 0),
          COALESCE(course.rounds_created, 0)
        ) AS rounds_created

      FROM golf_api_courses AS c

      LEFT JOIN demand AS club

        ON club.course_key =
          ${normalisedNameSQL("c.club_name")}

      LEFT JOIN demand AS course

        ON course.course_key =
          ${normalisedNameSQL("c.course_name")}

      WHERE LOWER(TRIM(c.country)) = 'australia'

        AND UPPER(TRIM(c.state)) = ANY($1::text[])

        AND (

          c.course_data_loaded IS NOT TRUE

          OR (

            c.has_gps IS TRUE

            AND c.coordinates_loaded IS NOT TRUE

          )

        )

        AND NOT EXISTS (

          SELECT 1

          FROM golf_api_import_leases AS lease

          WHERE lease.course_id =
            c.golfapi_course_id

            AND lease.expires_at > NOW()

        )

    ),

    scored AS (

      SELECT *,

        (
          searches
          + booking_clicks * 5
          + rounds_created * 10
        ) AS priority_score

      FROM candidates

    ),

    ranked AS (

      SELECT *,

        ROW_NUMBER() OVER (

          PARTITION BY club_key

          ORDER BY

            CASE
              WHEN course_data_loaded IS TRUE
                THEN 0
              ELSE 1
            END,

            priority_score DESC,

            course_name ASC NULLS LAST,

            golfapi_course_id ASC

        ) AS club_layout_rank

      FROM scored

    )

    SELECT *

    FROM ranked

    ORDER BY

      CASE
        WHEN course_data_loaded IS TRUE
          THEN 0
        ELSE 1
      END,

      club_layout_rank ASC,

      priority_score DESC,

      club_name ASC NULLS LAST,

      course_name ASC NULLS LAST,

      golfapi_course_id ASC

    LIMIT $2

  `, [
    STATE_ALIASES[normalisedState],
    limit,
    DEMAND_LOOKBACK_DAYS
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
