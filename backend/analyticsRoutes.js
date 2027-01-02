// backend/analyticsRoutes.js
import express from "express";

/**
 * ✅ FIX:
 * analyticsDb.js in your repo may not export all named functions consistently.
 * Use namespace import so missing exports never crash boot.
 */
import * as analyticsDb from "./db/analyticsDb.js";

/**
 * ✅ Postgres (source of truth)
 */
import db from "./db.js";

import {
  getGolfApiMonthlyBudget
} from "./golfApiQuota.js";

/**
 * ✅ ALSO write Postgres analytics (backend/analytics.js) if present
 * Use namespace import so missing exports never crash boot.
 */
import * as pgAnalytics from "./analytics.js";
import Stripe from "stripe";

const router = express.Router();

// ✅ Stripe (for plan healing in /api/analytics/users)
const stripeKey = String(process.env.STRIPE_SECRET_KEY || "").trim();
const stripe = stripeKey ? new Stripe(stripeKey) : null;

// ✅ priceId → plan
const PRICE_TO_PLAN = {
  "price_1SdnQTASm4geYL4WeBGAEEkA": "BASIC",
  "price_1SdnRLASm4geYL4W23IKreHO": "BASIC",
  "price_1SdnSGASm4geYL4WBWsFWUNe": "PRO",
  "price_1SdnSpASm4geYL4W1yxaZf2i": "PRO",
};
function normalizePlan(plan) {
  const p = String(plan || "").trim().toUpperCase();
  if (p === "PRO") return "PRO";
  if (p === "BASIC") return "BASIC";
  return "FREE";
}

function titlePlan(plan) {
  const p = normalizePlan(plan);
  if (p === "PRO") return "Pro";
  if (p === "BASIC") return "Basic";
  return "Free";
}

// pull the functions that DO exist (no hard failure)
const logAnalyticsEvent = analyticsDb.logAnalyticsEvent;
const getAnalyticsSummarySqlite = analyticsDb.getAnalyticsSummary;
const getAllEvents = analyticsDb.getAllEvents;
const getRegisteredUsers = analyticsDb.getRegisteredUsers;
const recordRegisteredUser = analyticsDb.recordRegisteredUser;

// ✅ Try common delete export names (so it works across versions)
const deleteRegisteredUser =
  analyticsDb.deleteRegisteredUser ||
  analyticsDb.deleteRegisteredUserById ||
  analyticsDb.deleteUser ||
  analyticsDb.deleteUserById ||
  analyticsDb.removeRegisteredUser ||
  null;

/**
 * POST /api/analytics/event
 * Body: { type, at?, payload? } OR { type, at?, userId?, courseName?, roundId?, ... }
 */
router.post("/event", async (req, res) => {
  try {
    const body = req.body || {};
    const { type } = body;

    if (!type) {
      return res.status(400).json({ error: "Missing event type" });
    }

    const at = body.at || new Date().toISOString();

    // ✅ Merge top-level fields into payload (keep backwards compatibility)
    const incomingPayload =
      body.payload && typeof body.payload === "object" ? body.payload : {};

    const mergedPayload = {
      ...incomingPayload,
      ...body,
    };

    delete mergedPayload.type;
    delete mergedPayload.at;
    delete mergedPayload.payload;

    console.log("\nIncoming analytics event:", { type, at, ...mergedPayload });

    // legacy SQLite (non-blocking)
    try {
      if (typeof logAnalyticsEvent === "function") {
        const r = logAnalyticsEvent({ type, at, payload: mergedPayload });
        if (r && typeof r.then === "function") await r;
      }
    } catch (e) {
      console.warn("SQLite analytics insert failed (non-fatal):", e?.message || e);
    }

    // ✅ Postgres insert (preferred)
    try {
      const recordPgEvent = pgAnalytics.recordEvent || pgAnalytics.recordPgEvent || null;

      if (typeof recordPgEvent === "function") {
                let userId =
          mergedPayload.userId ??
          mergedPayload.user_id ??
          mergedPayload.uid ??
          null;

        // If frontend supplied the logged-in email instead of user_id,
        // resolve it to the TeeRadar users.id for account-level analytics.
        if (!userId) {
          const analyticsEmail = String(
            mergedPayload.userEmail ??
            mergedPayload.user_email ??
            mergedPayload.email ??
            ""
          )
            .trim()
            .toLowerCase();

          if (analyticsEmail) {
            try {
              const userLookup = await db.query(
                `
                SELECT id
                FROM users
                WHERE LOWER(TRIM(email)) = $1
                LIMIT 1;
                `,
                [analyticsEmail]
              );

              if (userLookup.rows.length) {
                userId = userLookup.rows[0].id;
              }
            } catch (lookupErr) {
              console.warn(
                "Analytics user lookup failed:",
                lookupErr?.message || lookupErr
              );
            }
          }
        }

        const courseName =
          mergedPayload.courseName ??
          mergedPayload.course_name ??
          mergedPayload.course ??
          null;

        const roundId =
          mergedPayload.roundId ??
          mergedPayload.round_id ??
          null;

        await recordPgEvent({
  type,
  at,
  occurredAt: at,
  occurred_at: at,

  userId,
  user_id: userId,

  courseName,
  course_name: courseName,

  roundId,
  round_id: roundId,

  plan:
    mergedPayload.plan ??
    mergedPayload.subscriptionPlan ??
    mergedPayload.subscription_plan ??
    null,

  meta: {
    ...(mergedPayload.meta || {}),

    provider:
      mergedPayload.provider ??
      mergedPayload.meta?.provider ??
      null,
  },
});
      }
    } catch (e) {
      console.warn("Postgres analytics insert failed (non-fatal):", e?.message || e);
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error("Error logging analytics event", err);
    return res.status(500).json({ error: "Failed to log event" });
  }
});

// Track the last successfully refreshed UTC day.
// Allow only one refresh to run at a time.
let analyticsSummaryReadyDay = null;
let analyticsSummaryRefreshPromise = null;

async function ensureAnalyticsDailySummary() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS analytics_daily_summary (
      day date NOT NULL,
      provider text NOT NULL DEFAULT '',
      type text NOT NULL,
      course_name text NOT NULL DEFAULT '',
      n integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT NOW(),
      PRIMARY KEY (day, provider, type, course_name)
    );
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_analytics_occurred_at
    ON analytics (occurred_at);
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_analytics_type_occurred_at
    ON analytics (type, occurred_at);
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_analytics_course_occurred_at
    ON analytics (course_name, occurred_at);
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_analytics_daily_summary_day
    ON analytics_daily_summary (day);
  `);
}



export async function backfillAnalyticsDailySummaryOnce() {
  const todayUtc = new Date().toISOString().slice(0, 10);

  if (analyticsSummaryReadyDay === todayUtc) return;

  if (analyticsSummaryRefreshPromise) {
    return analyticsSummaryRefreshPromise;
  }

  analyticsSummaryRefreshPromise = (async () => {
    await ensureAnalyticsDailySummary();

    // Track successful daily refreshes independently of event types.
    await db.query(`
      CREATE TABLE IF NOT EXISTS analytics_summary_progress (
        day date PRIMARY KEY,
        completed_at timestamptz NOT NULL DEFAULT NOW()
      )
    `);

    const result = await db.query(`
      SELECT TO_CHAR(MAX(day), 'YYYY-MM-DD') AS last_day
      FROM analytics_summary_progress
    `);

    const lastDay = result.rows[0]?.last_day;
const today = new Date(todayUtc + "T00:00:00Z");

let cursor;

if (lastDay) {
  cursor = new Date(lastDay + "T00:00:00Z");

  // Revisit yesterday when already caught up.
  // Otherwise continue from the next unprocessed day.
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);

  if (cursor >= yesterday) {
    cursor = yesterday;
  } else {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
} else {
  cursor = new Date("2026-10-05T00:00:00Z");
}

    let processed = 0;
    const maxDaysPerRun = 3;

    while (cursor < today && processed < maxDaysPerRun) {
      const day = cursor.toISOString().slice(0, 10);

      // Aggregate only one completed day at a time.
      await db.query(`
        INSERT INTO analytics_daily_summary
          (day, provider, type, course_name, n, updated_at)
        SELECT
          occurred_at::date,
          LOWER(
            regexp_replace(
              COALESCE(
                meta->>'provider',
                meta->>'courseProvider',
                meta->>'course_provider',
                ''
              ),
              '\\s+',
              '',
              'g'
            )
          ),
          type,
          COALESCE(course_name, ''),
          COUNT(*)::int,
          NOW()
        FROM analytics
        WHERE occurred_at >= $1::date
          AND occurred_at < ($1::date + INTERVAL '1 day')
        GROUP BY 1, 2, 3, 4
        ON CONFLICT (day, provider, type, course_name)
        DO UPDATE SET
          n = EXCLUDED.n,
          updated_at = NOW()
      `, [day]);

      // Only record progress after the day's summary succeeds.
      await db.query(`
        INSERT INTO analytics_summary_progress (day, completed_at)
        VALUES ($1::date, NOW())
        ON CONFLICT (day)
        DO UPDATE SET completed_at = NOW()
      `, [day]);

      console.log("✅ Analytics summary refreshed:", day);

      cursor.setUTCDate(cursor.getUTCDate() + 1);
      processed++;
    }

    if (cursor >= today) {
  analyticsSummaryReadyDay = todayUtc;
} else {
  console.log(
    "📊 Analytics backfill has more days remaining. " +
    "Next batch will continue automatically."
  );
}
  })();

  try {
    await analyticsSummaryRefreshPromise;
  } finally {
    analyticsSummaryRefreshPromise = null;
  }
}



/**
 * ✅ Build summary directly from Postgres analytics table
 */
async function buildPgSummary(filters = {}) {
  await backfillAnalyticsDailySummaryOnce();

  const providerRaw = String(filters.provider || "").trim().toLowerCase();
  const from = String(filters.from || "").trim();
  const to = String(filters.to || "").trim();

  const providerAliases = {
    miclub: ["miclub"],
    quick18: ["quick18"],
    phone: ["phone", "phonebooking"],
    teeradar: ["teeradarbooking", "teeradar"],
  };

  const aliases = providerRaw ? (providerAliases[providerRaw] || [providerRaw]) : null;

  const params = [];
  const summaryWhere = [];
  const liveWhere = [];

  if (from) {
    params.push(from);
    summaryWhere.push(`day >= $${params.length}::date`);
    liveWhere.push(`occurred_at >= $${params.length}::date`);
  }

  if (to) {
    params.push(to);
    summaryWhere.push(`day <= $${params.length}::date`);
    liveWhere.push(`occurred_at < ($${params.length}::date + INTERVAL '1 day')`);
  }

  // Summary table only stores completed days
  summaryWhere.push(`day < CURRENT_DATE`);

  // Live query only scans today
  liveWhere.push(`occurred_at >= CURRENT_DATE`);

  if (aliases) {
    params.push(aliases);
    summaryWhere.push(`provider = ANY($${params.length}::text[])`);
    liveWhere.push(`
      LOWER(
        regexp_replace(
          COALESCE(
            meta->>'provider',
            meta->>'courseProvider',
            meta->>'course_provider',
            ''
          ),
          '\\s+',
          '',
          'g'
        )
      ) = ANY($${params.length}::text[])
    `);
  }

  const summaryWhereSql = summaryWhere.length ? `WHERE ${summaryWhere.join(" AND ")}` : "";
  const liveWhereSql = liveWhere.length ? `WHERE ${liveWhere.join(" AND ")}` : "";

  const rows = await db.query(
    `
    WITH combined AS (
      SELECT type, course_name, SUM(n)::int AS n
      FROM analytics_daily_summary
      ${summaryWhereSql}
      GROUP BY type, course_name

      UNION ALL

      SELECT type, COALESCE(course_name, '') AS course_name, COUNT(*)::int AS n
      FROM analytics
      ${liveWhereSql}
      GROUP BY type, COALESCE(course_name, '')
    )
    SELECT type, course_name, SUM(n)::int AS n
    FROM combined
    GROUP BY type, course_name;
    `,
    params
  );

  const byType = {};
  const topCoursesMap = new Map();
  const topSearchedMap = new Map();
  const topAlertMap = new Map();

  for (const r of rows.rows || []) {
    const type = String(r.type || "");
    const course = String(r.course_name || "").trim();
    const n = Number(r.n) || 0;

    byType[type] = (byType[type] || 0) + n;

    if ((type === "course_booking_click" || type === "booking_click") && course) {
      topCoursesMap.set(course, (topCoursesMap.get(course) || 0) + n);
    }

    if (type === "search_course" && course) {
      topSearchedMap.set(course, (topSearchedMap.get(course) || 0) + n);
    }

    if (type === "alert_hit" && course) {
      topAlertMap.set(course, (topAlertMap.get(course) || 0) + n);
    }
  }

  const topCourses = [...topCoursesMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([course, n]) => ({ course, n }));

  const topSearchedCourses = [...topSearchedMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([course, n]) => ({ course, n }));

  const topAlertCourses = [...topAlertMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([course, hits]) => ({ course, hits }));

  const homeViews = byType.home_view || 0;
  const bookingClicks = (byType.course_booking_click || 0) + (byType.booking_click || 0);
  const searches = byType.search || 0;

  return {
    ok: true,

    homePageViews: homeViews,
    homeViews,

    courseBookingClicks: bookingClicks,
    bookingClicks,

    searches,
    alertSearches: byType.search_course || 0,
    newUsers: byType.new_user || 0,

    groupVotesCreated: byType.group_vote_created || 0,
    groupVotesOpened: byType.group_vote_opened || 0,
    groupVotesSubmitted: byType.group_vote_vote_submitted || 0,
    groupVotesWinnerSelected: byType.group_vote_winner_selected || 0,

    usersAllTime: 0,
    usersToday: 0,
    usersWeek: 0,
    users30d: 0,
    returningUsers7d: 0,
    repeatBookers: 0,
    peakBookingHour: null,

    topCourses,
    topSearchedCourses,
    demandRank: topCourses,

    roundsPlayed: byType.round_played || 0,
    roundsPlayed7d: 0,
    topPlayedCourses: [],
    topPlayedCourses30d: [],

    alertsSent7d: byType.alert_sent || 0,
    alertHits7d: byType.alert_hit || 0,
    alertsSentAllTime: byType.alert_sent || 0,
    alertHitsAllTime: byType.alert_hit || 0,
    avgTimeToHitMins: 0,
    alertsByPlan: { BASIC: 0, PRO: 0, FREE: 0, TRIAL: 0, UNKNOWN: 0 },
    topAlertCourses,

    homeToBookingRate: homeViews > 0 ? bookingClicks / homeViews : 0,
    searchToBookingRate: searches > 0 ? bookingClicks / searches : 0,
  };
}
function buildSqliteSummaryFromEvents(events = []) {
  const byType = {};
  for (const e of events) {
    const t = String(e?.type || "").trim();
    if (!t) continue;
    byType[t] = (byType[t] || 0) + 1;
  }

  const homeViews = byType.home_view || 0;
  const bookingClicks = byType.course_booking_click || 0;

  // "search" = user pressed search
  const searches = byType.search || 0;

  // background scans (alerts worker)
  const alertSearches = byType.search_course || 0;

  const newUsers = byType.new_user || 0;
const groupVotesCreated = byType.group_vote_created || 0;
const groupVotesOpened = byType.group_vote_opened || 0;
const groupVotesSubmitted = byType.group_vote_vote_submitted || 0;
const groupVotesWinnerSelected = byType.group_vote_winner_selected || 0;
const roundsPlayed = byType.round_played || 0;

  // top booked courses (from course_name)
  const topCoursesMap = new Map();
  for (const e of events) {
    if (e?.type !== "course_booking_click") continue;
    const name = e?.course_name || e?.courseName || e?.course || null;
    if (!name) continue;
    topCoursesMap.set(name, (topCoursesMap.get(name) || 0) + 1);
  }

  const topCourses = [...topCoursesMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([course, n]) => ({ course, n }));

  // top scanned courses (search_course)
  const topScannedMap = new Map();
  for (const e of events) {
    if (e?.type !== "search_course") continue;
    const name = e?.course_name || e?.courseName || e?.course || null;
    if (!name) continue;
    topScannedMap.set(name, (topScannedMap.get(name) || 0) + 1);
  }

  const topSearchedCourses = [...topScannedMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([course, n]) => ({ course, n }));

  return {
    homePageViews: homeViews,
    courseBookingClicks: bookingClicks,
    searches,
    alertSearches,
    newUsers,
    groupVotesCreated,
    groupVotesOpened,
    groupVotesSubmitted,
    groupVotesWinnerSelected,

    homeViews,
    bookingClicks,

    // these can stay 0 if you aren’t tracking user_id yet
    usersAllTime: 0,
    usersToday: 0,
    usersWeek: 0,
    users30d: 0,
    returningUsers7d: 0,
    repeatBookers: 0,
    peakBookingHour: null,

    topCourses,
    topSearchedCourses,
    demandRank: [],

    roundsPlayed,
    roundsPlayed7d: 0,
    topPlayedCourses: [],
    topPlayedCourses30d: [],

    // alerts if you emit these event types
    alertsSent7d: byType.alert_sent || 0,
    alertsHits7d: byType.alert_hit || 0,
    alertsSentAllTime: byType.alert_sent || 0,
    alertsHitAllTime: byType.alert_hit || 0,
    avgTimeToHitMins: null,
    alertsByPlan: null,
    topAlertCourses: [],
  };
}

// shared handler for summary so we can serve both "/" and "/summary"
async function handleSummary(req, res) {
  const started = Date.now();

  try {
    const filters = {
      provider: String(req.query.provider || "").trim(),
      from: String(req.query.from || "").trim(),
      to: String(req.query.to || "").trim(),
    };

    console.log("📊 /api/analytics/summary start", filters);

    // ✅ FAST PATH: avoids slow analytics.js summary timing out
    const summary = await buildPgSummary(filters);

    console.log("📊 /api/analytics/summary done", Date.now() - started + "ms");

    return res.json({
      ok: true,
      ...summary,
      loadedMs: Date.now() - started,
    });
  } catch (err) {
    console.error("❌ /api/analytics/summary failed:", err);

    return res.status(500).json({
      ok: false,
      error: "analytics_summary_failed",
      detail: err?.message || String(err),
      loadedMs: Date.now() - started,
    });
  }
}
/**
 * GET /api/analytics
 */
router.get("/", handleSummary);

/**
 * GET /api/analytics/summary
 */
router.get("/summary", handleSummary);

/**
 * GET /api/analytics/events
 */
router.get("/events", (req, res) => {
  try {
    const limit = Number(req.query.limit) || 200;
    const events = typeof getAllEvents === "function" ? getAllEvents(limit) : [];
    return res.json({ events });
  } catch (err) {
    console.error("Error fetching analytics events", err);
    return res.status(500).json({ error: "Failed to fetch events" });
  }
});

/**
 * PUT /api/analytics/register-user
 * Body: { email }
 */
router.put("/register-user", (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({ error: "Missing email" });
    }
    if (typeof recordRegisteredUser === "function") {
      recordRegisteredUser(email);
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("Error recording registered user", err);
    return res.status(500).json({ error: "Failed to record user" });
  }
});

/**
 * ✅ DEBUG: check Stripe + DB plan for one email
 * GET /api/analytics/users/stripe-check?email=someone@gmail.com
 */
router.get("/users/stripe-check", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    if (!email) return res.status(400).json({ ok: false, error: "email is required" });

    const cols = await db.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='users';`
    );
    const hasPlan = new Set(cols.rows.map((r) => r.column_name)).has("plan");

        const dbRow = hasPlan
      ? await db.query(`SELECT id, email, plan FROM users WHERE LOWER(email) = $1 LIMIT 1;`, [email])
      : await db.query(`SELECT id, email FROM users WHERE LOWER(email) = $1 LIMIT 1;`, [email]);

    const subRow = await db.query(
      `
      SELECT
        email,
        plan,
        status,
        entitlement_active,
        cancel_at_period_end,
        current_period_end,
        updated_at
      FROM subscriber_status
      WHERE LOWER(email) = $1
      LIMIT 1
      `,
      [email]
    );

        const out = {
      ok: true,
      stripeEnabled: !!stripe,
      stripeKeyPresent: !!stripeKey,
      email,
      dbUser: dbRow.rows[0] || null,
      subscriberStatus: subRow.rows[0] || null,
      stripe: {
        customerFound: false,
        customerId: null,
        activeSubFound: false,
        priceId: null,
        mappedPlan: null,
      },
    };

    if (!stripe) return res.json(out);

    const custList = await stripe.customers.list({ email, limit: 1 });
    if (!custList.data.length) return res.json(out);

    const customer = custList.data[0];
    out.stripe.customerFound = true;
    out.stripe.customerId = customer.id;

    const subs = await stripe.subscriptions.list({
      customer: customer.id,
      status: "active",
      limit: 1,
      expand: ["data.items.data.price"],
    });

    if (!subs.data.length) return res.json(out);

    out.stripe.activeSubFound = true;

    const priceId = subs.data[0]?.items?.data?.[0]?.price?.id || null;
    out.stripe.priceId = priceId;
    out.stripe.mappedPlan = priceId ? PRICE_TO_PLAN[priceId] : null;

    return res.json(out);
  } catch (err) {
    console.error("stripe-check error:", err);
    return res.status(500).json({ ok: false, error: "internal error", detail: err.message });
  }
});

/**
 * GET /api/analytics/users
 * ✅ Robust: works even if your users table schema differs
 */
router.get("/users", async (req, res) => {
  const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 500));

  try {
    // ---- helpers ----
    const tableExists = async (name) => {
      const r = await db.query(`SELECT to_regclass($1::text) AS t;`, [name]);
      return !!r.rows[0]?.t;
    };

    const getCols = async (tableName) => {
      const r = await db.query(
        `
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
        `,
        [tableName]
      );
      return new Set((r.rows || []).map((x) => x.column_name));
    };

    // ---- must have users table ----
    const hasUsers = await tableExists("public.users");
    if (!hasUsers) {
      // Return 200 so frontend doesn't treat as "endpoint missing"
      return res.json({
        users: [],
        warning: "users_table_missing",
      });
    }

        const usersCols = await getCols("users");

    // Safe column picks
    const colId = usersCols.has("id") ? "u.id" : "NULL::int AS id";
    const colEmail = usersCols.has("email") ? "u.email" : "NULL::text AS email";
    
    const colDisplayName = usersCols.has("display_name")
  ? "COALESCE(u.display_name, '') AS display_name"
  : "''::text AS display_name";

const colFullName = usersCols.has("full_name")
  ? "COALESCE(u.full_name, '') AS full_name"
  : "''::text AS full_name";

const colGender = usersCols.has("gender")
  ? "COALESCE(u.gender, 'prefer_not_to_answer') AS gender"
  : "'prefer_not_to_answer'::text AS gender";

const colDob = usersCols.has("dob")
  ? "u.dob AS dob"
  : "NULL::date AS dob";

    // Signup profile fields
const colSignupAge = usersCols.has("age")
  ? "u.age"
  : "NULL::int";

const colSignupState = usersCols.has("state")
  ? "COALESCE(u.state, '')"
  : "''::text";

const colDeletionRequestedAt = usersCols.has("deletion_requested_at")
  ? "u.deletion_requested_at AS deletion_requested_at"
  : "NULL::timestamptz AS deletion_requested_at";

    const colCreatedAt = usersCols.has("created_at")
      ? "u.created_at"
      : "NULL::timestamptz AS created_at";

    const colLastSeen = usersCols.has("last_seen_at")
      ? "u.last_seen_at"
      : (usersCols.has("last_login") ? "u.last_login AS last_seen_at" : "NULL::timestamptz AS last_seen_at");

    // Optional join to preferences (if table exists)
    const hasPrefs = await tableExists("public.user_preferences");

        const hasSubscriberStatus = await tableExists("public.subscriber_status");

    let sql = "";
    if (hasPrefs) {
      const prefsCols = await getCols("user_preferences");

      const colHomeState =
  prefsCols.has("home_state")
    ? `COALESCE(
         NULLIF(${colSignupState}, ''),
         NULLIF(p.home_state, ''),
         ''
       ) AS home_state`
    : `${colSignupState} AS home_state`;

const colFavs =
  prefsCols.has("favourites")
    ? "COALESCE(p.favourites, '[]'::jsonb) AS favourites"
    : "'[]'::jsonb AS favourites";

const colAlertDays =
  prefsCols.has("preferred_days")
    ? "COALESCE(array_to_json(p.preferred_days)::jsonb, '[]'::jsonb) AS alert_days"
    : "'[]'::jsonb AS alert_days";

const colAlertTimeRange =
  prefsCols.has("preferred_earliest") && prefsCols.has("preferred_latest")
    ? "CASE WHEN p.preferred_earliest IS NOT NULL OR p.preferred_latest IS NOT NULL THEN COALESCE(p.preferred_earliest::text, '—') || '–' || COALESCE(p.preferred_latest::text, '—') ELSE '' END AS alert_time_range"
    : "''::text AS alert_time_range";

const colAlertHoles =
  prefsCols.has("preferred_holes")
    ? "COALESCE(p.preferred_holes::text, '') AS alert_holes"
    : "''::text AS alert_holes";

const colAlertPlayers =
  prefsCols.has("preferred_party_size")
    ? "COALESCE(p.preferred_party_size::text, '') AS alert_players"
    : "''::text AS alert_players";

const colHomeCourse =
  usersCols.has("home_course")
    ? "COALESCE(u.home_course, '') AS home_course"
    : "''::text AS home_course";

      if (hasSubscriberStatus) {
        sql = `
  SELECT
    ${colId},
    ${colEmail},
    ${colDisplayName},
${colFullName},
${colGender},
${colDob},
COALESCE(
  ${colSignupAge},
  CASE
    WHEN ${usersCols.has("dob") ? "u.dob" : "NULL::date"} IS NOT NULL
    THEN DATE_PART(
      'year',
      AGE(${usersCols.has("dob") ? "u.dob" : "NULL::date"})
    )::int
    ELSE NULL
  END
) AS age,
${colDeletionRequestedAt},
    CASE
  WHEN LOWER(COALESCE(ss.status, '')) IN ('active','trialing')
   AND UPPER(COALESCE(ss.plan, 'FREE')) IN ('BASIC','PRO')
   AND (
     ss.current_period_end IS NULL
     OR ss.current_period_end > NOW()
   )
  THEN UPPER(ss.plan)
  ELSE 'FREE'
END AS plan,
    ${colHomeState},
    ${colHomeCourse},
    ${colFavs},
    ${colAlertDays},
    ${colAlertTimeRange},
    ${colAlertHoles},
    ${colAlertPlayers},
    ${colCreatedAt},
    ${colLastSeen},
    ss.status AS subscription_status,
    ss.entitlement_active,
    ss.cancel_at_period_end,
    ss.current_period_end
  FROM users u
  LEFT JOIN user_preferences p
    ON LOWER(p.email) = LOWER(u.email)
  LEFT JOIN subscriber_status ss
    ON LOWER(ss.email) = LOWER(u.email)
  ORDER BY ${usersCols.has("created_at") ? "u.created_at" : "u.id"} DESC NULLS LAST
  LIMIT $1;
`;
      } else {
        sql = `
  SELECT
    ${colId},
    ${colEmail},
    ${colDisplayName},
${colFullName},
${colGender},
${colDob},
COALESCE(
  ${colSignupAge},
  CASE
    WHEN ${usersCols.has("dob") ? "u.dob" : "NULL::date"} IS NOT NULL
    THEN DATE_PART(
      'year',
      AGE(${usersCols.has("dob") ? "u.dob" : "NULL::date"})
    )::int
    ELSE NULL
  END
) AS age,
${colDeletionRequestedAt},
    'FREE'::text AS plan,
    ${colHomeState},
    ${colHomeCourse},
    ${colFavs},
    ${colAlertDays},
    ${colAlertTimeRange},
    ${colAlertHoles},
    ${colAlertPlayers},
    ${colCreatedAt},
    ${colLastSeen},
    NULL::text AS subscription_status,
    FALSE AS entitlement_active,
    FALSE AS cancel_at_period_end,
    NULL::timestamptz AS current_period_end
  FROM users u
  LEFT JOIN user_preferences p
    ON LOWER(p.email) = LOWER(u.email)
  ORDER BY ${usersCols.has("created_at") ? "u.created_at" : "u.id"} DESC NULLS LAST
  LIMIT $1;
`;
      }
    } else {
      const colHomeCourse =
        usersCols.has("home_course")
          ? "COALESCE(u.home_course, '') AS home_course"
          : "''::text AS home_course";

      if (hasSubscriberStatus) {
        sql = `
          SELECT
            ${colId},
            ${colEmail},
            ${colDisplayName},
${colFullName},
${colGender},
${colDob},
COALESCE(
  ${colSignupAge},
  CASE
    WHEN ${usersCols.has("dob") ? "u.dob" : "NULL::date"} IS NOT NULL
    THEN DATE_PART(
      'year',
      AGE(${usersCols.has("dob") ? "u.dob" : "NULL::date"})
    )::int
    ELSE NULL
  END
) AS age,
${colDeletionRequestedAt},
            CASE
  WHEN LOWER(COALESCE(ss.status, '')) IN ('active','trialing')
   AND UPPER(COALESCE(ss.plan, 'FREE')) IN ('BASIC','PRO')
   AND (
     ss.current_period_end IS NULL
     OR ss.current_period_end > NOW()
   )
  THEN UPPER(ss.plan)
  ELSE 'FREE'
END AS plan,
            ${colSignupState} AS home_state,
            ${colHomeCourse},
            '[]'::jsonb AS favourites,
            ${colCreatedAt},
            ${colLastSeen},
            ss.status AS subscription_status,
            ss.entitlement_active,
            ss.cancel_at_period_end,
            ss.current_period_end
          FROM users u
          LEFT JOIN subscriber_status ss
            ON LOWER(ss.email) = LOWER(u.email)
          ORDER BY ${usersCols.has("created_at") ? "u.created_at" : "u.id"} DESC NULLS LAST
          LIMIT $1;
        `;
      } else {
        sql = `
          SELECT
            ${colId},
            ${colEmail},
            ${colDisplayName},
${colFullName},
${colGender},
${colDob},
COALESCE(
  ${colSignupAge},
  CASE
    WHEN ${usersCols.has("dob") ? "u.dob" : "NULL::date"} IS NOT NULL
    THEN DATE_PART(
      'year',
      AGE(${usersCols.has("dob") ? "u.dob" : "NULL::date"})
    )::int
    ELSE NULL
  END
) AS age,
${colDeletionRequestedAt},
            'FREE'::text AS plan,
            ${colSignupState} AS home_state,
            ${colHomeCourse},
            '[]'::jsonb AS favourites,
            ${colCreatedAt},
            ${colLastSeen},
            NULL::text AS subscription_status,
            FALSE AS entitlement_active,
            FALSE AS cancel_at_period_end,
            NULL::timestamptz AS current_period_end
          FROM users u
          ORDER BY ${usersCols.has("created_at") ? "u.created_at" : "u.id"} DESC NULLS LAST
          LIMIT $1;
        `;
      }
    }

    const r = await db.query(sql, [limit]);
// -----------------------------------------------------
// ACCOUNT ACTIVITY TOTALS
//
// Adds:
// - tee_time_searches
// - booking_clicks
// - completed_rounds
//
// These are returned with each user so analytics.html
// can sort/filter the user table without making one
// /activity request per account.
// -----------------------------------------------------

const userIds = (r.rows || [])
  .map((u) => Number(u.id))
  .filter((id) => Number.isInteger(id) && id > 0);

let activityByUser = new Map();

if (userIds.length) {

  // ---------------------------------------------------
  // TEE-TIME SEARCHES
  //
  // type = 'search' means the golfer actually pressed
  // Search for tee times.
  //
  // search_course is NOT included because that is the
  // individual/background course scan activity.
  // ---------------------------------------------------
  const searchesRes = await db.query(
    `
    SELECT
      user_id::text AS user_id,
      COUNT(*)::int AS tee_time_searches
    FROM analytics
    WHERE
      user_id::text = ANY($1::text[])
      AND type = 'search'
    GROUP BY user_id::text;
    `,
    [userIds.map(String)]
  );

  for (const row of searchesRes.rows || []) {
    const id = Number(row.user_id);

    if (!activityByUser.has(id)) {
      activityByUser.set(id, {
        tee_time_searches: 0,
        booking_clicks: 0,
        completed_rounds: 0,
      });
    }

    activityByUser.get(id).tee_time_searches =
      Number(row.tee_time_searches || 0);
  }


  // ---------------------------------------------------
  // BOOKING CLICKS
  // ---------------------------------------------------
  const clicksRes = await db.query(
    `
    SELECT
      user_id::text AS user_id,
      COUNT(*)::int AS booking_clicks
    FROM analytics
    WHERE
      user_id::text = ANY($1::text[])
      AND type IN (
        'booking_click',
        'course_booking_click'
      )
    GROUP BY user_id::text;
    `,
    [userIds.map(String)]
  );

  for (const row of clicksRes.rows || []) {
    const id = Number(row.user_id);

    if (!activityByUser.has(id)) {
      activityByUser.set(id, {
        tee_time_searches: 0,
        booking_clicks: 0,
        completed_rounds: 0,
      });
    }

    activityByUser.get(id).booking_clicks =
      Number(row.booking_clicks || 0);
  }


  // ---------------------------------------------------
  // COMPLETED ROUNDS
  //
  // Same logic as /users/:id/activity:
  // - master rounds only
  // - owner = player 1
  // - shared players come from round_participants
  // - account must have a score for every hole
  // ---------------------------------------------------
  const roundsRes = await db.query(
    `
    WITH requested_users AS (
      SELECT UNNEST($1::int[]) AS user_id
    ),

    user_rounds AS (
      SELECT
        ru.user_id,
        r.id AS round_id,
        r.holes,

        CASE
          WHEN r.user_id = ru.user_id
            THEN 1
          ELSE rp.player_number
        END AS player_number

      FROM requested_users ru

      JOIN rounds r
        ON (
          r.user_id = ru.user_id
          OR EXISTS (
            SELECT 1
            FROM round_participants rp2
            WHERE
              rp2.round_id = r.id
              AND rp2.user_id = ru.user_id
          )
        )

      LEFT JOIN round_participants rp
        ON rp.round_id = r.id
        AND rp.user_id = ru.user_id

      WHERE
  r.linked_master_round_id IS NULL

  AND NOT EXISTS (
    SELECT 1
    FROM round_games game_guard
    WHERE game_guard.round_id = r.id
      AND game_guard.game_format <> 'stroke_play'
  )
),

    round_progress AS (
      SELECT
        ur.user_id,
        ur.round_id,
        ur.holes,
        ur.player_number,

        COUNT(
          CASE
            WHEN ur.player_number = 1
              AND (
                rh.strokes IS NOT NULL
                OR (
                  rh.strokes_by_player IS NOT NULL
                  AND rh.strokes_by_player ? '1'
                )
              )
            THEN 1

            WHEN ur.player_number <> 1
              AND rh.strokes_by_player IS NOT NULL
              AND rh.strokes_by_player
                ? ur.player_number::text
            THEN 1
          END
        )::int AS scored_holes

      FROM user_rounds ur

      LEFT JOIN round_holes rh
        ON rh.round_id = ur.round_id

      GROUP BY
        ur.user_id,
        ur.round_id,
        ur.holes,
        ur.player_number
    )

    SELECT
      user_id,
      COUNT(*)::int AS completed_rounds

    FROM round_progress

    WHERE
      player_number IS NOT NULL
      AND scored_holes >= holes

    GROUP BY user_id;
    `,
    [userIds]
  );

  for (const row of roundsRes.rows || []) {
    const id = Number(row.user_id);

    if (!activityByUser.has(id)) {
      activityByUser.set(id, {
        tee_time_searches: 0,
        booking_clicks: 0,
        completed_rounds: 0,
      });
    }

    activityByUser.get(id).completed_rounds =
      Number(row.completed_rounds || 0);
  }
}


const users = (r.rows || []).map((u) => {
  const activity =
    activityByUser.get(Number(u.id)) || {
      tee_time_searches: 0,
      booking_clicks: 0,
      completed_rounds: 0,
    };

  return {
    ...u,

    plan: titlePlan(u.plan),

    favourites_count:
      Array.isArray(u.favourites)
        ? u.favourites.length
        : 0,

    tee_time_searches:
      Number(activity.tee_time_searches || 0),

    booking_clicks:
      Number(activity.booking_clicks || 0),

    completed_rounds:
      Number(activity.completed_rounds || 0),
  };
});

return res.json({ users });
  } catch (err) {
    console.error("❌ /api/analytics/users error:", err);
    return res.json({
      users: [],
      error: "users_query_failed",
      detail: err?.message || String(err),
    });
  }
});

/**
 * GET /api/analytics/users/:id/activity
 *
 * Admin analytics detail for one TeeRadar account.
 *
 * Returns:
 * - completed rounds for this account
 * - total course booking clicks
 * - unique courses clicked
 * - click count by course
 *
 * Shared rounds:
 * - ONE master round exists in rounds
 * - round_participants links each TeeRadar account to that round
 * - linked/legacy child rounds are ignored
 *
 * Completed rounds use the same scoring logic as My Rounds.
 */
router.get("/users/:id/activity", async (req, res) => {
  try {
    const userId = Number(req.params.id);

    if (
      !Number.isInteger(userId) ||
      userId <= 0
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_id",
      });
    }

    // -------------------------------------------------
    // Make sure the account actually exists
    // -------------------------------------------------
    const userRes = await db.query(
      `
      SELECT
        id,
        email,
        display_name,
        full_name
      FROM users
      WHERE id = $1
      LIMIT 1;
      `,
      [userId]
    );

    if (!userRes.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "user_not_found",
      });
    }

    const user = userRes.rows[0];

    // -------------------------------------------------
    // COMPLETED ROUNDS
    //
    // Same principle as GET /api/rounds:
    //
    // Player 1:
    // - rh.strokes
    // - OR strokes_by_player['1']
    //
    // Player 2/3/4:
    // - strokes_by_player[player_number]
    //
    // A round is complete for THIS account when that
    // account has a score for every hole.
    // -------------------------------------------------
    const roundsRes = await db.query(
      `
      WITH user_rounds AS (
        SELECT
          r.id,
          r.course,
          r.layout,
          r.state,
          r.holes,
          r.created_at,

          CASE
            WHEN r.user_id = $1
              THEN 1
            ELSE rp.player_number
          END AS player_number

        FROM rounds r

        LEFT JOIN round_participants rp
          ON rp.round_id = r.id
          AND rp.user_id = $1

        WHERE
  r.linked_master_round_id IS NULL

  AND NOT EXISTS (
    SELECT 1
    FROM round_games game_guard
    WHERE game_guard.round_id = r.id
      AND game_guard.game_format <> 'stroke_play'
  )

  AND (
    r.user_id = $1
    OR rp.user_id = $1
  )
      ),

      round_progress AS (
        SELECT
          ur.id,
          ur.course,
          ur.layout,
          ur.state,
          ur.holes,
          ur.created_at,
          ur.player_number,

          COUNT(
            CASE
              WHEN ur.player_number = 1
                AND (
                  rh.strokes IS NOT NULL
                  OR (
                    rh.strokes_by_player IS NOT NULL
                    AND rh.strokes_by_player ? '1'
                  )
                )
              THEN 1

              WHEN ur.player_number <> 1
                AND rh.strokes_by_player IS NOT NULL
                AND rh.strokes_by_player
                  ? ur.player_number::text
              THEN 1
            END
          )::int AS scored_holes

        FROM user_rounds ur

        LEFT JOIN round_holes rh
          ON rh.round_id = ur.id

        GROUP BY
          ur.id,
          ur.course,
          ur.layout,
          ur.state,
          ur.holes,
          ur.created_at,
          ur.player_number
      )

      SELECT
        id,
        course,
        layout,
        state,
        holes,
        created_at,
        scored_holes

      FROM round_progress

      WHERE
        player_number IS NOT NULL
        AND scored_holes >= holes

      ORDER BY created_at DESC;
      `,
      [userId]
    );

    const completedRounds =
      roundsRes.rows || [];

    // -------------------------------------------------
    // COURSE BOOKING CLICKS
    //
    // Only actual click-out events count here.
    //
    // search_course is deliberately NOT included because
    // that means TeeRadar searched/scanned the course,
    // not that the golfer clicked it.
    // -------------------------------------------------
    const clicksRes = await db.query(
      `
      SELECT
        TRIM(course_name) AS course,
        COUNT(*)::int AS clicks,
        MAX(occurred_at) AS last_clicked_at

      FROM analytics

      WHERE
        user_id::text = $1::text

        AND type IN (
          'booking_click',
          'course_booking_click'
        )

        AND NULLIF(
          TRIM(COALESCE(course_name, '')),
          ''
        ) IS NOT NULL

      GROUP BY
        TRIM(course_name)

      ORDER BY
        clicks DESC,
        course ASC;
      `,
      [userId]
    );

    const coursesClicked =
      clicksRes.rows || [];

    const totalCourseClicks =
      coursesClicked.reduce(
        (total, row) =>
          total + Number(row.clicks || 0),
        0
      );

    const uniqueCoursesClicked =
      coursesClicked.length;

    // -------------------------------------------------
    // Response
    // -------------------------------------------------
    return res.json({
      ok: true,

      user: {
        id: user.id,
        email: user.email || "",
        display_name:
          user.display_name || "",
        full_name:
          user.full_name || "",
      },

      summary: {
        completed_rounds:
          completedRounds.length,

        total_course_clicks:
          totalCourseClicks,

        unique_courses_clicked:
          uniqueCoursesClicked,
      },

      completedRounds,

      coursesClicked,
    });
  } catch (err) {
    console.error(
      "GET /api/analytics/users/:id/activity error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error: "user_activity_query_failed",
      detail:
        err?.message || String(err),
    });
  }
});

/**
 * PATCH /api/analytics/users/:id
 * Body: { home_state?, home_course? }
 */
router.patch("/users/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const usersCols = await db.query(
      `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users'
      `
    );
    const usersColSet = new Set(usersCols.rows.map((r) => r.column_name));

    const userRes = await db.query(
      `
      SELECT id, email
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [id]
    );

    const user = userRes.rows?.[0];
    if (!user) {
      return res.status(404).json({ ok: false, error: "user_not_found" });
    }

    const email = String(user.email || "").trim().toLowerCase();

    const rawHomeState = req.body?.home_state;
    const rawHomeCourse = req.body?.home_course;

    const homeState =
      rawHomeState === undefined
        ? undefined
        : String(rawHomeState || "").trim().toUpperCase();

    const homeCourse =
      rawHomeCourse === undefined
        ? undefined
        : String(rawHomeCourse || "").trim();

    if (homeState !== undefined) {
      const validStates = new Set(["", "WA", "NT", "QLD", "SA", "TAS", "VIC", "NSW", "ACT"]);
      if (!validStates.has(homeState)) {
        return res.status(400).json({ ok: false, error: "invalid_home_state" });
      }
    }

    if (homeCourse !== undefined && homeCourse.length > 255) {
      return res.status(400).json({ ok: false, error: "home_course_too_long" });
    }

    // Update users table if columns exist
    if (usersColSet.has("home_course") || usersColSet.has("home_course_state")) {
      const updates = [];
      const params = [];
      let i = 1;

      if (homeCourse !== undefined && usersColSet.has("home_course")) {
        updates.push(`home_course = $${i++}`);
        params.push(homeCourse || null);
      }

      if (homeState !== undefined && usersColSet.has("home_course_state")) {
        updates.push(`home_course_state = $${i++}`);
        params.push(homeState || null);
      }

      if (updates.length) {
        params.push(id);
        await db.query(
          `
          UPDATE users
          SET ${updates.join(", ")}
          WHERE id = $${i}
          `,
          params
        );
      }
    }

    // Update user_preferences if that table exists
    const prefsExists = await db.query(`SELECT to_regclass('public.user_preferences') AS t;`);
    if (prefsExists.rows?.[0]?.t) {
      await db.query(
        `
        INSERT INTO user_preferences (email, home_state, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (email)
        DO UPDATE SET
          home_state = COALESCE($2, user_preferences.home_state),
          updated_at = NOW()
        `,
        [email, homeState === undefined ? null : homeState || null]
      );
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error("PATCH /api/analytics/users/:id error:", err);
    return res.status(500).json({ ok: false, error: "update_failed", detail: err.message });
  }
});
/**
 * DELETE /api/analytics/users/:id
 */
router.delete("/users/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const userRes = await db.query(
      `
      SELECT id, email
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [id]
    );

    const user = userRes.rows?.[0];
    if (!user) {
      return res.status(404).json({ ok: false, error: "user_not_found" });
    }

    const email = String(user.email || "").trim().toLowerCase();

    await db.query(`DELETE FROM user_preferences WHERE LOWER(email) = LOWER($1)`, [email]);
    await db.query(`DELETE FROM subscriber_status WHERE LOWER(email) = LOWER($1)`, [email]);
    await db.query(`DELETE FROM users WHERE id = $1`, [id]);

    return res.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/analytics/users/:id error:", err);
    return res.status(500).json({ ok: false, error: "delete_failed", detail: err.message });
  }
});

// ============================================================
// GOLFAPI USAGE ANALYTICS
// ============================================================

export async function handleGolfApiUsage(req, res) {
  try {
    res.set("Cache-Control", "no-store");

    const quotaEnabled =
      String(
        process.env.GOLF_API_MONTHLY_QUOTA_ENABLED || ""
      ).trim().toLowerCase() === "true";

    const automaticEnabled =
      quotaEnabled &&
      String(
        process.env.GOLF_API_AUTO_IMPORT_ENABLED || ""
      ).trim().toLowerCase() === "true";

    const budget =
      await getGolfApiMonthlyBudget();

    if (!budget) {
      return res.json({
        ok: true,
        quotaEnabled,
        automaticEnabled,
        budget: null,
        states: [],
        history: []
      });
    }

    const period = budget.billing_period_key;

    // --------------------------------------------------------
    // MONTHLY STATE ALLOWANCES
    // --------------------------------------------------------

    const stateResult = await db.query(`
      SELECT
        state,
        calls_used,
        courses_imported
      FROM golf_api_monthly_state_budget
      WHERE billing_period_start = $1
    `, [period]);

    const states = ["WA", "VIC", "NSW", "QLD"].map(
      state => {
        const row = stateResult.rows.find(
          item => item.state === state
        );

        const used = Number(row?.calls_used || 0);

        return {
          state,
          monthly_limit: 10,
          calls_used: used,
          calls_remaining: Math.max(0, 10 - used),
          courses_imported: Number(
            row?.courses_imported || 0
          )
        };
      }
    );

    // --------------------------------------------------------
    // RECENT IMPORT HISTORY
    // --------------------------------------------------------

    const historyResult = await db.query(`
      SELECT
        h.golfapi_course_id,
        h.state,
        h.status,
        h.attempts,
        h.updated_at,

        c.club_name,
        c.course_name,

        (h.last_error IS NOT NULL) AS has_error

      FROM golf_api_auto_import_history h

      LEFT JOIN golf_api_courses c
        ON c.golfapi_course_id = h.golfapi_course_id

      WHERE h.billing_period_start = $1

      ORDER BY h.updated_at DESC

      LIMIT 20
    `, [period]);

    // --------------------------------------------------------
    // CALCULATE ACTUAL AVAILABLE AUTOMATIC CALLS
    // --------------------------------------------------------

    const monthlyLimit =
      Number(budget.monthly_limit);

    const callsUsed =
      Number(budget.calls_used);

    const remaining =
      Number(budget.calls_remaining);

    const reserved =
      Number(budget.reserved_calls);

    const automaticCalls =
      Number(budget.automatic_calls);

    const manualCalls =
      Number(budget.manual_calls);

    const stateRemaining = states.reduce(
      (total, state) =>
        total + state.calls_remaining,
      0
    );

    const availableAutomatic =
      budget.renewal_pending
        ? 0
        : Math.max(
            0,
            Math.min(
              remaining - reserved,
              monthlyLimit - reserved - automaticCalls,
              stateRemaining
            )
          );

    return res.json({
      ok: true,

      quotaEnabled,
      automaticEnabled,

      budget: {
        billing_period_start:
          budget.billing_period_start,

        billing_period_end:
          budget.billing_period_end,

        monthly_limit: monthlyLimit,

        calls_used: callsUsed,

        calls_remaining: remaining,

        reserved_calls: reserved,

        protected_calls: Math.min(
          reserved,
          remaining
        ),

        automatic_calls: automaticCalls,

        automatic_limit:
          monthlyLimit - reserved,

        manual_calls: manualCalls,

        previously_used_calls: Math.max(
          0,
          callsUsed - automaticCalls - manualCalls
        ),

        available_automatic_calls:
          availableAutomatic,

        provider_remaining:
          budget.provider_remaining,

        renewal_pending:
          budget.renewal_pending,

        renewal_probe_ready:
          budget.renewal_probe_ready,

        renewal_probe_started_at:
          budget.renewal_probe_started_at,

        renewal_verified_at:
          budget.renewal_verified_at,

        updated_at:
          budget.updated_at
      },

      states,

      history: historyResult.rows,

      courses_imported: states.reduce(
        (total, state) =>
          total + state.courses_imported,
        0
      )
    });

  } catch (err) {
    console.error(
      "GolfAPI analytics error:",
      err.message
    );

    return res.status(500).json({
      ok: false,
      error: "GolfAPI analytics unavailable"
    });
  }
}

export default router;
