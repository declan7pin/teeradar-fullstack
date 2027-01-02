import db from "./db.js";

// ============================================================
// CONFIGURATION
// ============================================================

const AUTOMATIC_STATES = ["WA", "VIC", "NSW", "QLD"];
const STATE_MONTHLY_LIMIT = 10;

// Wait 48 hours after the expected subscription renewal.
// Allow existing confirmed calls to be used by golfers before then.

const RENEWAL_READY_SQL = `
  renewal_pending = TRUE
  AND renewal_probe_started_at IS NULL
  AND NOW() >= billing_period_start + INTERVAL '48 hours'
  AND (
    automatic_calls + manual_calls = 0
    OR updated_at <= NOW() - INTERVAL '60 seconds'
  )
`;

// ============================================================
// GET CURRENT MONTHLY BUDGET
// ============================================================

export async function getGolfApiMonthlyBudget() {
  const { rows } = await db.query(`
    SELECT *,
      billing_period_start::text AS billing_period_key,

      (${RENEWAL_READY_SQL}) AS renewal_probe_ready,

      GREATEST(
        0,
        LEAST(
          monthly_limit - calls_used,
          COALESCE(provider_remaining, 0)
        )
      ) AS calls_remaining

    FROM golf_api_monthly_budget

    WHERE billing_period_start <= NOW()
      AND billing_period_end > NOW()

    ORDER BY billing_period_start DESC
    LIMIT 1
  `);

  return rows[0] || null;
}

// ============================================================
// AUTOMATIC BILLING PERIOD CREATION
// ============================================================

export async function ensureGolfApiBillingPeriod() {
  const active = await getGolfApiMonthlyBudget();

  if (active) {
    return active;
  }

  const client = await db.connect();

  try {
    await client.query("BEGIN");

    // Only one server instance can create a billing period.
    await client.query(`
      SELECT pg_advisory_xact_lock(71245, 2)
    `);

    const existing = await client.query(`
      SELECT billing_period_start
      FROM golf_api_monthly_budget

      WHERE billing_period_start <= NOW()
        AND billing_period_end > NOW()

      LIMIT 1
    `);

    if (!existing.rows.length) {
      const result = await client.query(`
        WITH previous AS (
          SELECT *
          FROM golf_api_monthly_budget
          ORDER BY billing_period_start DESC
          LIMIT 1
          FOR UPDATE
        ),

        next_period AS (
          SELECT
            p.monthly_limit,
            p.reserved_calls,

            GREATEST(
              0,
              LEAST(
                p.monthly_limit - p.calls_used,
                COALESCE(p.provider_remaining, 0)
              )
            ) AS previous_remaining,

            dates.next_start

          FROM previous p

          CROSS JOIN LATERAL (
            SELECT MAX(d.period_start) AS next_start

            FROM generate_series(
              p.billing_period_end AT TIME ZONE 'UTC',
              NOW() AT TIME ZONE 'UTC',
              INTERVAL '1 month'
            ) AS d(period_start)
          ) dates

          WHERE p.billing_period_end <= NOW()
            AND dates.next_start IS NOT NULL
        )

        INSERT INTO golf_api_monthly_budget (
          billing_period_start,
          billing_period_end,
          monthly_limit,
          reserved_calls,
          calls_used,
          automatic_calls,
          manual_calls,
          provider_remaining,
          renewal_pending,
          renewal_probe_started_at,
          renewal_verified_at,
          updated_at
        )

        SELECT
          next_start AT TIME ZONE 'UTC',

          (
            next_start + INTERVAL '1 month'
          ) AT TIME ZONE 'UTC',

          monthly_limit,
          reserved_calls,
          monthly_limit - previous_remaining,
          0,
          0,
          previous_remaining,
          TRUE,
          NULL,
          NULL,
          NOW()

        FROM next_period

        ON CONFLICT (billing_period_start)
        DO NOTHING

        RETURNING billing_period_start
      `);

      if (result.rowCount === 1) {
        console.log(
          "GolfAPI new billing period created; awaiting verification:",
          result.rows[0].billing_period_start
        );
      }
    }

    await client.query("COMMIT");

  } catch (err) {
    await client.query("ROLLBACK");
    throw err;

  } finally {
    client.release();
  }

  return getGolfApiMonthlyBudget();
}

// ============================================================
// RECORD PROVIDER REMAINING ALLOWANCE
// ============================================================

export async function updateGolfApiProviderRemaining(
  remaining,
  billingPeriodStart,
  { renewalProbe = false } = {}
) {
  if (
    remaining === null ||
    remaining === undefined ||
    remaining === ""
  ) {
    return;
  }

  const value = Number(remaining);

  if (!Number.isSafeInteger(value) || value < 0) {
    return;
  }

  if (!billingPeriodStart) {
    throw new Error(
      "GolfAPI billing period is required"
    );
  }

  const safeValue = Math.min(value, 2147483647);

  // A new allowance may only increase following the
  // dedicated renewal verification request.

  if (renewalProbe) {
    const result = await db.query(`
      UPDATE golf_api_monthly_budget

      SET
        provider_remaining = LEAST(
          $1::integer,
          monthly_limit
        ),

        calls_used = GREATEST(
          automatic_calls + manual_calls,
          monthly_limit - $1::integer
        ),

        renewal_pending = FALSE,
        renewal_verified_at = NOW(),
        updated_at = NOW()

      WHERE billing_period_start = $2::timestamptz
        AND renewal_pending = TRUE
        AND renewal_probe_started_at IS NOT NULL

      RETURNING *
    `, [
      safeValue,
      billingPeriodStart
    ]);

    if (result.rowCount === 1) {
      console.log(
        "GolfAPI monthly allowance verified:",
        result.rows[0].provider_remaining
      );

      return;
    }
  }

  // Normal requests can only reduce the remaining allowance.

  await db.query(`
    UPDATE golf_api_monthly_budget

    SET
      provider_remaining = LEAST(
        COALESCE(provider_remaining, $1::integer),
        $1::integer
      ),

      calls_used = GREATEST(
        calls_used,
        monthly_limit - $1::integer
      ),

      updated_at = NOW()

    WHERE billing_period_start = $2::timestamptz

  `, [
    safeValue,
    billingPeriodStart
  ]);
}

// ============================================================
// NORMALISE AUSTRALIAN STATE NAMES
// ============================================================

export function normaliseGolfApiState(state) {
  const value = String(state || "")
    .trim()
    .toUpperCase();

  const states = {
    "WA": "WA",
    "WESTERN AUSTRALIA": "WA",
    "VIC": "VIC",
    "VICTORIA": "VIC",
    "NSW": "NSW",
    "NEW SOUTH WALES": "NSW",
    "QLD": "QLD",
    "QUEENSLAND": "QLD",
    "SA": "SA",
    "SOUTH AUSTRALIA": "SA",
    "TAS": "TAS",
    "TASMANIA": "TAS",
    "ACT": "ACT",
    "AUSTRALIAN CAPITAL TERRITORY": "ACT",
    "NT": "NT",
    "NORTHERN TERRITORY": "NT"
  };

  return states[value] || value;
}

// ============================================================
// QUOTA ERROR HELPER
// ============================================================

function quotaError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// ============================================================
// ATOMIC MONTHLY AND STATE REQUEST RESERVATION
// ============================================================

export async function reserveGolfApiRequest({
  automatic = false,
  state = null,
  calls = 1
} = {}) {

  const normalisedState =
    normaliseGolfApiState(state);

  if (
    automatic &&
    !AUTOMATIC_STATES.includes(normalisedState)
  ) {
    throw quotaError(
      "golf_api_invalid_state",
      "Invalid automatic GolfAPI import state"
    );
  }

  if (
    !Number.isSafeInteger(calls) ||
    calls < 1 ||
    calls > 2
  ) {
    throw quotaError(
      "golf_api_invalid_calls",
      "Invalid GolfAPI reservation size"
    );
  }

  // Create the next billing period when required.
  await ensureGolfApiBillingPeriod();

  const client = await db.connect();

  try {
    await client.query("BEGIN");

    // Lock the current budget before reserving any API calls.

    const budgetResult = await client.query(`
      SELECT *,
        billing_period_start::text AS billing_period_key,

        (${RENEWAL_READY_SQL}) AS renewal_probe_ready,

        (
          NOW() >= billing_period_start
            + INTERVAL '48 hours'
        ) AS renewal_window_passed

      FROM golf_api_monthly_budget

      WHERE billing_period_start <= NOW()
        AND billing_period_end > NOW()

      ORDER BY billing_period_start DESC
      LIMIT 1

      FOR UPDATE
    `);

    const budget = budgetResult.rows[0];

    if (!budget) {
      throw quotaError(
        "golf_api_monthly_limit",
        "No active GolfAPI billing period"
      );
    }

    const monthlyLimit =
      Number(budget.monthly_limit);

    const reservedCalls =
      Number(budget.reserved_calls);

    const callsUsed =
      Number(budget.calls_used);

    const automaticCalls =
      Number(budget.automatic_calls);

    const manualCalls =
      Number(budget.manual_calls);

    const localRemaining =
      monthlyLimit - callsUsed;

    const providerRemaining =
      budget.provider_remaining === null
        ? null
        : Number(budget.provider_remaining);

    let renewalProbe = false;

    // --------------------------------------------------------
    // MONTHLY RENEWAL SAFETY GATE
    // --------------------------------------------------------

    if (budget.renewal_pending) {

      if (budget.renewal_probe_started_at) {
        throw quotaError(
          "golf_api_renewal_pending",
          "GolfAPI is awaiting monthly allowance verification"
        );
      }

      if (budget.renewal_probe_ready) {

        if (calls !== 1) {
          throw quotaError(
            "golf_api_invalid_calls",
            "Renewal verification requires one API call"
          );
        }

        renewalProbe = true;

      } else if (
        automatic ||
        budget.renewal_window_passed
      ) {
        throw quotaError(
          "golf_api_renewal_pending",
          "GolfAPI monthly renewal safety window"
        );
      }

      // Before verification, manual requests may use the
      // previously confirmed balance only.
    }

    if (
      automaticCalls + manualCalls + calls >
      monthlyLimit
    ) {
      throw quotaError(
        "golf_api_monthly_limit",
        "GolfAPI monthly allowance exhausted"
      );
    }

    if (!renewalProbe && providerRemaining === null) {
      throw quotaError(
        "golf_api_monthly_limit",
        "GolfAPI provider allowance has not been initialised"
      );
    }

    const remaining = Math.max(
      0,
      Math.min(
        localRemaining,
        providerRemaining ?? 0
      )
    );

    if (!renewalProbe && remaining < calls) {
      throw quotaError(
        "golf_api_monthly_limit",
        "GolfAPI monthly allowance exhausted"
      );
    }

    // --------------------------------------------------------
    // AUTOMATIC IMPORT LIMITS
    // --------------------------------------------------------

    if (automatic) {

      if (
        automaticCalls + calls >
        monthlyLimit - reservedCalls
      ) {
        throw quotaError(
          "golf_api_automatic_limit",
          "Automatic GolfAPI allowance exhausted"
        );
      }

      // Only the single renewal verification may bypass
      // the unconfirmed previous month's reserve.

      if (
        !renewalProbe &&
        remaining - calls < reservedCalls
      ) {
        throw quotaError(
          "golf_api_reserved_limit",
          "Remaining GolfAPI calls reserved for golfers"
        );
      }

      // Create the state budget when required.

      await client.query(`
        INSERT INTO golf_api_monthly_state_budget (
          billing_period_start,
          state,
          calls_used,
          courses_imported
        )

        VALUES ($1, $2, 0, 0)

        ON CONFLICT (
          billing_period_start,
          state
        )
        DO NOTHING

      `, [
        budget.billing_period_key,
        normalisedState
      ]);

      const stateResult = await client.query(`
        SELECT *
        FROM golf_api_monthly_state_budget

        WHERE billing_period_start = $1
          AND state = $2

        FOR UPDATE

      `, [
        budget.billing_period_key,
        normalisedState
      ]);

      const stateBudget = stateResult.rows[0];

      if (!stateBudget) {
        throw quotaError(
          "golf_api_reservation_failed",
          "GolfAPI state budget could not be found"
        );
      }

      if (
        Number(stateBudget.calls_used) + calls >
        STATE_MONTHLY_LIMIT
      ) {
        throw quotaError(
          "golf_api_state_limit",
          `${normalisedState} monthly automatic allowance exhausted`
        );
      }

      const stateUpdate = await client.query(`
        UPDATE golf_api_monthly_state_budget

        SET
          calls_used = calls_used + $3,
          updated_at = NOW()

        WHERE billing_period_start = $1
          AND state = $2

      `, [
        budget.billing_period_key,
        normalisedState,
        calls
      ]);

      if (stateUpdate.rowCount !== 1) {
        throw quotaError(
          "golf_api_reservation_failed",
          "GolfAPI state budget could not be updated"
        );
      }
    }

    // --------------------------------------------------------
    // RESERVE GLOBAL MONTHLY CALLS
    // --------------------------------------------------------

    const updatedResult = await client.query(`
      UPDATE golf_api_monthly_budget

      SET
        calls_used = LEAST(
          monthly_limit,
          calls_used + $2::integer
        ),

        automatic_calls =
          automatic_calls +
          CASE
            WHEN $3::boolean THEN $2::integer
            ELSE 0
          END,

        manual_calls =
          manual_calls +
          CASE
            WHEN $3::boolean THEN 0
            ELSE $2::integer
          END,

        provider_remaining =
          CASE
            WHEN $4::boolean THEN NULL

            ELSE GREATEST(
              0,
              provider_remaining - $2::integer
            )
          END,

        renewal_probe_started_at =
          CASE
            WHEN $4::boolean THEN NOW()
            ELSE renewal_probe_started_at
          END,

        updated_at = NOW()

      WHERE billing_period_start = $1::timestamptz

      RETURNING *,
        billing_period_start::text AS billing_period_key

    `, [
      budget.billing_period_key,
      calls,
      Boolean(automatic),
      renewalProbe
    ]);

    const reservedBudget = updatedResult.rows[0];

    if (!reservedBudget) {
      throw quotaError(
        "golf_api_reservation_failed",
        "GolfAPI monthly budget could not be updated"
      );
    }

    await client.query("COMMIT");

    return {
      ...reservedBudget,
      renewal_probe: renewalProbe
    };

  } catch (err) {

    try {
      await client.query("ROLLBACK");

    } catch (rollbackError) {
      console.error(
        "GolfAPI quota rollback failed:",
        rollbackError.message
      );
    }

    throw err;

  } finally {
    client.release();
  }
}

// ============================================================
// GET MONTHLY STATE ALLOWANCES
// ============================================================

export async function getGolfApiMonthlyStateBudgets() {
  const budget = await getGolfApiMonthlyBudget();

  if (!budget) {
    return [];
  }

  const { rows } = await db.query(`
    SELECT *
    FROM golf_api_monthly_state_budget
    WHERE billing_period_start = $1
  `, [
    budget.billing_period_key
  ]);

  return AUTOMATIC_STATES.map(state => {

    const existing = rows.find(
      row => row.state === state
    );

    const callsUsed =
      Number(existing?.calls_used || 0);

    return {
      state,
      monthly_limit: STATE_MONTHLY_LIMIT,
      calls_used: callsUsed,

      calls_remaining: Math.max(
        0,
        STATE_MONTHLY_LIMIT - callsUsed
      ),

      courses_imported: Number(
        existing?.courses_imported || 0
      )
    };
  });
}

// ============================================================
// RECORD SUCCESSFUL AUTOMATIC COURSE IMPORT
// ============================================================

export async function recordGolfApiCourseImported(
  state,
  billingPeriodStart
) {
  const normalisedState =
    normaliseGolfApiState(state);

  if (!AUTOMATIC_STATES.includes(normalisedState)) {
    throw quotaError(
      "golf_api_invalid_state",
      "Invalid automatic GolfAPI import state"
    );
  }

  if (!billingPeriodStart) {
    throw new Error(
      "GolfAPI billing period is required"
    );
  }

  const result = await db.query(`
    UPDATE golf_api_monthly_state_budget

    SET
      courses_imported = courses_imported + 1,
      updated_at = NOW()

    WHERE billing_period_start = $1
      AND state = $2

    RETURNING *

  `, [
    billingPeriodStart,
    normalisedState
  ]);

  return result.rows[0] || null;
}
