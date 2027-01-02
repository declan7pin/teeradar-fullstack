import {
  getGolfApiMonthlyBudget,
  ensureGolfApiBillingPeriod
} from "./golfApiQuota.js";

import {
  runGolfApiAutoImport,
  golfApiAutoImportEnabled
} from "./golfApiAutoWorker.js";

// ============================================================
// SCHEDULER CONFIGURATION
// ============================================================

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const STARTUP_DELAY_MS = 2 * 60 * 1000;

let schedulerTimer = null;
let startupTimer = null;
let running = false;

// ============================================================
// CALCULATE AUTOMATIC IMPORT PACING
// ============================================================

export function getGolfApiPacingTarget(
  budget,
  now = Date.now()
) {

  const start =
    new Date(budget.billing_period_start).getTime();

  const end =
    new Date(budget.billing_period_end).getTime();

  const duration = end - start;

  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    now < start ||
    now >= end
  ) {
    return 0;
  }

  const automaticLimit = Math.max(
    0,

    Number(budget.monthly_limit) -
    Number(budget.reserved_calls)
  );

  const progress = Math.min(
    1,

    Math.max(
      0,
      (now - start) / duration
    )
  );

  return Math.min(
    automaticLimit,

    Math.ceil(
      automaticLimit * progress
    )
  );

}

// ============================================================
// EXECUTE SCHEDULED CHECK
// ============================================================

export async function checkGolfApiAutoSchedule() {

  if (!golfApiAutoImportEnabled()) {
    return {
      status: "disabled"
    };
  }

  if (running) {
    return {
      status: "already_running"
    };
  }

  running = true;

  try {

    await ensureGolfApiBillingPeriod();

const budget =
  await getGolfApiMonthlyBudget();

if (!budget) {
  return {
    status: "no_active_billing_period"
  };
}

if (budget.renewal_pending) {

  if (!budget.renewal_probe_ready) {
    return {
      status: "awaiting_monthly_renewal",

      verification_started:
        budget.renewal_probe_started_at
    };
  }

  return await runGolfApiAutoImport({
    dryRun: false
  });
}

    if (budget.provider_remaining === null) {

      return {
        status: "provider_allowance_unknown"
      };

    }

    // --------------------------------------------------------
    // PROTECT USER ALLOWANCE
    // --------------------------------------------------------

    if (
      Number(budget.calls_remaining) <=
      Number(budget.reserved_calls)
    ) {

      return {
        status: "reserved_allowance_reached"
      };

    }

    // --------------------------------------------------------
    // SPREAD IMPORTS THROUGHOUT BILLING PERIOD
    // --------------------------------------------------------

    const target =
      getGolfApiPacingTarget(budget);

    if (
      Number(budget.automatic_calls) >= target
    ) {

      return {
        status: "waiting_for_next_import",
        automatic_calls: Number(
          budget.automatic_calls
        ),
        pacing_target: target
      };

    }

    // --------------------------------------------------------
    // PROCESS ONE AUTOMATIC IMPORT
    // --------------------------------------------------------

    return await runGolfApiAutoImport({
      dryRun: false
    });

  } finally {

    running = false;

  }

}

// ============================================================
// SCHEDULED TASK
// ============================================================

async function scheduledCheck() {

  try {

    const result =
      await checkGolfApiAutoSchedule();

    console.log(
      "GolfAPI automatic scheduler:",
      result
    );

  } catch (err) {

    console.error(
      "GolfAPI automatic scheduler failed:",
      err?.message || err
    );

  }

}

// ============================================================
// START AUTOMATIC SCHEDULER
// ============================================================

export function startGolfApiAutoScheduler() {

  if (!golfApiAutoImportEnabled()) {

    console.log(
      "GolfAPI automatic scheduler disabled"
    );

    return {
      status: "disabled"
    };

  }

  if (schedulerTimer) {

    return {
      status: "already_started"
    };

  }

  // First check two minutes after server startup.

  startupTimer = setTimeout(() => {

    startupTimer = null;

    void scheduledCheck();

  }, STARTUP_DELAY_MS);

  startupTimer.unref();

  // Then check every six hours.

  schedulerTimer = setInterval(() => {

    void scheduledCheck();

  }, CHECK_INTERVAL_MS);

  schedulerTimer.unref();

  console.log(
    "GolfAPI automatic scheduler started - checking every 6 hours"
  );

  return {
    status: "started"
  };

}

// ============================================================
// STOP AUTOMATIC SCHEDULER
// ============================================================

export function stopGolfApiAutoScheduler() {

  if (startupTimer) {

    clearTimeout(startupTimer);

    startupTimer = null;

  }

  if (schedulerTimer) {

    clearInterval(schedulerTimer);

    schedulerTimer = null;

  }

  return {
    status: "stopped"
  };

}
