import jwt from "jsonwebtoken";
import { logger } from "./logger";

const isProduction = process.env.NODE_ENV === "production";
const rawSecret = process.env["JWT_SECRET"];

if (isProduction && !rawSecret) {
  throw new Error(
    "JWT_SECRET environment variable is required in production. Refusing to start with a default secret.",
  );
}

if (!isProduction && !rawSecret) {
  logger.warn(
    "JWT_SECRET not set — using insecure dev fallback. NEVER deploy this without setting JWT_SECRET.",
  );
}

export const JWT_SECRET: string = rawSecret ?? "english-tutor-dev-secret-change-in-prod";

const ALLOWED_ALGORITHMS: jwt.Algorithm[] = ["HS256"];

export type JwtPayload = { userId: number; username: string; isAdmin?: boolean };

export function verifyJwt(token: string): JwtPayload {
  const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ALLOWED_ALGORITHMS });
  if (typeof decoded !== "object" || decoded === null) {
    throw new Error("Invalid token payload shape");
  }
  return decoded as JwtPayload;
}

export function signJwt(payload: { userId: number; username: string }, expiresIn: jwt.SignOptions["expiresIn"] = "7d"): string {
  return jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn });
}

export function extractUserIdFromAuthHeader(authHeader: string | undefined): number | null {
  if (!authHeader?.startsWith("Bearer ")) return null;
  try {
    return verifyJwt(authHeader.slice(7)).userId;
  } catch {
    return null;
  }
}
