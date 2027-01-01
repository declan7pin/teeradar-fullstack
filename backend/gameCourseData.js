import {
  getCachedGolfApiCourse,
  loadGolfApiCourse
} from "./golfApiIo.js";

import {
  validateStrokeIndexes,
  calculatePlayingHandicap
} from "./gameScoring.js";

// ============================================================
// NUMBER VALIDATION
// ============================================================

function validNumber(value) {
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

function numberArray(value) {
  return Array.isArray(value)
    ? value.map(validNumber)
    : [];
}

// ============================================================
// NINE-HOLE STROKE INDEX NORMALISATION
// Casual TeeRadar scoring rule.
// ============================================================

export function normaliseNineHoleIndexes(indexes) {
  const values = numberArray(indexes);

  if (
    values.length !== 9 ||
    values.some(
      value =>
        !Number.isInteger(value) ||
        value < 1 ||
        value > 18
    ) ||
    new Set(values).size !== 9
  ) {
    throw new Error("Invalid nine-hole stroke indexes");
  }

  const sorted = [...values].sort((a, b) => a - b);

  return values.map(
    value => sorted.indexOf(value) + 1
  );
}

// ============================================================
// COURSE RETRIEVAL
// ============================================================

export async function getGameCourse(
  courseId,
  { allowApiLoad = false } = {}
) {
  if (
    typeof courseId !== "string" ||
    !courseId.trim()
  ) {
    throw new Error("GolfAPI course ID is required");
  }

  const id = courseId.trim();

  const cached = await getCachedGolfApiCourse(id);

  if (cached?.course_data_loaded) {
    return {
      source: "cache",
      course: cached
    };
  }

  if (!allowApiLoad) {
    throw new Error("Course data has not been loaded");
  }

  const loaded = await loadGolfApiCourse(id);

  if (!loaded?.course?.course_data_loaded) {
    throw new Error("Unable to load course data");
  }

  return {
    source: loaded.source || "api",
    course: loaded.course
  };
}

// ============================================================
// AVAILABLE TEES
// ============================================================

export function getGameCourseTees(course) {
  const tees = Array.isArray(course?.tees)
    ? course.tees
    : [];

  return tees
    .filter(tee => tee?.teeID != null)
    .map(tee => ({
      tee_id: String(tee.teeID),
      tee_name: String(tee.teeName || "Unknown"),
      tee_colour: tee.teeColor || null,

      slope_men: validNumber(tee.slopeMen),
      slope_women: validNumber(tee.slopeWomen),

      course_rating_men:
        validNumber(tee.courseRatingMen),

      course_rating_women:
        validNumber(tee.courseRatingWomen),

      slope_men_front9:
        validNumber(tee.slopeMenFront9),

      slope_men_back9:
        validNumber(tee.slopeMenBack9),

      slope_women_front9:
        validNumber(tee.slopeWomenFront9),

      slope_women_back9:
        validNumber(tee.slopeWomenBack9),

      course_rating_men_front9:
        validNumber(tee.courseRatingMenFront9),

      course_rating_men_back9:
        validNumber(tee.courseRatingMenBack9),

      course_rating_women_front9:
        validNumber(tee.courseRatingWomenFront9),

      course_rating_women_back9:
        validNumber(tee.courseRatingWomenBack9)
    }));
}

// ============================================================
// BUILD COURSE SNAPSHOT
// ============================================================

export function buildGameCourseSnapshot({
  course,
  teeId,
  holes = 18,
  nineLoop = "front",
  ratingCategory = "men"
}) {
  if (!course) {
    throw new Error("Course data is required");
  }

  if (![9, 18].includes(holes)) {
    throw new Error("Only 9 or 18 holes are supported");
  }

  if (!["men", "women"].includes(ratingCategory)) {
    throw new Error("Invalid rating category");
  }

  if (!["front", "back"].includes(nineLoop)) {
  throw new Error("Invalid playing order");
}

const namedNines = String(course.course_name || "")
  .split("+")
  .map(name => name.trim())
  .filter(Boolean);

if (
  holes === 18 &&
  nineLoop === "back" &&
  namedNines.length === 2
) {
  throw new Error(
    "Select the exact named course combination."
  );
}

  const courseHoles = Number(course.num_holes);

  if (![9, 18].includes(courseHoles)) {
    throw new Error("Unsupported course layout");
  }

  if (holes > courseHoles) {
    throw new Error("Course does not contain enough holes");
  }

  if (
    courseHoles === 9 &&
    nineLoop === "back"
  ) {
    throw new Error("Back nine is not available");
  }

  const tees = Array.isArray(course.tees)
    ? course.tees
    : [];

  const tee = tees.find(
    item =>
      item?.teeID != null &&
      String(item.teeID) === String(teeId)
  );

  if (!tee) {
    throw new Error("Selected tee was not found");
  }

  const women = ratingCategory === "women";

  const warnings = [];

  // ----------------------------------------------------------
  // PARS
  // ----------------------------------------------------------

  let pars = numberArray(
    women
      ? course.pars_women
      : course.pars_men
  );

  // Some dedicated nine-hole courses supply
  // two identical loops of nine holes.

  if (
    courseHoles === 9 &&
    pars.length === 18 &&
    pars.slice(0, 9).every(
      (par, index) => par === pars[index + 9]
    )
  ) {
    pars = pars.slice(0, 9);
  }

  if (
    pars.length !== courseHoles ||
    pars.some(
      par =>
        !Number.isInteger(par) ||
        par < 3 ||
        par > 6
    )
  ) {
    throw new Error("Course pars are missing or invalid");
  }

  // ----------------------------------------------------------
  // STROKE INDEXES
  // ----------------------------------------------------------

  const teeIndexes = numberArray(
    women
      ? tee.indexesWomen
      : tee.indexes
  );

  const courseIndexes = numberArray(
    women
      ? course.indexes_women
      : course.indexes_men
  );

  // Dedicated nine-hole courses may supply
  // stroke indexes for two loops of the course.

  function prepareIndexes(values) {
    if (
      courseHoles === 9 &&
      values.length === 18 &&
      validateStrokeIndexes(values, 18)
    ) {
      return values.slice(0, 9);
    }

    return values;
  }

  function validCourseIndexes(values) {
    if (courseHoles === 9) {
      try {
        normaliseNineHoleIndexes(values);
        return true;
      } catch {
        return false;
      }
    }

    return validateStrokeIndexes(
      values,
      courseHoles
    );
  }

  const preparedTeeIndexes =
    prepareIndexes(teeIndexes);

  const preparedCourseIndexes =
    prepareIndexes(courseIndexes);

  let indexes;
  let indexSource;

  // Prioritise valid tee-specific indexes.
  // Fall back to the appropriate course indexes.

  if (validCourseIndexes(preparedTeeIndexes)) {
    indexes = preparedTeeIndexes;
    indexSource = "tee";

  } else if (
    validCourseIndexes(preparedCourseIndexes)
  ) {
    indexes = preparedCourseIndexes;
    indexSource = "course";

    if (teeIndexes.length > 0) {
      warnings.push(
        "Invalid tee indexes; using course indexes"
      );
    }

  } else {
    throw new Error(
      "Valid stroke indexes are not available"
    );
  }

  // ----------------------------------------------------------
  // SELECT HOLES
  // ----------------------------------------------------------

  const start =
    holes === 9 &&
    courseHoles === 18 &&
    nineLoop === "back"
      ? 9
      : 0;

  const selectedHoleNumbers =
  holes === 18 && nineLoop === "back"
    ? Array.from(
        { length: 18 },
        (_, i) => ((i + 9) % 18) + 1
      )
    : Array.from(
        { length: holes },
        (_, i) => start + i + 1
      );

const selectedPars = selectedHoleNumbers.map(
  hole => pars[hole - 1]
);

const originalIndexes = selectedHoleNumbers.map(
  hole => indexes[hole - 1]
);

  const selectedIndexes =
    holes === 9
      ? normaliseNineHoleIndexes(originalIndexes)
      : originalIndexes;

  const coursePar = selectedPars.reduce(
    (total, par) => total + par,
    0
  );

  // ----------------------------------------------------------
  // SLOPE AND COURSE RATING
  // ----------------------------------------------------------

  const category = women ? "Women" : "Men";

  let suffix = "";

  if (holes === 9 && courseHoles === 18) {
    suffix =
      nineLoop === "back"
        ? "Back9"
        : "Front9";
  }

  let slopeRating = validNumber(
    tee[`slope${category}${suffix}`]
  );

  const providerCourseRating = validNumber(
    tee[`courseRating${category}${suffix}`]
  );

  // Observed GolfAPI nine-hole ratings appear
  // to use an 18-hole-equivalent basis.
  //
  // Convert these to nine-hole ratings for
  // TeeRadar's casual-game handicap calculation.

  let courseRating = providerCourseRating;

  if (
    holes === 9 &&
    courseRating !== null &&
    courseRating >= 55
  ) {
    courseRating = courseRating / 2;
  }

  if (
    slopeRating === null ||
    slopeRating < 55 ||
    slopeRating > 155 ||
    courseRating === null ||
    courseRating <= 0
  ) {
    slopeRating = null;
    courseRating = null;

    warnings.push(
      "Course rating or slope unavailable. " +
      "Using unadjusted TeeRadar handicap basis."
    );
  }

  // ----------------------------------------------------------
  // RETURN SNAPSHOT
  // ----------------------------------------------------------

  return {
    provider: "golfapi",

    provider_course_id:
      String(course.golfapi_course_id),

    club_name: course.club_name || null,
    course_name: course.course_name || null,

    tee_id: String(tee.teeID),
    tee_name: tee.teeName || null,
    tee_colour: tee.teeColor || null,

    rating_category: ratingCategory,

    holes,

    nine_loop:
      holes === 9 ? nineLoop : null,
    playing_order:
  holes === 18
    ? nineLoop === "back"
      ? "back_then_front"
      : "front_then_back"
    : null,

    course_par: coursePar,

    slope_rating: slopeRating,
    course_rating: courseRating,

    provider_course_rating: providerCourseRating,

    course_rating_conversion:
      providerCourseRating !== null &&
      courseRating !== null &&
      providerCourseRating !== courseRating
        ? "18_to_9"
        : "none",

    rating_available:
      slopeRating !== null &&
      courseRating !== null,

    index_source: indexSource,

    index_method:
      holes === 9 &&
      (
        courseHoles === 18 ||
        originalIndexes.some(
          (value, index) =>
            value !== selectedIndexes[index]
        )
      )
        ? "relative_rank_9"
        : "provider",

    pars: selectedPars,

    stroke_indexes: selectedIndexes,

    original_stroke_indexes: originalIndexes,

    hole_data: selectedPars.map((par, index) => {

  const physicalHole = selectedHoleNumbers[index];
      // Verified repeat-nine courses.
// Keep scorecard holes and physical greens separate.

const repeatsPhysicalNine =
  String(course.golfapi_course_id) ===
  "0121436053336411959";

const gpsGreenHole =
  repeatsPhysicalNine &&
  physicalHole >= 10 &&
  physicalHole <= 18
    ? physicalHole - 9
    : physicalHole;

  const distance = validNumber(
    tee[`length${physicalHole}`]
  );

  return {
    hole_number: index + 1,
    course_hole_number: physicalHole,
    gps_green_hole_number: gpsGreenHole,
    par,
    stroke_index: selectedIndexes[index],
    original_stroke_index: originalIndexes[index],

    distance_m:
      distance !== null && distance > 0
        ? distance
        : null
  };

}),

    warnings,

    captured_at: new Date().toISOString()
  };
}

// ============================================================
// CALCULATE COURSE-ADJUSTED PLAYING HANDICAP
// ============================================================

export function calculateGameCourseHandicap({
  handicap,
  snapshot,
  allowance = 1
}) {
  if (!snapshot) {
    throw new Error("Course snapshot is required");
  }

  return calculatePlayingHandicap({
    handicap,
    holes: snapshot.holes,
    slopeRating: snapshot.slope_rating,
    courseRating: snapshot.course_rating,
    coursePar: snapshot.course_par,
    allowance
  });
}

// ============================================================
// LOAD AND PREPARE COURSE
// ============================================================

export async function prepareGameCourse({
  courseId,
  teeId,
  holes = 18,
  nineLoop = "front",
  ratingCategory = "men",
  allowApiLoad = false
}) {
  const loaded = await getGameCourse(
    courseId,
    { allowApiLoad }
  );

  return {
    source: loaded.source,

    snapshot: buildGameCourseSnapshot({
      course: loaded.course,
      teeId,
      holes,
      nineLoop,
      ratingCategory
    })
  };
}
// ============================================================
// VALIDATED ROUND LAYOUTS AND TEES
// ============================================================
export function getEligibleRoundLayouts(
  course,
  {
    includeStrokeOnly = false,
    includeReverseOrder = false
  } = {}
) {

  if (!course?.course_data_loaded) {
    return [];
  }

  const courseHoles = Number(course.num_holes);

  if (![9, 18].includes(courseHoles)) {
    return [];
  }

  const tees = getGameCourseTees(course);

  const namedNines = String(course.course_name || "")
  .split("+")
  .map(name => name.trim())
  .filter(Boolean);

const layouts = courseHoles === 18
  ? [
      { holes: 18, nineLoop: "front" },

      ...(
        includeReverseOrder &&
        namedNines.length !== 2
          ? [{ holes: 18, nineLoop: "back" }]
          : []
      ),

      { holes: 9, nineLoop: "front" },
      { holes: 9, nineLoop: "back" }
    ]
  : [
      { holes: 9, nineLoop: "front" }
    ];

  const eligible = [];

  for (const layout of layouts) {

    const validTees = [];

    for (const tee of tees) {

      const ratingCategories = [];
      const strokeOnlyCategories = [];

      for (const category of ["men", "women"]) {

        try {

          const snapshot = buildGameCourseSnapshot({
            course,
            teeId: tee.tee_id,
            holes: layout.holes,
            nineLoop: layout.nineLoop,
            ratingCategory: category
          });

          if (snapshot.rating_available) {

            ratingCategories.push(category);

          } else if (includeStrokeOnly) {

            strokeOnlyCategories.push(category);

          }

        } catch {
          // Exclude invalid course configurations.
        }
      }

      if (
        ratingCategories.length > 0 ||
        strokeOnlyCategories.length > 0
      ) {

        validTees.push({
          ...tee,

          rating_categories: ratingCategories,

          ...(includeStrokeOnly
            ? {
                stroke_only_categories:
                  strokeOnlyCategories
              }
            : {})
        });

      }
    }

    if (validTees.length > 0) {

      const hasRatedTee = validTees.some(
        tee => tee.rating_categories.length > 0
      );

      eligible.push({
        holes: layout.holes,
        nine_loop: layout.nineLoop,
        tees: validTees,

        ...(includeStrokeOnly
          ? {
              status: hasRatedTee
                ? "ready"
                : "stroke_play_only"
            }
          : {})
      });

    }
  }

  return eligible;
}
