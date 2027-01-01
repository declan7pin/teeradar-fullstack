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
