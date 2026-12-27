import db from "./db.js";
import jwt from "jsonwebtoken";

const JWT_SECRET =
  process.env.JWT_SECRET ||
  process.env.AUTH_JWT_SECRET ||
  process.env.AUTH_SECRET ||
  "";

/* =========================================================
   SESSION REVOKED ERROR
   ========================================================= */

function sessionRevoked() {
  const error = new Error("Session revoked");
  error.code = "SESSION_REVOKED";
  return error;
}

/* =========================================================
   GLOBAL SESSION VERSION
   ========================================================= */

export async function getSessionVersion(client = db) {
  const result = await client.query(`
    SELECT session_version
    FROM auth_session_control
    WHERE id = 1
  `);

  if (result.rowCount !== 1) {
    throw new Error("Session control unavailable");
  }

  return String(result.rows[0].session_version);
}

/* =========================================================
   INDIVIDUAL USER SESSION VERSION
   ========================================================= */

export async function getUserSessionVersion(
  userId,
  client = db
) {
  const result = await client.query(
    `
      SELECT auth_session_version
      FROM users
      WHERE id = $1
    `,
    [userId]
  );

  if (result.rowCount !== 1) {
    throw sessionRevoked();
  }

  return String(
    result.rows[0].auth_session_version
  );
}

/* =========================================================
   SIGN ACCESS TOKEN
   ========================================================= */

export async function signSessionToken(
  user,
  sessionVersion,
  userSessionVersion
) {
  if (!JWT_SECRET) {
    throw new Error("JWT_SECRET not configured");
  }

  const globalVersion =
    sessionVersion ??
    await getSessionVersion();

  const individualVersion =
    userSessionVersion ??
    await getUserSessionVersion(user.id);

  return jwt.sign(
    {
      id: user.id,
      email: user.email,

      sessionVersion: String(globalVersion),

      userSessionVersion: String(
        individualVersion
      )
    },
    JWT_SECRET,
    {
      algorithm: "HS256",
      expiresIn: "30d"
    }
  );
}

/* =========================================================
   VERIFY ACCESS TOKEN
   ========================================================= */

export async function verifySessionToken(token) {
  if (!JWT_SECRET) {
    throw new Error("JWT_SECRET not configured");
  }

  const payload = jwt.verify(
    token,
    JWT_SECRET,
    {
      algorithms: ["HS256"]
    }
  );

  if (
    !payload ||
    typeof payload !== "object" ||
    !/^[1-9]\d*$/.test(String(payload.id ?? ""))
  ) {
    throw sessionRevoked();
  }

  const result = await db.query(
    `
      SELECT
        sc.session_version,
        u.auth_session_version
      FROM users u
      CROSS JOIN auth_session_control sc
      WHERE u.id = $1
        AND sc.id = 1
    `,
    [payload.id]
  );

  if (result.rowCount !== 1) {
    throw sessionRevoked();
  }

  const currentGlobalVersion = String(
    result.rows[0].session_version
  );

  const currentUserVersion = String(
    result.rows[0].auth_session_version
  );

  /*
   * Maintain compatibility with existing tokens.
   * Older tokens are treated as individual version 1.
   */

  const tokenGlobalVersion = String(
    payload.sessionVersion ?? "1"
  );

  const tokenUserVersion = String(
    payload.userSessionVersion ?? "1"
  );

  if (
    tokenGlobalVersion !== currentGlobalVersion ||
    tokenUserVersion !== currentUserVersion
  ) {
    throw sessionRevoked();
  }

  return payload;
}
