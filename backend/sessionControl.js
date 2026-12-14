import db from "./db.js";
import jwt from "jsonwebtoken";

const JWT_SECRET =
  process.env.JWT_SECRET ||
  process.env.AUTH_JWT_SECRET ||
  process.env.AUTH_SECRET ||
  "";

// Retrieve the current global session version.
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

// Create an access token using the current session version.
export async function signSessionToken(
  user,
  sessionVersion
) {
  if (!JWT_SECRET) {
    throw new Error("JWT_SECRET not configured");
  }

  const version =
    sessionVersion ?? await getSessionVersion();

  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      sessionVersion: String(version)
    },
    JWT_SECRET,
    {
      algorithm: "HS256",
      expiresIn: "30d"
    }
  );
}

// Verify the signature and global session version.
export async function verifySessionToken(token) {
  if (!JWT_SECRET) {
    throw new Error("JWT_SECRET not configured");
  }

  const payload = jwt.verify(
    token,
    JWT_SECRET,
    { algorithms: ["HS256"] }
  );

  const currentVersion = await getSessionVersion();

  // Existing tokens remain valid until the first
  // forced logout is performed.
  const tokenVersion = String(
    payload.sessionVersion ?? "1"
  );

  if (tokenVersion !== currentVersion) {
    const error = new Error("Session revoked");
    error.code = "SESSION_REVOKED";
    throw error;
  }

  return payload;
}
