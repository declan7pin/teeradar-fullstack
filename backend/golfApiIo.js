// backend/golfApiIo.js

import db from "./db.js";
import { randomUUID } from "node:crypto";

import {
  normaliseGolfApiState,
  reserveGolfApiRequest,
  updateGolfApiProviderRemaining
} from "./golfApiQuota.js";

const BASE_URL =
  "https://golfapi.io/api/v2.3";

const API_KEY =
  (process.env.GOLF_API_IO_KEY || "").trim();


// =========================================================
// HELPERS
// =========================================================

function requireKey() {
  if (!API_KEY) {
    throw new Error(
      "GOLF_API_IO_KEY is not configured"
    );
  }
}


// ============================================================
// GOLFAPI MONTHLY QUOTA SWITCH
// ============================================================

function golfApiMonthlyQuotaEnabled() {
  return String(
    process.env.GOLF_API_MONTHLY_QUOTA_ENABLED || ""
  ).trim().toLowerCase() === "true";
}

// ============================================================
// PROTECTED GOLFAPI REQUEST
// ============================================================

async function golfApiGet(
  path,
  {
    automatic = false,
    state = null
  } = {}
) {

  requireKey();

if (
  automatic &&
  !golfApiMonthlyQuotaEnabled()
) {
  throw new Error(
    "Automatic GolfAPI downloads require monthly quota enforcement"
  );
}

let reservation = null;

  // ----------------------------------------------------------
  // RESERVE ONE API CALL BEFORE CONTACTING GOLFAPI
  // ----------------------------------------------------------

  if (golfApiMonthlyQuotaEnabled()) {

    reservation = await reserveGolfApiRequest({
      automatic,
      state,
      calls: 1
    });

  }

  // ----------------------------------------------------------
  // CONTACT GOLFAPI
  // ----------------------------------------------------------

  const response = await fetch(
    `${BASE_URL}${path}`,
    {
      signal: AbortSignal.timeout(25000),

      headers: {
        Authorization:
          `Bearer ${API_KEY}`,

        Accept:
          "application/json",
      },
    }
  );

  const text =
    await response.text();

  if (!response.ok) {
    throw new Error(
      `GolfAPI.io ${response.status}: ${text}`
    );
  }

  let json;

  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(
      "GolfAPI.io returned invalid JSON"
    );
  }

  // ----------------------------------------------------------
  // RECONCILE PROVIDER REMAINING ALLOWANCE
  // ----------------------------------------------------------

  if (
    json?.apiRequestsLeft !== undefined
  ) {

    console.log(
      "GolfAPI.io calls remaining:",
      json.apiRequestsLeft
    );

    if (reservation) {

     await updateGolfApiProviderRemaining(
  json.apiRequestsLeft,
  reservation.billing_period_key,
  {
    renewalProbe:
      reservation.renewal_probe === true
  }
);

    }
  }

  return json;
}


function toNullableNumber(value) {
  if (
    value === null ||
    value === undefined ||
    value === ""
  ) {
    return null;
  }

  const number =
    Number(value);

  return Number.isFinite(number)
    ? number
    : null;
}


function toBooleanGps(value) {
  return (
    value === true ||
    value === 1 ||
    value === "1"
  );
}


// =========================================================
// NORMALISE TEERADAR COURSE SEARCH NAMES
//
// TeeRadar names may contain display text that GolfAPI
// does not use, for example:
//
// "Araluen Golf Course - 18 holes"
// becomes:
// "araluen"
//
// This lets those display-name variations reuse the same
// permanent GolfAPI cache entry.
// =========================================================

function normaliseGolfApiSearchName(value) {
  let name =
    String(value || "")
      .toLowerCase()
      .trim();

  if (!name) {
    return "";
  }

  // -------------------------------------------------------
  // Remove TeeRadar round/template suffixes.
  // -------------------------------------------------------

  name = name
    .replace(
      /\(\s*18\s*holes?[^)]*\)/gi,
      " "
    )
    .replace(
      /\(\s*9\s*holes?[^)]*\)/gi,
      " "
    )
    .replace(
      /\b18\s*holes?\b/gi,
      " "
    )
    .replace(
      /\b9\s*holes?\b/gi,
      " "
    )
    .replace(
      /\bfront\s*9\b/gi,
      " "
    )
    .replace(
      /\bback\s*9\b/gi,
      " "
    )
    .replace(
      /\bwalking\b/gi,
      " "
    );

  // -------------------------------------------------------
  // Remove generic golf course wording.
  //
  // Do NOT remove links / country / estate / lakes etc.
  // because these may identify different layouts.
  // -------------------------------------------------------

  name = name
    .replace(
      /\bgolf\s+course\b/gi,
      " "
    )
    .replace(
      /\bgolf\s+club\b/gi,
      " "
    );

  name = name
    .replace(
      /\s*[-–—]\s*$/g,
      " "
    )
    .replace(
      /\s+/g,
      " "
    )
    .trim();

  return name;
}


// =========================================================
// DATABASE SCHEMA
// =========================================================

export async function ensureGolfApiCacheSchema() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS golf_api_courses (
      id BIGSERIAL PRIMARY KEY,

      golfapi_course_id TEXT UNIQUE NOT NULL,
      golfapi_club_id TEXT,

      club_name TEXT,
      course_name TEXT,

      city TEXT,
      state TEXT,
      country TEXT,
      address TEXT,

      num_holes INTEGER,
      has_gps BOOLEAN DEFAULT FALSE,

      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,

      measure TEXT,

      pars_men JSONB,
      indexes_men JSONB,

      pars_women JSONB,
      indexes_women JSONB,

      tees JSONB,

      coordinates JSONB,

      source_updated_at BIGINT,

      course_data_loaded BOOLEAN
        DEFAULT FALSE,

      coordinates_loaded BOOLEAN
        DEFAULT FALSE,

      created_at TIMESTAMPTZ
        DEFAULT NOW(),

      updated_at TIMESTAMPTZ
        DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS
      golf_api_courses_name_idx
    ON golf_api_courses (
      LOWER(course_name)
    );
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS
      golf_api_courses_club_name_idx
    ON golf_api_courses (
      LOWER(club_name)
    );
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS
      golf_api_courses_state_idx
    ON golf_api_courses (
      state
    );
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS
      golf_api_courses_country_idx
    ON golf_api_courses (
      country
    );
  `);
}


// =========================================================
// GET ONE CACHED COURSE
// =========================================================

export async function getCachedGolfApiCourse(
  courseId
) {
  await ensureGolfApiCacheSchema();

  const result =
    await db.query(
      `
      SELECT *
      FROM golf_api_courses
      WHERE golfapi_course_id = $1
      LIMIT 1
      `,
      [
        String(courseId),
      ]
    );

  return result.rows[0] || null;
}


// =========================================================
// SEARCH LOCAL CACHE FIRST
// =========================================================


export async function searchCachedGolfApiCourses({
  name,
  state,
  country = "Australia",
}) {
  await ensureGolfApiCacheSchema();

  const rawName = String(name || "")
    .trim()
    .toLowerCase();

  const normalisedName =
    normaliseGolfApiSearchName(name);

  if (!rawName) {
    return [];
  }

  // Escape SQL LIKE wildcard characters.
  const escapeLike = (value) =>
    value.replace(/[\\%_]/g, "\\$&");

  const searchTerms = [
    ...new Set(
      [rawName, normalisedName]
        .filter(Boolean)
    ),
  ];

  const conditions = [];
  const values = [];

  // Search both provider club and course names.
  const nameConditions = [];

  for (const term of searchTerms) {
    values.push(`%${escapeLike(term)}%`);

    const index = values.length;

    nameConditions.push(`
      (
        LOWER(COALESCE(club_name, ''))
          LIKE $${index} ESCAPE '\\'
        OR
        LOWER(COALESCE(course_name, ''))
          LIKE $${index} ESCAPE '\\'
      )
    `);
  }

  conditions.push(
    `(${nameConditions.join(" OR ")})`
  );

  if (state) {
    values.push(
      String(state).trim().toUpperCase()
    );

    conditions.push(`
      UPPER(TRIM(COALESCE(state, '')))
        = $${values.length}
    `);
  }

  if (country) {
    values.push(
      String(country).trim().toLowerCase()
    );

    conditions.push(`
      LOWER(TRIM(COALESCE(country, '')))
        = $${values.length}
    `);
  }

  const result = await db.query(
    `
      SELECT *
      FROM golf_api_courses
      WHERE ${conditions.join(" AND ")}
      ORDER BY
        club_name ASC,
        course_name ASC,
        golfapi_course_id ASC
      LIMIT 500
    `,
    values
  );

  // -------------------------------------------------------
  // RANK MATCHES
  // -------------------------------------------------------

  const normalise = (value) =>
    normaliseGolfApiSearchName(value)
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const queryName = normalise(name);

  function scoreCourse(course) {
    const club = normalise(course.club_name);
    const layout = normalise(course.course_name);

    const combined = normalise(
      `${course.club_name || ""} ${
        course.course_name || ""
      }`
    );

    let score = 0;

    // Exact matches are strongest.
    if (combined === queryName) score = 120;
    if (layout === queryName) {
      score = Math.max(score, 110);
    }
    if (club === queryName) {
      score = Math.max(score, 105);
    }

    // Then whole-name partial matches.
    if (
      queryName &&
      combined.includes(queryName)
    ) {
      score = Math.max(score, 85);
    }

    if (
      queryName &&
      club.includes(queryName)
    ) {
      score = Math.max(score, 80);
    }

    if (
      queryName &&
      layout.includes(queryName)
    ) {
      score = Math.max(score, 75);
    }

    // Weaker matches remain available.
    if (
      queryName &&
      queryName.includes(club) &&
      club.length >= 4
    ) {
      score = Math.max(score, 55);
    }

    // Prefer already loaded data only as a tie-breaker.
    if (course.course_data_loaded) {
      score += 2;
    }

    if (course.coordinates_loaded) {
      score += 1;
    }

    return score;
  }

  const ranked = result.rows
    .map((course) => ({
      course,
      score: scoreCourse(course),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        String(a.course.club_name || "")
          .localeCompare(
            String(b.course.club_name || "")
          ) ||
        String(a.course.course_name || "")
          .localeCompare(
            String(b.course.course_name || "")
          ) ||
        String(a.course.golfapi_course_id)
          .localeCompare(
            String(b.course.golfapi_course_id)
          )
    );

  console.log(
    `⛳ GolfAPI directory search: "${name}"`,
    {
      state: state || null,
      country,
      matches: ranked.length,
      bestMatch:
        ranked[0]?.course?.club_name || null,
      bestCourse:
        ranked[0]?.course?.course_name || null,
      bestScore: ranked[0]?.score ?? null,
    }
  );

  // Return original database rows.
  // gpsRoutes.js expects this existing structure.
  return ranked.map(({ course }) => course);
}


// =========================================================
// SAVE LIGHTWEIGHT SEARCH RESULT
// =========================================================

async function saveSearchResult(course) {
  const courseId =
    course?.courseID;

  if (!courseId) {
    return;
  }

  await db.query(
    `
    INSERT INTO golf_api_courses (
      golfapi_course_id,
      golfapi_club_id,

      club_name,
      course_name,

      city,
      state,
      country,
      address,

      num_holes,
      has_gps,

      source_updated_at,

      updated_at
    )

    VALUES (
      $1,$2,
      $3,$4,
      $5,$6,$7,$8,
      $9,$10,
      $11,
      NOW()
    )

    ON CONFLICT (
      golfapi_course_id
    )

    DO UPDATE SET
      golfapi_club_id =
        EXCLUDED.golfapi_club_id,

      club_name =
        EXCLUDED.club_name,

      course_name =
        EXCLUDED.course_name,

      city =
        EXCLUDED.city,

      state =
        EXCLUDED.state,

      country =
        EXCLUDED.country,

      address =
        EXCLUDED.address,

      num_holes =
        EXCLUDED.num_holes,

      has_gps =
        EXCLUDED.has_gps,

      source_updated_at =
        EXCLUDED.source_updated_at,

      updated_at =
        NOW()
    `,
    [
      String(courseId),

      course?.clubID
        ? String(course.clubID)
        : null,

      course?.clubName || null,
      course?.courseName || null,

      course?.city || null,
      course?.state || null,
      course?.country || null,
      course?.address || null,

      toNullableNumber(
        course?.numHoles
      ),

      toBooleanGps(
        course?.hasGPS
      ),

      toNullableNumber(
        course?.timestampUpdated
      ),
    ]
  );
}


// =========================================================
// SEARCH GOLFAPI.IO
// =========================================================

export async function searchGolfApiCourses({
  name,
  state,
  country = "Australia",
}) {
  await ensureGolfApiCacheSchema();

  const params =
    new URLSearchParams();

  if (name) {
    params.set(
      "name",
      name
    );
  }

  if (state) {
    params.set(
      "state",
      state
    );
  }

  if (country) {
    params.set(
      "country",
      country
    );
  }

  const json =
    await golfApiGet(
      `/courses?${params.toString()}`
    );

  const courses =
    Array.isArray(
      json?.courses
    )
      ? json.courses
      : [];

  for (const course of courses) {
    try {
      await saveSearchResult(
        course
      );
    } catch (err) {
      console.warn(
        "Could not cache GolfAPI search result:",
        course?.courseID,
        err?.message || err
      );
    }
  }

  return {
    apiRequestsLeft:
      json?.apiRequestsLeft ?? null,

    numCourses:
      Number(
        json?.numCourses
      ) || 0,

    numAllCourses:
      Number(
        json?.numAllCourses
      ) || 0,

    courses,
  };
}


// =========================================================
// SEARCH CACHE FIRST, API SECOND
// =========================================================

export async function findGolfApiCourses({
  name,
  state,
  country = "Australia",
}) {
  await ensureGolfApiCacheSchema();

  const cached = await searchCachedGolfApiCourses({
    name,
    state,
    country,
  });

  console.log(
    `⛳ TeeRadar directory search: "${name}"`,
    {
      state: state || null,
      country,
      matches: cached.length,
    }
  );

  return {
    source: "directory",
    courses: cached,
  };
}



// =========================================================
// SYNC GOLFAPI COURSE INTO TEERADAR SCORECARD COURSES
//
// Keeps TeeRadar's approved-course / analytics table in sync
// with the permanent GolfAPI cache.
//
// IMPORTANT:
// - pars + GPS are populated automatically
// - rating / slope / tee fill only blank TeeRadar values
// - manual distances are preserved
// - existing TeeRadar course names are reused where possible
// =========================================================

async function syncGolfApiToScorecardCourses({
  course,
  coordinates,
}) {
  try {
    const state =
      String(
        course?.state || ""
      )
        .trim()
        .toUpperCase();

    const holes =
      Number(
        course?.numHoles
      );

    if (
      !state ||
      ![9, 18].includes(holes)
    ) {
      console.log(
        "ℹ️ GolfAPI scorecard sync skipped:",
        {
          state,
          holes,

          course:
            course?.courseName ||
            course?.clubName ||
            null,
        }
      );

      return null;
    }


    // -----------------------------------------------------
    // PICK A USEFUL COURSE NAME
    // -----------------------------------------------------

    const rawCourseName =
      String(
        course?.courseName || ""
      ).trim();

    const rawClubName =
      String(
        course?.clubName || ""
      ).trim();

   /*
 * GolfAPI sometimes returns generic course names such as:
 *
 * "18-hole course"
 * "9-hole course"
 * "Public 18"
 * "Public 9"
 *
 * These are not useful TeeRadar display names.
 * In these cases use the club name instead.
 *
 * Genuine layout names such as:
 * "Island + Lake"
 * "Island + Pines"
 * "Araluen"
 * etc. are preserved.
 */
const genericCourseName =
  (
    /^(9|18)[ -]?hole course$/i.test(
      rawCourseName
    ) ||
    /^public[ -]?(9|18)$/i.test(
      rawCourseName
    )
  );

    const providerDisplayName =
      (
        genericCourseName
          ? rawClubName
          : (
              rawCourseName ||
              rawClubName
            )
      ).trim();

    const providerMatchName =
      normaliseGolfApiSearchName(
        providerDisplayName
      );

    if (!providerDisplayName) {
      console.log(
        "ℹ️ GolfAPI scorecard sync skipped: no usable name"
      );

      return null;
    }


    // -----------------------------------------------------
    // REUSE EXISTING TEERADAR COURSE NAME
    //
    // Example:
    //
    // GolfAPI:
    // "Gosnells"
    //
    // TeeRadar:
    // "Gosnells Golf Club"
    //
    // Those should update the same row.
    // -----------------------------------------------------

    let name =
      providerDisplayName;

    try {
      const existingResult =
        await db.query(
          `
          SELECT
            id,
            name

          FROM scorecard_courses

          WHERE
            UPPER(state) = $1
            AND holes = $2
          `,
          [
            state,
            holes,
          ]
        );

      const existingMatch =
        existingResult.rows.find(
          (row) =>
            normaliseGolfApiSearchName(
              row?.name
            ) ===
            providerMatchName
        );

      if (
        existingMatch?.name
      ) {
        name =
          String(
            existingMatch.name
          ).trim();
      }
    } catch (err) {
      console.warn(
        "⚠️ Could not check existing TeeRadar course name:",
        err?.message || err
      );
    }


    // -----------------------------------------------------
    // PARS
    // -----------------------------------------------------

    const pars =
      Array.isArray(
        course?.parsMen
      )
        ? course.parsMen
            .slice(
              0,
              holes
            )
            .map(
              (value) => {
                const n =
                  Number(
                    value
                  );

                return Number.isFinite(
                  n
                )
                  ? n
                  : null;
              }
            )
        : [];

    const validPars =
      pars.length ===
        holes &&
      pars.every(
        (value) =>
          Number.isFinite(
            Number(
              value
            )
          ) &&
          Number(value) >= 3 &&
          Number(value) <= 6
      );


    // -----------------------------------------------------
    // COURSE RATING + SLOPE + TEE
    //
    // GolfAPI stores:
    //
    // tee.courseRatingMen
    // tee.slopeMen
    //
    // Prefer:
    // White → Yellow → Blue → Black → Red
    //
    // Then first valid men's tee.
    // -----------------------------------------------------

    const tees =
      Array.isArray(
        course?.tees
      )
        ? course.tees
        : [];

    const validRatingTee =
      (tee) => {
        const rating =
          toNullableNumber(
            tee?.courseRatingMen
          );

        const slope =
          toNullableNumber(
            tee?.slopeMen
          );

        return (
          rating !== null &&
          rating > 20 &&
          slope !== null &&
          slope >= 55 &&
          slope <= 155
        );
      };

    const teePriority = [
      "white",
      "yellow",
      "blue",
      "black",
      "red",
    ];

    let selectedTee =
      null;

    for (
      const preferred
      of teePriority
    ) {
      selectedTee =
        tees.find(
          (tee) => {
            const teeName =
              String(
                tee?.teeName ||
                ""
              )
                .trim()
                .toLowerCase();

            return (
              validRatingTee(
                tee
              ) &&
              (
                teeName ===
                  preferred ||

                teeName.includes(
                  preferred
                )
              )
            );
          }
        ) || null;

      if (selectedTee) {
        break;
      }
    }

    /*
     * No standard colour-name match?
     * Use first valid men's tee.
     */
    if (!selectedTee) {
      selectedTee =
        tees.find(
          validRatingTee
        ) || null;
    }

    const golfApiCourseRating =
      selectedTee
        ? toNullableNumber(
            selectedTee
              .courseRatingMen
          )
        : null;

    const golfApiSlopeRating =
      selectedTee
        ? toNullableNumber(
            selectedTee
              .slopeMen
          )
        : null;

    /*
     * TeeRadar's tee_colour field currently holds the
     * display tee name such as White / Blue / Red.
     */
    const golfApiTeeColour =
      selectedTee
        ? (
            String(
              selectedTee
                .teeName ||
              ""
            ).trim() ||
            null
          )
        : null;


    // -----------------------------------------------------
    // GREEN GPS
    //
    // scorecard_courses.green_points_json:
    //
    // {
    //   hole: 1,
    //   front: "-32.123, 115.123",
    //   middle: "...",
    //   back: "..."
    // }
    // -----------------------------------------------------

    const greenMap =
      new Map();

    const rows =
      Array.isArray(
        coordinates
      )
        ? coordinates
        : [];

    for (
      const row of rows
    ) {
      /*
       * GolfAPI POI 1 = green.
       */
      if (
        Number(
          row?.poi
        ) !== 1
      ) {
        continue;
      }

      const hole =
        Number(
          row?.hole
        );

      const location =
        Number(
          row?.location
        );

      const latitude =
        Number(
          row?.latitude
        );

      const longitude =
        Number(
          row?.longitude
        );

      if (
        !Number.isInteger(
          hole
        ) ||
        hole < 1 ||
        hole > holes ||
        !Number.isFinite(
          latitude
        ) ||
        !Number.isFinite(
          longitude
        )
      ) {
        continue;
      }

      if (
        !greenMap.has(
          hole
        )
      ) {
        greenMap.set(
          hole,
          {
            hole,
            front:
              null,
            middle:
              null,
            back:
              null,
          }
        );
      }

      const point =
        `${latitude}, ${longitude}`;

      const green =
        greenMap.get(
          hole
        );

      /*
       * GolfAPI location:
       * 1 = front
       * 2 = middle
       * 3 = back
       */

      if (
        location === 1
      ) {
        green.front =
          point;
      }

      if (
        location === 2
      ) {
        green.middle =
          point;
      }

      if (
        location === 3
      ) {
        green.back =
          point;
      }
    }

    const greenPoints =
      Array.from(
        greenMap.values()
      )
        .sort(
          (a, b) =>
            a.hole -
            b.hole
        );


    // -----------------------------------------------------
    // UPSERT INTO TEERADAR APPROVED COURSES
    //
    // Manual values are preserved:
    //
    // dists_json:
    // never overwritten
    //
    // course_rating / slope / tee:
    // GolfAPI fills blanks only
    // -----------------------------------------------------

    const result =
      await db.query(
        `
        INSERT INTO scorecard_courses (
          name,
          state,
          holes,
          pars_json,
          dists_json,
          green_points_json,
          course_rating,
          slope_rating,
          tee_colour,
          updated_at
        )

        VALUES (
          $1,
          $2,
          $3,
          $4::jsonb,
          '[]'::jsonb,
          $5::jsonb,
          $6,
          $7,
          $8,
          NOW()
        )

        ON CONFLICT (
  lower(name),
  state,
  holes
)

        DO UPDATE SET

          pars_json =
  CASE
    WHEN
      COALESCE(
        jsonb_array_length(
          scorecard_courses.pars_json
        ),
        0
      ) = 0

      AND jsonb_array_length(
        EXCLUDED.pars_json
      ) = EXCLUDED.holes

    THEN
      EXCLUDED.pars_json

    ELSE
      scorecard_courses.pars_json
  END,

green_points_json =
  CASE
    WHEN
      COALESCE(
        jsonb_array_length(
          scorecard_courses.green_points_json
        ),
        0
      ) = 0

      AND jsonb_array_length(
        EXCLUDED.green_points_json
      ) > 0

    THEN
      EXCLUDED.green_points_json

    ELSE
      scorecard_courses.green_points_json
  END,

          course_rating =
            COALESCE(
              scorecard_courses
                .course_rating,

              EXCLUDED
                .course_rating
            ),

          slope_rating =
            COALESCE(
              scorecard_courses
                .slope_rating,

              EXCLUDED
                .slope_rating
            ),

          tee_colour =
            CASE
              WHEN
                NULLIF(
                  TRIM(
                    COALESCE(
                      scorecard_courses
                        .tee_colour,
                      ''
                    )
                  ),
                  ''
                )
                IS NULL

              THEN
                EXCLUDED
                  .tee_colour

              ELSE
                scorecard_courses
                  .tee_colour
            END,

          updated_at =
            NOW()

        RETURNING
          id,
          name,
          state,
          holes,
          pars_json,
          green_points_json,
          course_rating,
          slope_rating,
          tee_colour;
        `,
        [
          name,
          state,
          holes,

          JSON.stringify(
            validPars
              ? pars
              : []
          ),

          JSON.stringify(
            greenPoints
          ),

          golfApiCourseRating,

          golfApiSlopeRating,

          golfApiTeeColour,
        ]
      );

    const saved =
      result.rows[0] ||
      null;

    /*
 * -----------------------------------------------------
 * AUTO-CREATE FRONT 9 + BACK 9 TEMPLATES
 * -----------------------------------------------------
 *
 * For an 18-hole GolfAPI course, automatically create
 * TeeRadar's two 9-hole templates using the GolfAPI
 * pars + green GPS already downloaded/cached.
 *
 * No additional GolfAPI request is required.
 */
if (
  holes === 18 &&
  validPars &&
  greenPoints.length > 0
) {
  const nineHoleTemplates = [
    {
      name: `${name} - front 9`,
      pars: pars.slice(0, 9),
      greens: greenPoints
        .filter(
          (green) =>
            Number(green.hole) >= 1 &&
            Number(green.hole) <= 9
        )
        .map(
          (green) => ({
            ...green,
            hole: Number(green.hole),
          })
        ),
    },

    {
      name: `${name} - back 9`,
      pars: pars.slice(9, 18),
      greens: greenPoints
        .filter(
          (green) =>
            Number(green.hole) >= 10 &&
            Number(green.hole) <= 18
        )
        .map(
          (green) => ({
            ...green,

            // TeeRadar 9-hole templates use holes 1–9.
            hole:
              Number(green.hole) - 9,
          })
        ),
    },
  ];

  for (
    const template
    of nineHoleTemplates
  ) {
    await db.query(
      `
      INSERT INTO scorecard_courses (
        name,
        state,
        holes,
        pars_json,
        dists_json,
        green_points_json,
        tee_colour,
        updated_at
      )

      VALUES (
        $1,
        $2,
        9,
        $3::jsonb,
        '[]'::jsonb,
        $4::jsonb,
        $5,
        NOW()
      )

      ON CONFLICT (
  lower(name),
  state,
  holes
)

      DO UPDATE SET

                pars_json =
          CASE
            WHEN
              COALESCE(
                jsonb_array_length(
                  scorecard_courses.pars_json
                ),
                0
              ) = 0
              AND jsonb_array_length(
                EXCLUDED.pars_json
              ) = 9
            THEN
              EXCLUDED.pars_json
            ELSE
              scorecard_courses.pars_json
          END,

        green_points_json =
          CASE
            WHEN
              COALESCE(
                jsonb_array_length(
                  scorecard_courses.green_points_json
                ),
                0
              ) = 0
              AND jsonb_array_length(
                EXCLUDED.green_points_json
              ) > 0
            THEN
              EXCLUDED.green_points_json
            ELSE
              scorecard_courses.green_points_json
          END,

        tee_colour =
          CASE
            WHEN
              NULLIF(
                TRIM(
                  COALESCE(
                    scorecard_courses.tee_colour,
                    ''
                  )
                ),
                ''
              ) IS NULL
            THEN
              EXCLUDED.tee_colour
            ELSE
              scorecard_courses.tee_colour
          END,

        updated_at =
          NOW()
      `,
      [
        template.name,
        state,

        JSON.stringify(
          template.pars
        ),

        JSON.stringify(
          template.greens
        ),

        golfApiTeeColour,
      ]
    );

    console.log(
      "✅ GolfAPI created/updated 9-hole TeeRadar template:",
      {
        name:
          template.name,

        pars:
          template.pars.length,

        gpsHoles:
          template.greens.length,
      }
    );
  }
}

    console.log(
      "✅ GolfAPI synced to TeeRadar course analytics:",
      {
        id:
          saved?.id ||
          null,

        name:
          saved?.name ||
          name,

        state,

        holes,

        pars:
          validPars
            ? pars.length
            : 0,

        gpsHoles:
          greenPoints.length,

        courseRating:
          saved
            ?.course_rating ??
          golfApiCourseRating,

        slopeRating:
          saved
            ?.slope_rating ??
          golfApiSlopeRating,

        tee:
          saved
            ?.tee_colour ??
          golfApiTeeColour,

        teesFound:
          tees.length,
      }
    );

    return saved;

  } catch (err) {
    /*
     * Never let Analytics syncing break the golfer's
     * actual GPS/course request.
     */
    console.warn(
      "⚠️ GolfAPI → scorecard_courses sync failed:",
      err?.message || err
    );

    return null;
  }
}


// =========================================================
// SAVE FULL COURSE DATA
// =========================================================

async function saveFullCourse({
  course,
  coordinates,
  coordinatesLoaded = false,
}) {
  const courseId =
    course?.courseID;

  if (!courseId) {
    throw new Error(
      "GolfAPI.io course response has no courseID"
    );
  }

  const hasGps =
    toBooleanGps(
      course?.hasGPS
    );

  await db.query(
    `
    INSERT INTO golf_api_courses (
      golfapi_course_id,
      golfapi_club_id,

      club_name,
      course_name,

      city,
      state,
      country,
      address,

      num_holes,
      has_gps,

      latitude,
      longitude,

      measure,

      pars_men,
      indexes_men,

      pars_women,
      indexes_women,

      tees,

      coordinates,

      source_updated_at,

      course_data_loaded,
      coordinates_loaded,

      updated_at
    )

    VALUES (
      $1,$2,
      $3,$4,
      $5,$6,$7,$8,
      $9,$10,
      $11,$12,
      $13,
      $14,$15,
      $16,$17,
      $18,
      $19,
      $20,
      TRUE,$21,
      NOW()
    )

    ON CONFLICT (
      golfapi_course_id
    )

    DO UPDATE SET
      golfapi_club_id =
        EXCLUDED.golfapi_club_id,

      club_name =
        COALESCE(
          EXCLUDED.club_name,
          golf_api_courses
            .club_name
        ),

      course_name =
        COALESCE(
          EXCLUDED.course_name,
          golf_api_courses
            .course_name
        ),

      city =
        EXCLUDED.city,

      state =
        EXCLUDED.state,

      country =
        EXCLUDED.country,

      address =
        EXCLUDED.address,

      num_holes =
        EXCLUDED.num_holes,

      has_gps =
        EXCLUDED.has_gps,

      latitude =
        EXCLUDED.latitude,

      longitude =
        EXCLUDED.longitude,

      measure =
        EXCLUDED.measure,

      pars_men =
        EXCLUDED.pars_men,

      indexes_men =
        EXCLUDED.indexes_men,

      pars_women =
        EXCLUDED.pars_women,

      indexes_women =
        EXCLUDED.indexes_women,

      tees =
        EXCLUDED.tees,

      coordinates =
        EXCLUDED.coordinates,

      source_updated_at =
        EXCLUDED.source_updated_at,

      course_data_loaded =
        TRUE,

      coordinates_loaded =
        EXCLUDED.coordinates_loaded,

      updated_at =
        NOW()
    `,
    [
      String(
        courseId
      ),

      course?.clubID
        ? String(
            course.clubID
          )
        : null,

      course?.clubName ||
        null,

      course?.courseName ||
        null,

      course?.city ||
        null,

      course?.state ||
        null,

      course?.country ||
        null,

      course?.address ||
        null,

      toNullableNumber(
        course?.numHoles
      ),

      hasGps,

      toNullableNumber(
        course?.latitude
      ),

      toNullableNumber(
        course?.longitude
      ),

      course?.measure ||
        null,

      JSON.stringify(
        Array.isArray(
          course?.parsMen
        )
          ? course.parsMen
          : []
      ),

      JSON.stringify(
        Array.isArray(
          course?.indexesMen
        )
          ? course.indexesMen
          : []
      ),

      JSON.stringify(
        Array.isArray(
          course?.parsWomen
        )
          ? course.parsWomen
          : []
      ),

      JSON.stringify(
        Array.isArray(
          course?.indexesWomen
        )
          ? course.indexesWomen
          : []
      ),

      JSON.stringify(
        Array.isArray(
          course?.tees
        )
          ? course.tees
          : []
      ),

      JSON.stringify(
        Array.isArray(
          coordinates
        )
          ? coordinates
          : []
      ),

            toNullableNumber(
        course?.timestampUpdated
      ),

      hasGps && coordinatesLoaded,
    ]
  );
}


// =========================================================
// LOAD FULL COURSE + GPS
// =========================================================

// ============================================================
// SHARED COURSE IMPORT PROTECTION
// ============================================================

const golfApiLoadsInFlight = new Map();

function golfApiImportError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function golfApiDailyImportLimit() {

  const configured = String(
    process.env.GOLF_API_DAILY_IMPORT_LIMIT ?? ""
  ).trim();

  if (!configured) return 25;

  const limit = Number(configured);

  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error("Invalid GOLF_API_DAILY_IMPORT_LIMIT");
  }

  return limit;
}

function fullGolfApiCacheHit(course) {

  return Boolean(
    course?.course_data_loaded &&
    (
      !course.has_gps ||
      course.coordinates_loaded
    )
  );
}

async function withGolfApiImportLease(id, operation) {

  const token = randomUUID();

  const lease = await db.query(`
    INSERT INTO golf_api_import_leases (
      course_id,
      lease_token,
      expires_at
    )

    VALUES (
      $1,
      $2,
      NOW() + INTERVAL '5 minutes'
    )

    ON CONFLICT (course_id)
    DO UPDATE SET
      lease_token = EXCLUDED.lease_token,
      expires_at = EXCLUDED.expires_at

    WHERE golf_api_import_leases.expires_at <= NOW()

    RETURNING course_id
  `, [id, token]);

  if (!lease.rows.length) {

    const cached = await getCachedGolfApiCourse(id);

    if (fullGolfApiCacheHit(cached)) {
      return {
        source: "cache",
        course: cached
      };
    }

    throw golfApiImportError(
      "course_import_in_progress",
      "This course is already being downloaded. Please try again shortly."
    );
  }

  try {

    const cached = await getCachedGolfApiCourse(id);

    if (fullGolfApiCacheHit(cached)) {
      return {
        source: "cache",
        course: cached
      };
    }

    const limit = golfApiDailyImportLimit();

    if (limit === 0) {
      throw golfApiImportError(
        "course_import_limit",
        "New course downloads are temporarily unavailable."
      );
    }

    const budget = await db.query(`
      INSERT INTO golf_api_import_budget (
        import_day,
        attempts
      )

      VALUES (
        (NOW() AT TIME ZONE 'UTC')::date,
        1
      )

      ON CONFLICT (import_day)
      DO UPDATE SET
        attempts = golf_api_import_budget.attempts + 1

      WHERE golf_api_import_budget.attempts < $1

      RETURNING attempts
    `, [limit]);

    if (!budget.rows.length) {
      throw golfApiImportError(
        "course_import_limit",
        "The daily course download limit has been reached. Please try again tomorrow."
      );
    }

    return await operation();

  } finally {

    try {

      await db.query(`
        DELETE FROM golf_api_import_leases

        WHERE course_id = $1
          AND lease_token = $2
      `, [id, token]);

    } catch (err) {

      console.warn(
        "GolfAPI import lease release failed:",
        err.message
      );

    }

  }

}
// ============================================================
// CONVERT CACHED COURSE TO PROVIDER FORMAT
// ============================================================

function cachedCourseToProvider(course) {

  return {
    courseID: course.golfapi_course_id,
    clubID: course.golfapi_club_id,

    clubName: course.club_name,
    courseName: course.course_name,

    city: course.city,
    state: course.state,
    country: course.country,
    address: course.address,

    numHoles: course.num_holes,
    hasGPS: course.has_gps,

    latitude: course.latitude,
    longitude: course.longitude,

    measure: course.measure,

    parsMen: course.pars_men || [],
    indexesMen: course.indexes_men || [],

    parsWomen: course.pars_women || [],
    indexesWomen: course.indexes_women || [],

    tees: course.tees || []
  };

}

// ============================================================
// LOAD GOLFAPI COURSE
// ============================================================

export async function loadGolfApiCourse(
  courseId,
  {
    automatic = false,
    state = null
  } = {}
) {

  const id =
    String(courseId ?? "").trim();

  if (!id || id.length > 100) {
    throw new Error(
      "Invalid GolfAPI course ID"
    );
  }

  const options = {
    automatic,
    state: normaliseGolfApiState(state)
  };

  // ----------------------------------------------------------
  // AUTOMATIC IMPORT SAFETY CHECK
  // ----------------------------------------------------------

  if (
    automatic &&
    !golfApiMonthlyQuotaEnabled()
  ) {
    throw new Error(
      "Automatic GolfAPI downloads require monthly quota enforcement"
    );
  }

  if (
    automatic &&
    !["WA", "VIC", "NSW", "QLD"].includes(
      options.state
    )
  ) {
    throw golfApiImportError(
      "golf_api_invalid_state",
      "Invalid automatic import state"
    );
  }

  // ----------------------------------------------------------
  // PREVENT DUPLICATE SIMULTANEOUS DOWNLOADS
  // ----------------------------------------------------------

  const existing =
    golfApiLoadsInFlight.get(id);

  if (existing) {

    if (
      automatic ||
      !existing.automatic
    ) {
      return existing.promise;
    }

    // A golfer must not inherit an automatic-only
    // quota rejection.

    try {

      return await existing.promise;

    } catch (err) {

      const automaticQuotaErrors = [
        "golf_api_state_limit",
        "golf_api_automatic_limit",
        "golf_api_reserved_limit"
      ];

      if (
        !automaticQuotaErrors.includes(err.code)
      ) {
        throw err;
      }

      if (
        golfApiLoadsInFlight.get(id) === existing
      ) {
        golfApiLoadsInFlight.delete(id);
      }

      // Retry as a normal user-triggered download.

      return loadGolfApiCourse(id);

    }

  }

  const entry = {
    automatic,
    promise: loadGolfApiCourseOnce(
      id,
      options
    )
  };

  golfApiLoadsInFlight.set(
    id,
    entry
  );

  try {

    return await entry.promise;

  } finally {

    if (
      golfApiLoadsInFlight.get(id) === entry
    ) {
      golfApiLoadsInFlight.delete(id);
    }

  }

}

// ============================================================
// EXECUTE COURSE DOWNLOAD
// ============================================================

async function loadGolfApiCourseOnce(
  id,
  options
) {

  // ----------------------------------------------------------
  // CHECK EXISTING DATABASE CACHE
  // ----------------------------------------------------------

  const cached =
    await getCachedGolfApiCourse(id);

  // Confirm automatic imports match their allocated state.

  if (
    options.automatic &&
    (
      String(cached?.country || "")
        .trim()
        .toLowerCase() !== "australia"

      ||

      normaliseGolfApiState(
        cached?.state
      ) !== options.state
    )
  ) {

    throw golfApiImportError(
      "golf_api_invalid_state",
      "Course does not match automatic import state"
    );

  }

  // ----------------------------------------------------------
  // FULL CACHE HIT — ZERO API CALLS
  // ----------------------------------------------------------

  if (fullGolfApiCacheHit(cached)) {

    console.log(
      "GolfAPI full cache hit:",
      cached.club_name,
      cached.course_name
    );

    await syncGolfApiToScorecardCourses({
      course: cachedCourseToProvider(cached),
      coordinates: cached.coordinates || []
    });

    return {
      source: "cache",
      course: cached
    };

  }

  // ----------------------------------------------------------
  // ACQUIRE EXISTING DATABASE IMPORT LEASE
  // ----------------------------------------------------------

  return withGolfApiImportLease(
    id,
    async () => {

      let saved =
        await getCachedGolfApiCourse(id);

      // Another request may have completed the download.

      if (fullGolfApiCacheHit(saved)) {

        return {
          source: "cache",
          course: saved
        };

      }

      // ======================================================
      // STAGE 1 — DOWNLOAD COURSE DETAILS
      //
      // Costs one API call.
      // Skip if course details are already downloaded.
      // ======================================================

      if (!saved?.course_data_loaded) {

        console.log(
          "GolfAPI course download:",
          {
            id,
            automatic: options.automatic,
            state: options.state
          }
        );

        const course =
          await golfApiGet(
            `/courses/${encodeURIComponent(id)}?measureUnit=m`,
            options
          );

        if (
          String(course?.courseID ?? "")
            .trim() !== id
        ) {

          throw new Error(
            "GolfAPI returned a different course ID"
          );

        }

        // Save course information immediately.
        // GPS is downloaded separately.

        await saveFullCourse({
          course,
          coordinates: [],
          coordinatesLoaded: false
        });

        saved =
          await getCachedGolfApiCourse(id);

        await syncGolfApiToScorecardCourses({
          course,
          coordinates: []
        });

        console.log(
          "GolfAPI course details saved:",
          id
        );

      }

      // ======================================================
      // STAGE 2 — DOWNLOAD MISSING GPS COORDINATES
      //
      // Costs one API call.
      // Existing course details are retained if this fails.
      // ======================================================

      if (
        saved.has_gps &&
        !saved.coordinates_loaded
      ) {

        console.log(
          "GolfAPI GPS download:",
          {
            id,
            automatic: options.automatic,
            state: options.state
          }
        );

        const json =
          await golfApiGet(
            `/coordinates/${encodeURIComponent(id)}`,
            options
          );

        if (
          !Array.isArray(json?.coordinates) ||
          !json.coordinates.length
        ) {

          throw new Error(
            "GolfAPI returned no GPS coordinates; course details retained"
          );

        }

        if (
          json.courseID != null &&
          String(json.courseID).trim() !== id
        ) {

          throw new Error(
            "GolfAPI returned coordinates for a different course ID"
          );

        }

        // Only update the provider GPS cache.
        // Do not overwrite existing course details.

        await db.query(`
          UPDATE golf_api_courses

          SET
            coordinates = $2::jsonb,

            coordinates_loaded = TRUE,

            updated_at = NOW()

          WHERE golfapi_course_id = $1

        `, [
          id,
          JSON.stringify(json.coordinates)
        ]);

        saved =
          await getCachedGolfApiCourse(id);

        await syncGolfApiToScorecardCourses({
          course: cachedCourseToProvider(saved),
          coordinates: saved.coordinates
        });

        console.log(
          "GolfAPI GPS coordinates saved:",
          {
            id,
            coordinates: json.coordinates.length
          }
        );

      }

      // ======================================================
      // RETURN PERMANENTLY SAVED COURSE
      // ======================================================

      return {
        source: "api",

        coordinatesLoaded:
          Boolean(saved.coordinates_loaded),

        course: saved
      };

    }
  );

}


// =========================================================
// GET GREEN COORDINATES FOR A COURSE
// =========================================================

export async function getGolfApiGreenCoordinates(
  courseId
) {
  const loaded =
    await loadGolfApiCourse(
      courseId
    );

  const course =
    loaded?.course;

  if (!course) {
    return [];
  }

  const coordinates =
    Array.isArray(
      course.coordinates
    )
      ? course.coordinates
      : [];

  /*
   * GolfAPI.io:
   *
   * poi = 1 -> green
   *
   * location:
   * 1 -> front
   * 2 -> middle
   * 3 -> back
   */

  return coordinates
    .filter(
      (row) =>
        Number(
          row?.poi
        ) === 1
    )
    .map(
      (row) => ({
        hole:
          toNullableNumber(
            row?.hole
          ),

        location:
          toNullableNumber(
            row?.location
          ),

        latitude:
          toNullableNumber(
            row?.latitude
          ),

        longitude:
          toNullableNumber(
            row?.longitude
          ),
      })
    )
    .filter(
      (row) =>
        row.hole !==
          null &&
        row.latitude !==
          null &&
        row.longitude !==
          null
    );
}


// =========================================================
// GET GREENS AND TEES GROUPED BY HOLE
// GolfAPI.io POI references:
// 1  = Green
// 11 = Front tee
// 12 = Back tee
//
// Green location:
// 1 = Front, 2 = Middle, 3 = Back
// =========================================================


// =========================================================
// GET ALL GOLFAPI POIs GROUPED BY HOLE
//
// 1  = Green
// 2  = Green bunker
// 3  = Fairway bunker
// 4  = Water
// 5  = Trees
// 6  = 100 m marker
// 7  = 150 m marker
// 8  = 200 m marker
// 9  = Dogleg
// 10 = Road
// 11 = Front tee
// 12 = Back tee
//
// Preserve existing frontend fields for compatibility.
// Preserve all individual POIs for future map features.
// =========================================================

export async function getGolfApiGreensByHole(courseId) {
  const loaded = await loadGolfApiCourse(courseId);
  const course = loaded?.course;

  if (!course) {
    return [];
  }

  const coordinates = Array.isArray(course.coordinates)
    ? course.coordinates
    : [];

  const POI_NAMES = {
    1: "green",
    2: "greenBunker",
    3: "fairwayBunker",
    4: "water",
    5: "trees",
    6: "marker100",
    7: "marker150",
    8: "marker200",
    9: "dogleg",
    10: "road",
    11: "frontTee",
    12: "backTee"
  };

  const holes = new Map();

  function validPoint(row) {
    const lat = Number(row?.latitude);
    const lng = Number(row?.longitude);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      return null;
    }

    return {
      latitude: lat,
      longitude: lng
    };
  }

  function createHole(hole) {
    return {
      hole,

      // Existing fields — do not remove.
      front: null,
      middle: null,
      back: null,
      teeFront: null,
      teeBack: null,
      marker100: null,

      // Additional convenient reference points.
      marker150: null,
      marker200: null,
      dogleg: null,

      // Complete POI collection.
      pois: [],

      // Categorised POI collections.
      greenBunkers: [],
      fairwayBunkers: [],
      waterHazards: [],
      trees: [],
      roads: [],
      doglegs: [],
      markers100: [],
      markers150: [],
      markers200: [],
      frontTees: [],
      backTees: []
    };
  }

  function preferPoint(existing, candidate, sideFW) {
    // Retain the existing point unless a preferred
    // centre-of-fairway coordinate is supplied.
    if (!existing || sideFW === 2) {
      return candidate;
    }

    return existing;
  }

  for (const row of coordinates) {
    const hole = Number(row?.hole);
    const poi = Number(row?.poi);
    const location = Number(row?.location);
    const sideFW = Number(row?.sideFW);

    if (
      !Number.isInteger(hole) ||
      hole < 1 ||
      hole > 36 ||
      !Object.prototype.hasOwnProperty.call(
        POI_NAMES,
        poi
      )
    ) {
      continue;
    }

    const point = validPoint(row);

    if (!point) {
      continue;
    }

    if (!holes.has(hole)) {
      holes.set(hole, createHole(hole));
    }

    const item = holes.get(hole);

    // Save every valid provider POI.
    // Keep its original code, location and sideFW.
    item.pois.push({
      poi,
      type: POI_NAMES[poi],
      location: Number.isFinite(location)
        ? location
        : null,
      sideFW: Number.isFinite(sideFW)
        ? sideFW
        : null,
      latitude: point.latitude,
      longitude: point.longitude
    });

    switch (poi) {
      case 1:
        // Green front / middle / back.
        if (location === 1) {
          item.front = point;
        } else if (location === 2) {
          item.middle = point;
        } else if (location === 3) {
          item.back = point;
        }
        break;

      case 2:
        item.greenBunkers.push(point);
        break;

      case 3:
        item.fairwayBunkers.push(point);
        break;

      case 4:
        item.waterHazards.push(point);
        break;

      case 5:
        item.trees.push(point);
        break;

      case 6:
        item.markers100.push(point);
        item.marker100 = preferPoint(
          item.marker100,
          point,
          sideFW
        );
        break;

      case 7:
        item.markers150.push(point);
        item.marker150 = preferPoint(
          item.marker150,
          point,
          sideFW
        );
        break;

      case 8:
        item.markers200.push(point);
        item.marker200 = preferPoint(
          item.marker200,
          point,
          sideFW
        );
        break;

      case 9:
        item.doglegs.push(point);
        item.dogleg = preferPoint(
          item.dogleg,
          point,
          sideFW
        );
        break;

      case 10:
        item.roads.push(point);
        break;

      case 11:
        item.frontTees.push(point);
        item.teeFront = point;
        break;

      case 12:
        item.backTees.push(point);
        item.teeBack = point;
        break;
    }
  }

  return Array.from(holes.values())
    .filter((item) => {
      // Maintain existing behaviour: return holes
      // with at least one usable green coordinate.
      return item.front || item.middle || item.back;
    })
    .map((item) => {
      // Retain the existing middle-green fallback.
      if (!item.middle) {
        if (item.front && item.back) {
          item.middle = {
            latitude:
              (item.front.latitude +
                item.back.latitude) / 2,
            longitude:
              (item.front.longitude +
                item.back.longitude) / 2
          };
        } else {
          item.middle = item.front || item.back;
        }
      }

      return item;
    })
    .sort((a, b) => a.hole - b.hole);
}

