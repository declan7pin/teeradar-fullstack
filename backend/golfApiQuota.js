
import db from "./db.js";

// ============================================================
// GOLFAPI QUOTA CONFIGURATION
// ============================================================

const AUTOMATIC_STATES = [
  "WA",
  "VIC",
  "NSW",
  "QLD"
];

const STATE_MONTHLY_LIMIT = 10;

// ============================================================
// GOLFAPI MONTHLY QUOTA
// ============================================================

export async function getGolfApiMonthlyBudget() {
  const { rows } = await db.query(`
    SELECT *,
      billing_period_start::text AS billing_period_key,
      GREATEST(
        0,
        LEAST(
          monthly_limit - calls_used,
          COALESCE(
            provider_remaining,
            monthly_limit - calls_used
          )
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
// RECORD PROVIDER REMAINING ALLOWANCE
// ============================================================

export async function updateGolfApiProviderRemaining(
  remaining,
  billingPeriodStart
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

  await db.query(`
    UPDATE golf_api_monthly_budget
    SET
      provider_remaining = LEAST(
        COALESCE(provider_remaining, $1),
        $1
      ),
      calls_used = GREATEST(
        calls_used,
        monthly_limit - $1
      ),
      updated_at = NOW()
    WHERE billing_period_start = $2
  `, [value, billingPeriodStart]);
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
// ATOMIC MONTHLY AND STATE API REQUEST RESERVATION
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

  const client = await db.connect();

  try {

    await client.query("BEGIN");

    // --------------------------------------------------------
    // LOCK THE ACTIVE MONTHLY BUDGET
    // Preserve the exact PostgreSQL billing period timestamp.
    // --------------------------------------------------------

    const budgetResult = await client.query(`
      SELECT *,
        billing_period_start::text AS billing_period_key

      FROM golf_api_monthly_budget

      WHERE billing_period_start <= NOW()
        AND billing_period_end > NOW()

      ORDER BY billing_period_start DESC

      LIMIT 1

      FOR UPDATE
    `);

    const budget =
      budgetResult.rows[0];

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

    const localRemaining =
      monthlyLimit - callsUsed;

    const providerRemaining =
      budget.provider_remaining === null
        ? null
        : Number(budget.provider_remaining);

    // Do not assume an uninitialised provider balance.

    if (providerRemaining === null) {
      throw quotaError(
        "golf_api_monthly_limit",
        "GolfAPI provider allowance has not been initialised"
      );
    }

    const remaining = Math.max(
      0,
      Math.min(
        localRemaining,
        providerRemaining
      )
    );

    // --------------------------------------------------------
    // GLOBAL MONTHLY LIMIT
    // --------------------------------------------------------

    if (remaining < calls) {
      throw quotaError(
        "golf_api_monthly_limit",
        "GolfAPI monthly allowance exhausted"
      );
    }

    // --------------------------------------------------------
    // AUTOMATIC IMPORT PROTECTION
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

      if (
        remaining - calls < reservedCalls
      ) {
        throw quotaError(
          "golf_api_reserved_limit",
          "Remaining GolfAPI calls reserved for golfers"
        );
      }

      // ------------------------------------------------------
      // CREATE STATE BUDGET IF REQUIRED
      // ------------------------------------------------------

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

      // ------------------------------------------------------
      // LOCK AND CHECK STATE BUDGET
      // ------------------------------------------------------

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

      const stateBudget =
        stateResult.rows[0];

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

      // ------------------------------------------------------
      // RESERVE STATE CALLS
      // ------------------------------------------------------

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

        calls_used = calls_used + $2,

        automatic_calls =
          automatic_calls +
          CASE WHEN $3 THEN $2 ELSE 0 END,

        manual_calls =
          manual_calls +
          CASE WHEN $3 THEN 0 ELSE $2 END,

        provider_remaining =
          GREATEST(
            0,
            provider_remaining - $2
          ),

        updated_at = NOW()

      WHERE billing_period_start = $1

      RETURNING *,
        billing_period_start::text AS billing_period_key

    `, [
      budget.billing_period_key,
      calls,
      automatic
    ]);

    // --------------------------------------------------------
    // VERIFY THE RESERVATION SUCCEEDED
    // --------------------------------------------------------

    const reservedBudget =
      updatedResult.rows[0];

    if (!reservedBudget) {

      throw quotaError(
        "golf_api_reservation_failed",
        "GolfAPI monthly budget could not be updated"
      );

    }

    await client.query("COMMIT");

    return reservedBudget;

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
// GET MONTHLY STATE BUDGETS
// ============================================================

export async function getGolfApiMonthlyStateBudgets() {

  const budget =
    await getGolfApiMonthlyBudget();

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

  return AUTOMATIC_STATES.map((state) => {

    const existing = rows.find(
      (row) => row.state === state
    );

    const callsUsed =
      Number(existing?.calls_used || 0);

    return {

      state,

      monthly_limit:
        STATE_MONTHLY_LIMIT,

      calls_used:
        callsUsed,

      calls_remaining:
        Math.max(
          0,
          STATE_MONTHLY_LIMIT - callsUsed
        ),

      courses_imported:
        Number(existing?.courses_imported || 0)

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

  if (
    !AUTOMATIC_STATES.includes(normalisedState)
  ) {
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
