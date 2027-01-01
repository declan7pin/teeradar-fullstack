
import db from "./db.js";

// ============================================================
// GOLFAPI MONTHLY QUOTA
// ============================================================

export async function getGolfApiMonthlyBudget() {
  const { rows } = await db.query(`
    SELECT *,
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
  remaining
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
    WHERE billing_period_start <= NOW()
      AND billing_period_end > NOW()
  `, [value]);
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
// ATOMIC MONTHLY API REQUEST RESERVATION
// ============================================================

export async function reserveGolfApiRequest({
  automatic = false,
  state = null
} = {}) {

  const normalisedState =
    normaliseGolfApiState(state);

  if (
    automatic &&
    !["WA", "VIC", "NSW", "QLD"].includes(
      normalisedState
    )
  ) {
    throw new Error(
      "Invalid automatic GolfAPI import state"
    );
  }

  const { rows } = await db.query(`
    WITH active_period AS (
      SELECT billing_period_start
      FROM golf_api_monthly_budget
      WHERE billing_period_start <= NOW()
        AND billing_period_end > NOW()
      ORDER BY billing_period_start DESC
      LIMIT 1
    ),

    reserved AS (
      UPDATE golf_api_monthly_budget AS b

      SET
        calls_used = b.calls_used + 1,

        automatic_calls =
          b.automatic_calls +
          CASE WHEN $1 THEN 1 ELSE 0 END,

        manual_calls =
          b.manual_calls +
          CASE WHEN $1 THEN 0 ELSE 1 END,

        provider_remaining =
          CASE
            WHEN b.provider_remaining IS NULL
              THEN NULL
            ELSE GREATEST(
              0,
              b.provider_remaining - 1
            )
          END,

        updated_at = NOW()

      FROM active_period AS p

      WHERE
        b.billing_period_start =
          p.billing_period_start

        AND b.calls_used < b.monthly_limit

        AND COALESCE(
          b.provider_remaining,
          b.monthly_limit - b.calls_used
        ) > 0

        AND (
          NOT $1
          OR (
            b.automatic_calls <
              b.monthly_limit - b.reserved_calls

            AND LEAST(
              b.monthly_limit - b.calls_used,
              COALESCE(
                b.provider_remaining,
                b.monthly_limit - b.calls_used
              )
            ) > b.reserved_calls
          )
        )

      RETURNING b.*
    )

    SELECT * FROM reserved
  `, [automatic]);

  if (!rows.length) {
    const error = new Error(
      "GolfAPI monthly allowance unavailable or exhausted"
    );

    error.code = "golf_api_monthly_limit";

    throw error;
  }

  return rows[0];
}
