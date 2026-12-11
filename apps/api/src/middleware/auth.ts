import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";

export const SESSION_COOKIE_NAME = "virallens_session";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export function signSessionToken(user: AuthUser): string {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name },
    env.JWT_SECRET,
    { expiresIn: "7d" }
  );
}

export function setSessionCookie(res: Response, token: string): void {
  const secure = env.COOKIE_SECURE || Boolean(process.env.VERCEL);
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: env.COOKIE_SECURE && !process.env.VERCEL ? "none" : "lax",
    secure,
    path: "/",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearSessionCookie(res: Response): void {
  const secure = env.COOKIE_SECURE || Boolean(process.env.VERCEL);
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: env.COOKIE_SECURE && !process.env.VERCEL ? "none" : "lax",
    secure,
    path: "/",
  });
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  if (!token || typeof token !== "string") {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload;
    if (!payload.sub || !payload.email || !payload.name) {
      res.status(401).json({ error: "Invalid session token" });
      return;
    }
    req.user = {
      id: String(payload.sub),
      email: String(payload.email),
      name: String(payload.name),
    };
    next();
  } catch {
    res.status(401).json({ error: "Session expired or invalid" });
  }
}

export function requireSameOriginOnMutate(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    next();
    return;
  }
  const origin = req.headers.origin;
  if (!origin) {
    // Allow non-browser / test clients without Origin header
    next();
    return;
  }
  const allowedOrigins = env.CORS_ORIGIN.split(",").map((s) => s.trim());
  const isSameHost = (() => {
    try {
      return Boolean(req.headers.host && new URL(origin).host === req.headers.host);
    } catch {
      return false;
    }
  })();
  if (!isSameHost && !allowedOrigins.includes(origin)) {
    res.status(403).json({ error: "Cross-origin request rejected" });
    return;
  }
  next();
}
