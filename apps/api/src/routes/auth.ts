import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool";
import {
  AuthenticatedRequest,
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
  signSessionToken,
} from "../middleware/auth";

const RegisterSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(120),
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  created_at: Date;
}

export function createAuthRouter(): Router {
  const router = Router();

  router.post("/register", async (req, res, next) => {
    try {
      const parsed = RegisterSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid input" });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const existing = await query<{ id: string }>(
        `SELECT id FROM users WHERE email = $1`,
        [email]
      );
      if (existing.length > 0) {
        res.status(409).json({ error: "An account with this email already exists" });
        return;
      }

      const passwordHash = await bcrypt.hash(parsed.data.password, 12);
      const rows = await query<UserRow>(
        `INSERT INTO users (email, password_hash, name)
         VALUES ($1, $2, $3)
         RETURNING id, email, password_hash, name, created_at`,
        [email, passwordHash, parsed.data.name]
      );

      const user = rows[0];
      const token = signSessionToken({
        id: user.id,
        email: user.email,
        name: user.name,
      });
      setSessionCookie(res, token);
      res.status(201).json({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          createdAt: user.created_at.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/login", async (req, res, next) => {
    try {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Email and password are required" });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const rows = await query<UserRow>(
        `SELECT id, email, password_hash, name, created_at FROM users WHERE email = $1`,
        [email]
      );

      const user = rows[0];
      if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      const token = signSessionToken({
        id: user.id,
        email: user.email,
        name: user.name,
      });
      setSessionCookie(res, token);
      res.json({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          createdAt: user.created_at.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/logout", (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.get("/me", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const rows = await query<UserRow>(
        `SELECT id, email, name, created_at FROM users WHERE id = $1`,
        [req.user!.id]
      );
      if (rows.length === 0) {
        clearSessionCookie(res);
        res.status(401).json({ error: "Account no longer exists" });
        return;
      }
      const u = rows[0];
      res.json({
        user: {
          id: u.id,
          email: u.email,
          name: u.name,
          createdAt: u.created_at.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
