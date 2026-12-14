// backend/pushRoutes.js
import express from "express";
import crypto from "node:crypto";
import { verifySessionToken } from "./sessionControl.js";
import webpush from "web-push";
import admin from "firebase-admin";
import db from "./db.js";

const router = express.Router();

// =========================
// FIREBASE ADMIN
// =========================
if (!admin.apps.length) {
  try {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: String(
          process.env.FIREBASE_PRIVATE_KEY || ""
        ).replace(/\\n/g, "\n"),
      }),
    });

    console.log("✅ Firebase Admin initialised");
  } catch (err) {
    console.error("❌ Firebase Admin init failed:", err);
  }
}

const VAPID_PUBLIC_KEY = String(process.env.VAPID_PUBLIC_KEY || "").trim();
const VAPID_PRIVATE_KEY = String(process.env.VAPID_PRIVATE_KEY || "").trim();
const VAPID_SUBJECT = String(
  process.env.VAPID_SUBJECT || "mailto:teeradar.help@gmail.com"
).trim();

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    VAPID_SUBJECT,
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY
  );
} else {
  console.warn("⚠️ Push notifications not configured: missing VAPID keys");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}
async function ensureNotificationInboxTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS user_notifications (
      id BIGSERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'GENERAL',
      url TEXT NOT NULL DEFAULT '/index.html',
      meta JSONB NOT NULL DEFAULT '{}'::jsonb,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS user_notifications_email_created_idx
    ON user_notifications (LOWER(email), created_at DESC);
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS user_notifications_unread_idx
    ON user_notifications (LOWER(email), read_at);
  `);
}

ensureNotificationInboxTable()
  .then(() => console.log("✅ user_notifications table ready"))
  .catch((err) => console.warn("⚠️ user_notifications table failed:", err?.message || err));

async function saveNotificationForEmail(email, payload = {}) {
  const targetEmail = normalizeEmail(email);
  if (!targetEmail) return null;

  const title = String(payload.title || "TeeRadar");
  const body = String(payload.body || "You have a new notification.");
  const type = String(payload.type || "GENERAL");
  const url = String(payload.url || "/index.html");
  const meta = payload.meta || {};

  const existing = await db.query(
  `
  SELECT id
  FROM user_notifications
  WHERE LOWER(email) = LOWER($1)
    AND title = $2
    AND body = $3
    AND type = $4
    AND created_at > now() - interval '2 minutes'
  ORDER BY created_at DESC
  LIMIT 1
  `,
  [targetEmail, title, body, type]
);

if (existing.rows.length) {
  return existing.rows[0].id;
}
  
  const { rows } = await db.query(
    `
    INSERT INTO user_notifications (
      email,
      title,
      body,
      type,
      url,
      meta
    )
    VALUES ($1,$2,$3,$4,$5,$6::jsonb)
    RETURNING id
    `,
    [
      targetEmail,
      title,
      body,
      type,
      url,
      JSON.stringify(meta)
    ]
  );

  return rows?.[0]?.id || null;
}

export async function sendPushToEmail(email, payload = {}) {
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return { sent: 0, removed: 0 };

  const targetEmail = normalizeEmail(email);
  if (!targetEmail) return { sent: 0, removed: 0 };

  const { rows } = await db.query(
    `
    SELECT endpoint, p256dh, auth
    FROM push_subscriptions
    WHERE LOWER(email) = LOWER($1)
    ORDER BY updated_at DESC
    `,
    [targetEmail]
  );

  let sent = 0;
  let removed = 0;

  for (const row of rows || []) {
    const subscription = {
      endpoint: row.endpoint,
      keys: {
        p256dh: row.p256dh,
        auth: row.auth,
      },
    };

    try {
      await webpush.sendNotification(
  subscription,
  JSON.stringify({
    title: payload.title || "TeeRadar",
    body: payload.body || "You have a new notification.",
    url: payload.url || "/index.html",
    type: payload.type || "GENERAL",
    meta: payload.meta || {},
  })
);
      sent++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await db.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [row.endpoint]);
        removed++;
      } else {
        console.warn("push send failed:", err?.message || err);
      }
    }
  }

  return { sent, removed };
}

router.get("/public-key", (req, res) => {
  if (!VAPID_PUBLIC_KEY) {
    return res.status(500).json({
      ok: false,
      error: "vapid_public_key_missing",
    });
  }

  res.json({
    ok: true,
    publicKey: VAPID_PUBLIC_KEY,
  });
});

router.post("/subscribe", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const subscription = req.body?.subscription;

    if (!email) {
      return res.status(400).json({ ok: false, error: "email_required" });
    }

    if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
      return res.status(400).json({ ok: false, error: "invalid_subscription" });
    }

    await db.query(
      `
      INSERT INTO push_subscriptions (
        email,
        endpoint,
        p256dh,
        auth,
        user_agent,
        updated_at
      )
      VALUES ($1,$2,$3,$4,$5,now())
      ON CONFLICT (endpoint)
      DO UPDATE SET
        email = EXCLUDED.email,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent,
        updated_at = now()
      `,
      [
        email,
        subscription.endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
        String(req.headers["user-agent"] || ""),
      ]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error("push subscribe error:", err);
    res.status(500).json({ ok: false, error: "push_subscribe_failed" });
  }
});

router.post("/unsubscribe", async (req, res) => {
  try {
    const endpoint = String(req.body?.endpoint || "").trim();

    if (!endpoint) {
      return res.status(400).json({ ok: false, error: "endpoint_required" });
    }

    await db.query(
      `
      DELETE FROM push_subscriptions
      WHERE endpoint = $1
      `,
      [endpoint]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error("push unsubscribe error:", err);
    res.status(500).json({ ok: false, error: "push_unsubscribe_failed" });
  }
});

// =========================
// MOBILE PUSH TOKEN REGISTER
// =========================
router.post("/register", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const token = String(req.body?.token || "").trim();
    const platform = String(req.body?.platform || "").trim();

    if (!email) {
      return res.status(400).json({
        ok: false,
        error: "email_required",
      });
    }

    if (!token) {
      return res.status(400).json({
        ok: false,
        error: "token_required",
      });
    }

     await db.query(
      `
      INSERT INTO mobile_push_tokens (
        email,
        token,
        platform,
        updated_at
      )
      VALUES ($1,$2,$3,now())
      ON CONFLICT (token)
      DO UPDATE SET
        email = EXCLUDED.email,
        platform = EXCLUDED.platform,
        updated_at = now()
      `,
      [
        email,
        token,
        platform
      ]
    );

    console.log("✅ mobile push token registered", {
      email,
      platform,
      tokenPreview: token.slice(0, 12) + "..."
    });

    res.json({ ok: true });
  } catch (err) {
    console.error("mobile push register error:", err);

    res.status(500).json({
      ok: false,
      error: "mobile_push_register_failed",
    });
  }
});

router.post("/test", async (req, res) => {
  try {
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
      return res.status(500).json({ ok: false, error: "push_not_configured" });
    }

    const email = normalizeEmail(req.body?.email);

    if (!email) {
      return res.status(400).json({ ok: false, error: "email_required" });
    }

    const { rows } = await db.query(
      `
      SELECT endpoint, p256dh, auth
      FROM push_subscriptions
      WHERE LOWER(email) = LOWER($1)
      ORDER BY updated_at DESC
      `,
      [email]
    );

    let sent = 0;
    let removed = 0;

    for (const row of rows || []) {
      const subscription = {
        endpoint: row.endpoint,
        keys: {
          p256dh: row.p256dh,
          auth: row.auth,
        },
      };

      try {
        await webpush.sendNotification(
          subscription,
          JSON.stringify({
            title: "TeeRadar",
            body: "Push notifications are working.",
            url: "/index.html",
          })
        );
        sent++;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await db.query(
            `DELETE FROM push_subscriptions WHERE endpoint = $1`,
            [row.endpoint]
          );
          removed++;
        } else {
          console.warn("push test send failed:", err?.message || err);
        }
      }
    }

    res.json({ ok: true, sent, removed });
  } catch (err) {
    console.error("push test error:", err);
    res.status(500).json({ ok: false, error: "push_test_failed" });
  }
});
// =========================
// FIREBASE MOBILE PUSH
// =========================
export async function sendMobilePushToEmail(email, payload = {}) {
  const targetEmail = normalizeEmail(email);

  if (!targetEmail) {
    return { sent: 0, removed: 0 };
  }
    const notificationId = await saveNotificationForEmail(targetEmail, payload);

  const { rows } = await db.query(
    `
    SELECT token
    FROM mobile_push_tokens
    WHERE LOWER(email) = LOWER($1)
    ORDER BY updated_at DESC
    `,
    [targetEmail]
  );

  let sent = 0;
  let removed = 0;

  for (const row of rows || []) {
    try {
      await admin.messaging().send({
        token: row.token,

        notification: {
          title: String(payload.title || "TeeRadar"),
          body: String(payload.body || "You have a new notification."),
        },

                data: {
  url: String(
    payload.type === "TEE_TIME_ALERT" && notificationId
      ? `/alert-results.html?notificationId=${notificationId}`
      : payload.url || "/index.html"
  ),

  type: String(payload.type || "GENERAL"),

  notificationId: String(notificationId || ""),

  roundId: String(
    payload.roundId ||
    payload.round_id ||
    payload.meta?.roundId ||
    payload.meta?.round_id ||
    ""
  ),

  friendUserId: String(
    payload.friendUserId ||
    payload.friend_user_id ||
    payload.meta?.friendUserId ||
    payload.meta?.friend_user_id ||
    ""
  ),

  upcomingId: String(
    payload.upcomingId ||
    payload.upcoming_id ||
    payload.meta?.upcomingId ||
    payload.meta?.upcoming_id ||
    ""
  ),
},
      });

      sent++;
    } catch (err) {
      const msg = err?.message || String(err);
      console.warn("firebase push failed:", msg);

      if (
        msg.includes("not a valid FCM registration token") ||
        msg.includes("registration-token-not-registered") ||
        msg.includes("Requested entity was not found")
      ) {
        await db.query(
          `DELETE FROM mobile_push_tokens WHERE token = $1`,
          [row.token]
        );
        removed++;
      }
    }
  }

  return { sent, removed };
}

// =========================
// TEST MOBILE PUSH
// =========================
router.post("/mobile-test", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);

    if (!email) {
      return res.status(400).json({
        ok: false,
        error: "email_required"
      });
    }

    const { rows } = await db.query(
      `
      SELECT token
      FROM mobile_push_tokens
      WHERE LOWER(email) = LOWER($1)
      ORDER BY updated_at DESC
      `,
      [email]
    );

    let sent = 0;
    const errors = [];

    for (const row of rows || []) {
      try {
        await admin.messaging().send({
          token: row.token,
          notification: {
            title: "TeeRadar",
            body: "iPhone push notifications are now working 🎉"
          },
          data: {
            url: "/index.html",
            type: "TEST"
          }
        });

        sent++;
            } catch (err) {
        const msg = err?.message || String(err);
        errors.push(msg);
        console.warn("mobile test push send failed:", msg);

        if (
          msg.includes("not a valid FCM registration token") ||
          msg.includes("registration-token-not-registered")
        ) {
          await db.query(
            `DELETE FROM mobile_push_tokens WHERE token = $1`,
            [row.token]
          );
        }
      }
    }

    res.json({
      ok: true,
      found: rows.length,
      sent,
      errors
    });
  } catch (err) {
    console.error("mobile test push error:", err);

    res.status(500).json({
      ok: false,
      error: "mobile_test_push_failed",
      detail: err.message
    });
  }
});
// =========================
// DEBUG MOBILE PUSH TOKENS
// =========================
router.get("/mobile-debug", async (req, res) => {
  try {
    const email = normalizeEmail(req.query?.email);

    const { rows } = await db.query(
      `
      SELECT email, platform, updated_at, LEFT(token, 16) AS token_preview
      FROM mobile_push_tokens
      WHERE ($1 = '' OR LOWER(email) = LOWER($1))
      ORDER BY updated_at DESC
      LIMIT 20
      `,
      [email]
    );

    res.json({
      ok: true,
      count: rows.length,
      rows
    });
  } catch (err) {
    console.error("mobile push debug error:", err);
    res.status(500).json({ ok: false, error: "mobile_push_debug_failed" });
  }
});
// =========================
// NOTIFICATION INBOX
// =========================
router.get("/notifications", async (req, res) => {
  try {
    const email = normalizeEmail(req.query?.email);

    if (!email) {
      return res.status(400).json({
        ok: false,
        error: "email_required"
      });
    }

    const { rows } = await db.query(
      `
      SELECT
        id,
        title,
        body,
        type,
        url,
        meta,
        read_at,
        created_at
      FROM user_notifications
      WHERE LOWER(email) = LOWER($1)
      ORDER BY created_at DESC
      LIMIT 50
      `,
      [email]
    );

    const unreadResult = await db.query(
      `
      SELECT COUNT(*)::int AS unread
      FROM user_notifications
      WHERE LOWER(email) = LOWER($1)
        AND read_at IS NULL
      `,
      [email]
    );

    res.json({
      ok: true,
      unread: Number(unreadResult.rows?.[0]?.unread || 0),
      notifications: rows || []
    });
  } catch (err) {
    console.error("notifications list error:", err);
    res.status(500).json({ ok: false, error: "notifications_failed" });
  }
});

router.get("/notifications/:id", async (req, res) => {
  try {
    const email = normalizeEmail(req.query?.email);
    const id = Number(req.params.id || 0);

    if (!email) {
      return res.status(400).json({ ok: false, error: "email_required" });
    }

    if (!id) {
      return res.status(400).json({ ok: false, error: "id_required" });
    }

    const { rows } = await db.query(
      `
      SELECT
        id,
        title,
        body,
        type,
        url,
        meta,
        read_at,
        created_at
      FROM user_notifications
      WHERE id = $1
        AND LOWER(email) = LOWER($2)
      LIMIT 1
      `,
      [id, email]
    );

    if (!rows.length) {
      return res.status(404).json({ ok: false, error: "notification_not_found" });
    }

    await db.query(
      `
      UPDATE user_notifications
      SET read_at = COALESCE(read_at, now())
      WHERE id = $1
        AND LOWER(email) = LOWER($2)
      `,
      [id, email]
    );

    res.json({
      ok: true,
      notification: rows[0]
    });
  } catch (err) {
    console.error("notification detail error:", err);
    res.status(500).json({ ok: false, error: "notification_detail_failed" });
  }
});

router.post("/notifications/read", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const id = Number(req.body?.id || 0);

    if (!email) {
      return res.status(400).json({ ok: false, error: "email_required" });
    }

    if (!id) {
      return res.status(400).json({ ok: false, error: "id_required" });
    }

    await db.query(
      `
      UPDATE user_notifications
      SET read_at = COALESCE(read_at, now())
      WHERE id = $1
        AND LOWER(email) = LOWER($2)
      `,
      [id, email]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error("notification read error:", err);
    res.status(500).json({ ok: false, error: "notification_read_failed" });
  }
});

router.post("/notifications/read-all", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);

    if (!email) {
      return res.status(400).json({ ok: false, error: "email_required" });
    }

    await db.query(
      `
      UPDATE user_notifications
      SET read_at = COALESCE(read_at, now())
      WHERE LOWER(email) = LOWER($1)
        AND read_at IS NULL
      `,
      [email]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error("notifications read-all error:", err);
    res.status(500).json({ ok: false, error: "notifications_read_all_failed" });
  }
});
// ============================================================
// ADMIN ACTION SECURITY
// ============================================================

async function requireSecureAdmin(req, res, next) {
  const adminEmail = String(
    process.env.ADMIN_EMAIL || ""
  ).trim().toLowerCase();

  const actionSecret = String(
    process.env.ADMIN_ACTION_SECRET || ""
  ).trim();

  const jwtSecret =
    process.env.JWT_SECRET ||
    process.env.AUTH_JWT_SECRET ||
    process.env.AUTH_SECRET ||
    "";

  if (!adminEmail || !actionSecret || !jwtSecret) {
    return res.status(503).json({
      ok: false,
      error: "admin_not_configured"
    });
  }

  try {
    const authorization = String(
      req.headers.authorization || ""
    );

    if (!authorization.startsWith("Bearer ")) {
      return res.status(401).json({
        ok: false,
        error: "authentication_required"
      });
    }

    const decoded = await verifySessionToken(
  authorization.slice(7)
);

    if (
      normalizeEmail(decoded.email) !== adminEmail
    ) {
      return res.status(403).json({
        ok: false,
        error: "admin_required"
      });
    }

    const provided = String(
      req.headers["x-admin-action-secret"] || ""
    );

    const expectedHash = crypto
      .createHash("sha256")
      .update(actionSecret)
      .digest();

    const providedHash = crypto
      .createHash("sha256")
      .update(provided)
      .digest();

    if (!crypto.timingSafeEqual(
      expectedHash,
      providedHash
    )) {
      return res.status(403).json({
        ok: false,
        error: "invalid_admin_secret"
      });
    }

    req.adminEmail = adminEmail;
req.adminSessionVersion = String(
  decoded.sessionVersion ?? "1"
);

next();

  } catch (err) {
  if (err.code === "SESSION_REVOKED") {
    return res.status(401).json({
      ok: false,
      error: "Session revoked",
      code: "SESSION_REVOKED"
    });
  }

  if (
    err.name === "JsonWebTokenError" ||
    err.name === "TokenExpiredError" ||
    err.name === "NotBeforeError"
  ) {
    return res.status(401).json({
      ok: false,
      error: "invalid_session"
    });
  }

  console.error("Admin session validation failed:", err.message);

  return res.status(503).json({
    ok: false,
    error: "session_validation_unavailable"
  });
}
}

// ============================================================
// ADMIN NOTIFICATION RECIPIENT COUNT
// ============================================================

router.get(
  "/admin/recipients",
  requireSecureAdmin,
  async (req, res) => {
    try {
      const { rows } = await db.query(`
        SELECT
          COUNT(DISTINCT LOWER(email))::int AS users,
          COUNT(DISTINCT token)::int AS devices
        FROM mobile_push_tokens
        WHERE token IS NOT NULL
          AND TRIM(token) <> ''
      `);

      res.json({
        ok: true,
        users: rows[0].users,
        devices: rows[0].devices
      });

    } catch (err) {
      console.error("Admin recipients error:", err);

      res.status(500).json({
        ok: false,
        error: "recipient_count_failed"
      });
    }
  }
);

// ============================================================
// ADMIN SEND NOTIFICATION
// ============================================================

let adminNotificationSending = false;

router.post(
  "/admin/broadcast",
  requireSecureAdmin,
  async (req, res) => {

    const title = String(
      req.body?.title || ""
    ).trim();

    const body = String(
      req.body?.body || ""
    ).trim();

    const mode = req.body?.mode;

    if (
      !title ||
      !body ||
      title.length > 80 ||
      body.length > 250
    ) {
      return res.status(400).json({
        ok: false,
        error: "invalid_notification"
      });
    }

    if (!["test", "all"].includes(mode)) {
      return res.status(400).json({
        ok: false,
        error: "invalid_send_mode"
      });
    }

    if (
      mode === "all" &&
      req.body?.confirm !== true
    ) {
      return res.status(400).json({
        ok: false,
        error: "confirmation_required"
      });
    }

    if (!admin.apps.length) {
      return res.status(503).json({
        ok: false,
        error: "firebase_not_configured"
      });
    }

    if (adminNotificationSending) {
      return res.status(409).json({
        ok: false,
        error: "notification_already_sending"
      });
    }

    adminNotificationSending = true;

    try {
      const { rows } = await db.query(`
        SELECT DISTINCT LOWER(TRIM(email)) AS email
        FROM mobile_push_tokens
        WHERE email IS NOT NULL
          AND TRIM(email) <> ''
          AND token IS NOT NULL
          AND TRIM(token) <> ''
          AND (
            $1 = 'all'
            OR LOWER(TRIM(email)) = $2
          )
      `, [mode, req.adminEmail]);

      let sent = 0;
      let removed = 0;
      let failedUsers = 0;

      for (const row of rows) {
        try {
          const result = await sendMobilePushToEmail(
            row.email,
            {
              title,
              body,
              type: "GENERAL",
              url: "/index.html"
            }
          );

          sent += Number(result.sent || 0);
          removed += Number(result.removed || 0);

          if (!result.sent) failedUsers++;

        } catch (err) {
          failedUsers++;
          console.error(
            "Admin notification recipient failed:",
            err?.message
          );
        }
      }

      console.log("Admin notification completed", {
        mode,
        recipients: rows.length,
        sent,
        removed,
        failedUsers
      });

      res.json({
        ok: true,
        mode,
        recipients: rows.length,
        sent,
        removed,
        failedUsers
      });

    } catch (err) {
      console.error("Admin broadcast error:", err);

      res.status(500).json({
        ok: false,
        error: "broadcast_failed"
      });

    } finally {
      adminNotificationSending = false;
    }
  }
);
// ============================================================
// ADMIN - FORCE LOGOUT ALL USERS
// ============================================================

router.post(
  "/admin/logout-all",
  requireSecureAdmin,
  async (req, res) => {

    if (req.body?.confirm !== "LOG OUT ALL USERS") {
      return res.status(400).json({
        ok: false,
        error: "confirmation_required"
      });
    }

    let client;

    try {
      client = await db.connect();

      await client.query("BEGIN");

      // Prevent concurrent login and refresh operations
      // from creating sessions during global logout.
      const control = await client.query(`
        SELECT session_version
        FROM auth_session_control
        WHERE id = 1
        FOR UPDATE
      `);

      if (control.rowCount !== 1) {
        throw new Error("Session control unavailable");
      }

      const currentVersion = String(
        control.rows[0].session_version
      );

      if (currentVersion !== req.adminSessionVersion) {
        await client.query("ROLLBACK");

        return res.status(401).json({
          ok: false,
          error: "Session revoked",
          code: "SESSION_REVOKED"
        });
      }

      // Invalidate existing access tokens.
      const updated = await client.query(`
        UPDATE auth_session_control
        SET
          session_version = session_version + 1,
          updated_at = NOW(),
          last_forced_logout_at = NOW(),
          last_forced_logout_by = $1
        WHERE id = 1
        RETURNING
          session_version,
          last_forced_logout_at
      `, [req.adminEmail]);

      // Revoke existing refresh sessions.
      const revoked = await client.query(`
        UPDATE auth_refresh_tokens
        SET revoked_at = NOW()
        WHERE revoked_at IS NULL
      `);

      await client.query("COMMIT");

      console.log("Global logout completed", {
        administrator: req.adminEmail,
        sessionVersion:
          updated.rows[0].session_version,
        refreshSessionsRevoked:
          revoked.rowCount
      });

      return res.json({
        ok: true,
        sessionVersion:
          updated.rows[0].session_version,
        refreshSessionsRevoked:
          revoked.rowCount,
        forcedLogoutAt:
          updated.rows[0].last_forced_logout_at
      });

    } catch (error) {

      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch {}
      }

      console.error(
        "Global logout failed:",
        error?.message
      );

      return res.status(500).json({
        ok: false,
        error: "global_logout_failed"
      });

    } finally {
      if (client) {
        client.release();
      }
    }
  }
);
export default router;
