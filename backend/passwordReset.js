import express from "express";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { BlockList, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Resend } from "resend";
import db from "./db.js";

const secret = process.env.PASSWORD_RESET_SECRET || "";
const apiKey = process.env.RESEND_API_KEY || "";
const resend = apiKey ? new Resend(apiKey) : null;
const from = "TeeRadar <no-reply@teeradar.com.au>";

const requestMessage =
  "If an account exists for this email, a verification code will be sent.";

/* =========================================================
   SECURITY HELPERS
   ========================================================= */

function digest(...parts) {
  return crypto
    .createHmac("sha256", Buffer.from(secret, "hex"))
    .update(JSON.stringify(parts))
    .digest("hex");
}

function normaliseEmail(value) {
  if (typeof value !== "string") return "";

  const email = value.trim().toLowerCase();

  return email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : "";
}

function equalHashes(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string"
  ) {
    return false;
  }

  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");

  return (
    x.length === 32 &&
    y.length === 32 &&
    crypto.timingSafeEqual(x, y)
  );
}

async function transaction(work) {
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const result = await work(client);

    await client.query("COMMIT");

    return result;

  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;

  } finally {
    client.release();
  }
}

/* =========================================================
   PERSISTENT RATE LIMITING
   ========================================================= */

async function consumeLimit(
  scope,
  value,
  max,
  cooldown = 0
) {
  const result = await db.query(
    `
      INSERT INTO auth_password_reset_limits (
        scope,
        identifier_hash,
        window_started_at,
        request_count,
        last_request_at
      )

      VALUES ($1, $2, NOW(), 1, NOW())

      ON CONFLICT (scope, identifier_hash)
      DO UPDATE SET

        request_count = CASE
          WHEN auth_password_reset_limits.window_started_at
            <= NOW() - INTERVAL '1 hour'
          THEN 1
          ELSE auth_password_reset_limits.request_count + 1
        END,

        window_started_at = CASE
          WHEN auth_password_reset_limits.window_started_at
            <= NOW() - INTERVAL '1 hour'
          THEN NOW()
          ELSE auth_password_reset_limits.window_started_at
        END,

        last_request_at = NOW()

      WHERE (
        auth_password_reset_limits.window_started_at
          <= NOW() - INTERVAL '1 hour'

        OR auth_password_reset_limits.request_count < $3
      )

      AND (
        auth_password_reset_limits.last_request_at IS NULL

        OR auth_password_reset_limits.last_request_at
          <= NOW() - ($4::integer * INTERVAL '1 second')
      )

      RETURNING request_count
    `,
    [
      scope,
      digest("limit", scope, value),
      max,
      cooldown
    ]
  );

  return result.rowCount === 1;
}

function ipOf(req) {
  const selectedIP = String(
    req.ip ||
    req.socket?.remoteAddress ||
    "unknown"
  );

  // TEMPORARY PROXY DIAGNOSTIC

  const diagnosticEmail =
    "teeradar-proxy-diagnostic@example.invalid";

  const reference =
    req.body?.proxyReference;

  const proof =
    req.body?.proxyProof;

  if (
    req.body?.email === diagnosticEmail &&
    typeof reference === "string" &&
    reference.length <= 64 &&
    typeof proof === "string" &&
    /^[a-f0-9]{64}$/.test(proof) &&
    equalHashes(
      proof,
      digest(
        "proxy-diagnostic",
        diagnosticEmail,
        reference
      )
    )
  ) {

    const normalise = value =>
      String(value || "")
        .trim()
        .toLowerCase()
        .replace(/^::ffff:/, "");

    const forwarded = String(
      req.headers["x-forwarded-for"] || ""
    )
      .split(",")
      .map(normalise)
      .filter(Boolean);

    const cloudflareIP = normalise(
      req.headers["cf-connecting-ip"]
    );

    const selected = normalise(selectedIP);
    const expected = normalise(reference);

    const details = {
      forwardedCount: forwarded.length,

      cloudflareHeaderPresent:
        !!cloudflareIP,

      selectedMatchesReference:
        selected === expected,

      cloudflareMatchesReference:
        cloudflareIP === expected,

      selectedMatchesCloudflare:
        selected === cloudflareIP,

      selectedMatchesFirstForwarded:
        selected === forwarded[0],

      selectedMatchesLastForwarded:
        selected === forwarded.at(-1),

      referenceForwardedPositions:
        forwarded
          .map((ip, index) =>
            ip === expected ? index + 1 : null
          )
          .filter(position => position !== null),

      selectedMatchesSocket:
        selected === normalise(
          req.socket?.remoteAddress
        )
    };

    req.res?.setHeader(
      "X-TeeRadar-Proxy-Diagnostic",
      JSON.stringify(details)
    );
  }

  return selectedIP;
}

async function uniformDelay(startedAt) {
  await delay(
    Math.max(0, 400 - (Date.now() - startedAt))
  );
}

/* =========================================================
   EMAIL DELIVERY
   ========================================================= */

async function sendEmail(to, subject, html) {
  try {
    const result = await resend.emails.send({
      from,
      to: [to],
      subject,
      html
    });

    if (result.error) {
      throw new Error("Email provider rejected message");
    }

  } catch {
    console.error(
      "TeeRadar security email delivery failed"
    );
  }
}

/* =========================================================
   ERROR RESPONSES
   ========================================================= */

function invalidCode(res) {
  return res.status(400).json({
    ok: false,
    code: "INVALID_VERIFICATION_CODE",
    error:
      "The verification code is invalid or expired. Request a new code if necessary."
  });
}

function invalidReset(res) {
  return res.status(400).json({
    ok: false,
    code: "RESET_AUTHORIZATION_REQUIRED",
    error:
      "Please verify your email before resetting your password."
  });
}

function limited(res) {
  return res.status(429).json({
    ok: false,
    code: "RATE_LIMITED",
    error: "Too many requests. Please try again later."
  });
}

/* =========================================================
   PASSWORD RESET ROUTER
   ========================================================= */

export function createPasswordResetRouter(
  validateNewPassword
) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  function safe(handler) {
    return async (req, res) => {
      try {
        if (
          !/^[a-f0-9]{64}$/i.test(secret) ||
          !resend
        ) {
          return res.status(503).json({
            ok: false,
            error:
              "Password recovery is temporarily unavailable."
          });
        }

        await handler(req, res);

      } catch {
        console.error(
          "TeeRadar password recovery operation failed"
        );

        if (!res.headersSent) {
          res.status(503).json({
            ok: false,
            error:
              "Password recovery is temporarily unavailable."
          });
        }
      }
    };
  }

  /* =======================================================
     STEP 1 — REQUEST VERIFICATION CODE
     ======================================================= */

  router.post("/request", safe(async (req, res) => {
    const startedAt = Date.now();

    const email = normaliseEmail(
      req.body?.email
    );

    if (!email) {
      return res.status(400).json({
        ok: false,
        error: "Enter a valid email address."
      });
    }

    if (!await consumeLimit(
      "request-ip",
      ipOf(req),
      30
    )) {
      return limited(res);
    }

    let delivery = null;

    if (await consumeLimit(
      "request-email",
      email,
      5,
      60
    )) {
      delivery = await transaction(async client => {

        const user = await client.query(
          `
            SELECT id, email
            FROM users
            WHERE email = $1
            FOR UPDATE
          `,
          [email]
        );

        if (user.rowCount !== 1) {
          return null;
        }

        const account = user.rows[0];

        const code = String(
          crypto.randomInt(0, 1000000)
        ).padStart(6, "0");

        const codeHash = digest(
          "code",
          account.id,
          email,
          code
        );

        await client.query(
          `
            UPDATE auth_password_resets

            SET invalidated_at = clock_timestamp()

            WHERE user_id = $1
              AND used_at IS NULL
              AND invalidated_at IS NULL
          `,
          [account.id]
        );

        await client.query(
          `
            INSERT INTO auth_password_resets (
              user_id,
              code_hash,
              expires_at
            )

            VALUES (
              $1,
              $2,
              clock_timestamp() + INTERVAL '10 minutes'
            )
          `,
          [
            account.id,
            codeHash
          ]
        );

        return {
          email: account.email,
          code
        };
      });
    }

    await uniformDelay(startedAt);

    res.status(202).json({
      ok: true,
      message: requestMessage
    });

    if (delivery) {
      await sendEmail(
        delivery.email,
        "Your TeeRadar verification code",
        `
          <h2>Reset your TeeRadar password</h2>

          <p>Your verification code is:</p>

          <p style="
            font-size:32px;
            font-weight:bold;
            letter-spacing:6px
          ">
            ${delivery.code}
          </p>

          <p>
            This code expires in 10 minutes.
            Do not share it with anyone.
          </p>

          <p>
            If you did not request this,
            you can ignore this email.
          </p>

          <p>The TeeRadar Team</p>
        `
      );
    }
  }));

  /* =======================================================
     STEP 2 — VERIFY EMAIL OWNERSHIP
     ======================================================= */

  router.post("/verify", safe(async (req, res) => {
    const startedAt = Date.now();

    const email = normaliseEmail(
      req.body?.email
    );

    const code = req.body?.code;

    if (!await consumeLimit(
      "verify-ip",
      ipOf(req),
      60
    )) {
      return limited(res);
    }

    if (
      !email ||
      typeof code !== "string" ||
      !/^\d{6}$/.test(code)
    ) {
      return invalidCode(res);
    }

    if (!await consumeLimit(
      "verify-email",
      email,
      25
    )) {
      await uniformDelay(startedAt);
      return invalidCode(res);
    }

    const resetToken =
      await transaction(async client => {

        const user = await client.query(
          `
            SELECT id
            FROM users
            WHERE email = $1
            FOR UPDATE
          `,
          [email]
        );

        if (user.rowCount !== 1) {
          return null;
        }

        const userId = user.rows[0].id;

        const result = await client.query(
          `
            SELECT
              id,
              code_hash,
              attempts

            FROM auth_password_resets

            WHERE user_id = $1
              AND used_at IS NULL
              AND invalidated_at IS NULL
              AND verified_at IS NULL
              AND expires_at > clock_timestamp()
              AND attempts < 5

            FOR UPDATE
          `,
          [userId]
        );

        if (result.rowCount !== 1) {
          return null;
        }

        const reset = result.rows[0];

        const submittedHash = digest(
          "code",
          userId,
          email,
          code
        );

        if (!equalHashes(
          reset.code_hash,
          submittedHash
        )) {
          await client.query(
            `
              UPDATE auth_password_resets

              SET
                attempts = attempts + 1,

                invalidated_at = CASE
                  WHEN attempts + 1 >= 5
                  THEN clock_timestamp()
                  ELSE invalidated_at
                END

              WHERE id = $1
            `,
            [reset.id]
          );

          return null;
        }

        const token = crypto
          .randomBytes(32)
          .toString("hex");

        await client.query(
          `
            UPDATE auth_password_resets

            SET
              verified_at = clock_timestamp(),

              reset_token_hash = $2,

              reset_token_expires_at =
                clock_timestamp() + INTERVAL '10 minutes'

            WHERE id = $1
          `,
          [
            reset.id,
            digest("reset-token", email, token)
          ]
        );

        return token;
      });

    await uniformDelay(startedAt);

    if (!resetToken) {
      return invalidCode(res);
    }

    return res.json({
      ok: true,
      resetToken,
      expiresIn: 600
    });
  }));

  /* =======================================================
     STEP 3 — SECURELY CHANGE PASSWORD
     ======================================================= */

  router.post("/", safe(async (req, res) => {

    const email = normaliseEmail(
      req.body?.email
    );

    const {
      resetToken,
      newPassword,
      confirmPassword
    } = req.body || {};

    if (!await consumeLimit(
      "finish-ip",
      ipOf(req),
      30
    )) {
      return limited(res);
    }

    if (
      !email ||
      typeof resetToken !== "string" ||
      !/^[a-f0-9]{64}$/.test(resetToken)
    ) {
      return invalidReset(res);
    }

    const tokenHash = digest(
      "reset-token",
      email,
      resetToken
    );

    const lookup = await db.query(
      `
        SELECT user_id
        FROM auth_password_resets

        WHERE reset_token_hash = $1
          AND verified_at IS NOT NULL
          AND used_at IS NULL
          AND invalidated_at IS NULL
          AND reset_token_expires_at > clock_timestamp()
      `,
      [tokenHash]
    );

    if (lookup.rowCount !== 1) {
      return invalidReset(res);
    }

    const passwordError =
      validateNewPassword(newPassword);

    if (passwordError) {
      return res.status(400).json({
        ok: false,
        code: "PASSWORD_REQUIREMENTS_NOT_MET",
        error: passwordError
      });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({
        ok: false,
        error: "Passwords do not match."
      });
    }

    const passwordHash = await bcrypt.hash(
      newPassword,
      10
    );

    const changedEmail =
      await transaction(async client => {

        /*
         * Lock the account before changing passwords
         * or revoking refresh tokens.
         */

        const user = await client.query(
          `
            SELECT id, email
            FROM users
            WHERE id = $1
            FOR UPDATE
          `,
          [lookup.rows[0].user_id]
        );

        if (
          user.rowCount !== 1 ||
          user.rows[0].email !== email
        ) {
          return null;
        }

        const account = user.rows[0];

        const result = await client.query(
          `
            SELECT id
            FROM auth_password_resets

            WHERE user_id = $1
              AND reset_token_hash = $2
              AND verified_at IS NOT NULL
              AND used_at IS NULL
              AND invalidated_at IS NULL
              AND reset_token_expires_at > clock_timestamp()

            FOR UPDATE
          `,
          [
            account.id,
            tokenHash
          ]
        );

        if (result.rowCount !== 1) {
          return null;
        }

        /*
         * Update password and revoke access tokens.
         */

        await client.query(
          `
            UPDATE users

            SET
              password_hash = $2,
              auth_session_version =
                auth_session_version + 1

            WHERE id = $1
          `,
          [
            account.id,
            passwordHash
          ]
        );

        /*
         * Revoke all refresh tokens for this user.
         */

        await client.query(
          `
            UPDATE auth_refresh_tokens

            SET revoked_at = clock_timestamp()

            WHERE user_id = $1
              AND revoked_at IS NULL
          `,
          [account.id]
        );

        /*
         * Prevent reuse of the password reset token.
         */

        await client.query(
          `
            UPDATE auth_password_resets

            SET used_at = clock_timestamp()

            WHERE id = $1
          `,
          [result.rows[0].id]
        );

        return account.email;
      });

    if (!changedEmail) {
      return invalidReset(res);
    }

    res.json({
      ok: true,
      message:
        "Password reset successfully. Please sign in again."
    });

    await sendEmail(
      changedEmail,
      "Your TeeRadar password has changed",
      `
        <h2>Your TeeRadar password has changed</h2>

        <p>
          Your password was successfully reset.
          Your previous sessions have been revoked.
        </p>

        <p>
          If you did not make this change,
          please contact TeeRadar support immediately.
        </p>

        <p>The TeeRadar Team</p>
      `
    );
  }));

  return router;
}
