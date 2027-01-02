import db from "./db.js";
import {
  getGolfApiMonthlyBudget,
  ensureGolfApiBillingPeriod
} from "./golfApiQuota.js";

import {
  loadGolfApiCourse,
  getCachedGolfApiCourse
} from "./golfApiIo.js";

import {
  AUTOMATIC_STATES,
  STATE_MONTHLY_CALL_LIMIT,
  getAutomaticImportCandidates,
  previewAutomaticImports
} from "./golfApiAutoImport.js";

// ============================================================
// CONFIGURATION
// ============================================================

const MAX_ATTEMPTS = 2;
const CANDIDATE_LIMIT = 100;

// PostgreSQL advisory lock identifiers.
const WORKER_LOCK_NAMESPACE = 71245;
const WORKER_LOCK_ID = 1;

// ============================================================
// FEATURE SWITCHES
// ============================================================

function isEnabled(name) {
  return String(process.env[name] || "")
    .trim()
    .toLowerCase() === "true";
}

export function golfApiAutoImportEnabled() {
  return (
    isEnabled("GOLF_API_AUTO_IMPORT_ENABLED") &&
    isEnabled("GOLF_API_MONTHLY_QUOTA_ENABLED")
  );
}

// ============================================================
// CHECK WHETHER COURSE IS COMPLETE
// ============================================================

function isComplete(course) {
  return Boolean(
    course?.course_data_loaded &&
    (
      !course.has_gps ||
      course.coordinates_loaded
    )
  );
}

// ============================================================
// SELECT NEXT AUTOMATIC IMPORT
// ============================================================

async function selectNextImport(budget) {

  const period = budget.billing_period_key;

  const remaining = Math.min(
    Number(budget.calls_remaining),
    Number(budget.monthly_limit) -
      Number(budget.reserved_calls) -
      Number(budget.automatic_calls)
  );

  if (budget.renewal_pending) {

  if (!budget.renewal_probe_ready) {
    return null;
  }

} else if (
  budget.provider_remaining === null ||
  Number(budget.calls_remaining) <=
    Number(budget.reserved_calls) ||
  remaining <= 0
) {
  return null;
}

  // ----------------------------------------------------------
  // GET STATE ALLOWANCES
  // ----------------------------------------------------------

  const stateResult = await db.query(`
    SELECT state, calls_used
    FROM golf_api_monthly_state_budget
    WHERE billing_period_start = $1
  `, [period]);

  const states = AUTOMATIC_STATES
    .map(state => ({
      state,

      calls_used: Number(
        stateResult.rows.find(
          row => row.state === state
        )?.calls_used || 0
      )
    }))
    .filter(
      state =>
        state.calls_used < STATE_MONTHLY_CALL_LIMIT
    )
    .sort(
      (a, b) => a.calls_used - b.calls_used
    );

  // ----------------------------------------------------------
  // LOAD IMPORT HISTORY
  // ----------------------------------------------------------

  const historyResult = await db.query(`
    SELECT *,

      CASE

        WHEN status IN (
          'pending',
          'failed',
          'partial'
        )
        THEN (
          next_retry_at IS NULL
          OR next_retry_at <= NOW()
        )

        WHEN status = 'running'
        THEN (
          started_at <= NOW() - INTERVAL '48 hours'
        )

        ELSE FALSE

      END AS retry_ready

    FROM golf_api_auto_import_history

    WHERE billing_period_start = $1
  `, [period]);

  const history = new Map(
    historyResult.rows.map(row => [
      row.golfapi_course_id,
      row
    ])
  );

  const clubAttempts = new Map();

  for (const row of historyResult.rows) {

    const key = `${row.state}:${row.club_key}`;

    clubAttempts.set(
      key,
      (clubAttempts.get(key) || 0) +
        Number(row.attempts || 0)
    );

  }

  // ----------------------------------------------------------
  // ROTATE BETWEEN STATES AND CLUBS
  // ----------------------------------------------------------

  for (const stateBudget of states) {

    const state = stateBudget.state;

    const candidates =
      await getAutomaticImportCandidates(
        state,
        CANDIDATE_LIMIT
      );

    const eligible = candidates
      .filter(course => {

        const previous = history.get(
          course.golfapi_course_id
        );

        if (!previous) return true;

        if (
          previous.status === "completed" ||
          previous.status === "skipped"
        ) {
          return false;
        }

        return (
          Number(previous.attempts) < MAX_ATTEMPTS &&
          previous.retry_ready === true
        );

      })
      .sort((a, b) => {

        // Complete partially downloaded courses first.
        const partialA = a.course_data_loaded ? 0 : 1;
        const partialB = b.course_data_loaded ? 0 : 1;

        if (partialA !== partialB) {
          return partialA - partialB;
        }

        // Prefer clubs not yet attempted this month.
        const clubA = clubAttempts.get(
          `${state}:${a.club_key}`
        ) || 0;

        const clubB = clubAttempts.get(
          `${state}:${b.club_key}`
        ) || 0;

        if (clubA !== clubB) {
          return clubA - clubB;
        }

        // Then use TeeRadar demand.
        return (
          Number(b.priority_score || 0) -
          Number(a.priority_score || 0)
        );

      });

    if (eligible.length) {

      return {
        state,
        course: eligible[0],
        period
      };

    }

  }

  return null;
}

// ============================================================
// CLAIM AUTOMATIC IMPORT ATTEMPT
// ============================================================

async function claimImport(candidate) {

  const { state, course, period } = candidate;

  const { rows } = await db.query(`
    INSERT INTO golf_api_auto_import_history (
      billing_period_start,
      golfapi_course_id,
      club_key,
      state,
      status,
      attempts,
      started_at,
      updated_at
    )

    VALUES (
      $1, $2, $3, $4,
      'running',
      1,
      NOW(),
      NOW()
    )

    ON CONFLICT (
      billing_period_start,
      golfapi_course_id
    )

    DO UPDATE SET

      status = 'running',

      attempts =
        golf_api_auto_import_history.attempts + 1,

      started_at = NOW(),

      completed_at = NULL,

      last_error = NULL,

      next_retry_at = NULL,

      updated_at = NOW()

    WHERE
      golf_api_auto_import_history.attempts < $5

      AND (

        (
          golf_api_auto_import_history.status IN (
            'pending',
            'failed',
            'partial'
          )

          AND (
            golf_api_auto_import_history.next_retry_at IS NULL
            OR
            golf_api_auto_import_history.next_retry_at <= NOW()
          )
        )

        OR

        (
          golf_api_auto_import_history.status = 'running'

          AND golf_api_auto_import_history.started_at
            <= NOW() - INTERVAL '48 hours'
        )

      )

    RETURNING id, attempts

  `, [
    period,
    course.golfapi_course_id,
    course.club_key,
    state,
    MAX_ATTEMPTS
  ]);

  return rows[0] || null;
}

// ============================================================
// RECORD IMPORT OUTCOME
// ============================================================

async function finishImport(
  historyId,
  status,
  error = null
) {

  await db.query(`
    WITH finished AS (

      UPDATE golf_api_auto_import_history

      SET

        status = $2,

        last_error = $3,

        completed_at =
          CASE
            WHEN $2 IN ('completed', 'skipped')
            THEN NOW()
            ELSE NULL
          END,

        next_retry_at =
          CASE
            WHEN $2 IN ('failed', 'partial')
              AND attempts < $4
            THEN NOW() + INTERVAL '48 hours'
            ELSE NULL
          END,

        updated_at = NOW()

      WHERE id = $1
        AND status = 'running'

      RETURNING billing_period_start, state

    )

    UPDATE golf_api_monthly_state_budget AS b

    SET

      courses_imported = b.courses_imported + 1,

      updated_at = NOW()

    FROM finished AS f

    WHERE $2 = 'completed'

      AND b.billing_period_start =
        f.billing_period_start

      AND b.state = f.state

  `, [
    historyId,
    status,
    error,
    MAX_ATTEMPTS
  ]);

}

// ============================================================
// RUN AUTOMATIC IMPORT WORKER
//
// Default behaviour is DRY RUN.
// ============================================================

export async function runGolfApiAutoImport({
  dryRun = true
} = {}) {

  // ----------------------------------------------------------
  // SAFE READ-ONLY PREVIEW
  // ----------------------------------------------------------

  if (dryRun) {

    const budget =
      await getGolfApiMonthlyBudget();

    if (!budget) {

      return {
        status: "dry_run",
        reason: "No active billing period",
        preview: await previewAutomaticImports(5)
      };

    }

    return {
      status: "dry_run",
      budget,
      next: await selectNextImport(budget)
    };

  }

  // ----------------------------------------------------------
  // REQUIRE BOTH SAFETY SWITCHES
  // ----------------------------------------------------------

  if (!golfApiAutoImportEnabled()) {

    return {
      status: "disabled"
    };

  }

  // ----------------------------------------------------------
  // PREVENT MULTIPLE AUTOMATIC WORKERS
  // ----------------------------------------------------------

  const client = await db.connect();

  let locked = false;
  let destroyConnection = false;

  try {

    const lockResult = await client.query(`
      SELECT pg_try_advisory_lock(
        $1::integer,
        $2::integer
      ) AS locked
    `, [
      WORKER_LOCK_NAMESPACE,
      WORKER_LOCK_ID
    ]);

    locked = lockResult.rows[0]?.locked === true;

    if (!locked) {

      return {
        status: "worker_busy"
      };

    }

    // --------------------------------------------------------
    // CHECK ACTIVE MONTHLY ALLOWANCE
    // --------------------------------------------------------

    await ensureGolfApiBillingPeriod();

const budget =
  await getGolfApiMonthlyBudget();

if (!budget) {
  return {
    status: "no_active_billing_period"
  };
}

if (
  budget.renewal_pending &&
  !budget.renewal_probe_ready
) {
  return {
    status: "awaiting_monthly_renewal"
  };
}

if (
  !budget.renewal_pending &&
  budget.provider_remaining === null
) {
  return {
    status: "provider_allowance_unknown"
  };
}

if (
  !budget.renewal_pending &&
  Number(budget.calls_remaining) <=
    Number(budget.reserved_calls)
) {
  return {
    status: "reserved_allowance_reached"
  };
}

    // Avoid starting a download immediately before reset.
    const millisecondsUntilReset =
      new Date(budget.billing_period_end).getTime() -
      Date.now();

    if (millisecondsUntilReset < 5 * 60 * 1000) {

      return {
        status: "billing_period_ending"
      };

    }

    // --------------------------------------------------------
    // SELECT NEXT COURSE
    // --------------------------------------------------------

    const candidate =
      await selectNextImport(budget);

    if (!candidate) {

      return {
        status: "no_eligible_candidates"
      };

    }

    const claim =
      await claimImport(candidate);

    if (!claim) {

      return {
        status: "candidate_unavailable"
      };

    }

    const { state, course } = candidate;

    const courseId =
      course.golfapi_course_id;

    console.log(
      "GolfAPI automatic import starting:",
      {
        state,
        club: course.club_name,
        course: course.course_name,
        attempt: claim.attempts
      }
    );

    // --------------------------------------------------------
    // EXECUTE ONE COURSE DOWNLOAD
    // --------------------------------------------------------

    let loaded;

    try {

      loaded = await loadGolfApiCourse(
        courseId,
        {
          automatic: true,
          state
        }
      );

    } catch (err) {

      const cached =
        await getCachedGolfApiCourse(courseId);

      const status = isComplete(cached)
        ? "skipped"
        : cached?.course_data_loaded
          ? "partial"
          : "failed";

      const message = String(
        err?.message || err
      ).slice(0, 500);

      await finishImport(
        claim.id,
        status,
        message
      );

      console.warn(
        "GolfAPI automatic import:",
        {
          state,
          courseId,
          status,
          error: message
        }
      );

      return {
        status,
        state,
        courseId,
        error: message
      };

    }

    // --------------------------------------------------------
    // RECORD SUCCESSFUL OR PARTIAL DOWNLOAD
    // --------------------------------------------------------

    const status = isComplete(loaded?.course)
      ? loaded.source === "cache"
        ? "skipped"
        : "completed"
      : "partial";

    await finishImport(
      claim.id,
      status
    );

    console.log(
      "GolfAPI automatic import finished:",
      {
        state,
        courseId,
        status
      }
    );

    return {
      status,
      state,
      courseId,
      club: course.club_name,
      course: course.course_name
    };

  } finally {

    // --------------------------------------------------------
    // RELEASE WORKER LOCK
    // --------------------------------------------------------

    if (locked) {

      try {

        await client.query(`
          SELECT pg_advisory_unlock(
            $1::integer,
            $2::integer
          )
        `, [
          WORKER_LOCK_NAMESPACE,
          WORKER_LOCK_ID
        ]);

      } catch (err) {

        destroyConnection = true;

        console.error(
          "GolfAPI worker lock release failed:",
          err.message
        );

      }

    }

    client.release(destroyConnection);

  }

}
