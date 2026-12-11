import { AskQuestionRequestSchema } from "@virallens/shared";
import { Router } from "express";
import { z } from "zod";
import { AuthenticatedRequest, requireAuth } from "../middleware/auth";
import { QaService } from "../services/qaService";

const UuidParamSchema = z.string().uuid();

export function createChatRouter(qa: QaService): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/conversations", async (req: AuthenticatedRequest, res, next) => {
    try {
      const conversations = await qa.listConversations(req.user!.id);
      res.json({ conversations });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/conversations/:id/messages",
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const convId = UuidParamSchema.safeParse(req.params.id);
        if (!convId.success) {
          res.status(400).json({ error: "Invalid conversation ID" });
          return;
        }
        const messages = await qa.getConversationMessages(
          req.user!.id,
          convId.data
        );
        if (!messages) {
          res.status(404).json({ error: "Conversation not found" });
          return;
        }
        res.json({ messages });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/conversations/:id",
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const convId = UuidParamSchema.safeParse(req.params.id);
        if (!convId.success) {
          res.status(400).json({ error: "Invalid conversation ID" });
          return;
        }
        const deleted = await qa.deleteConversation(req.user!.id, convId.data);
        if (!deleted) {
          res.status(404).json({ error: "Conversation not found" });
          return;
        }
        res.json({ deleted: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post("/ask", async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = AskQuestionRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || "Invalid question payload",
        });
        return;
      }

      const result = await qa.askQuestion(
        req.user!.id,
        parsed.data,
        req.header("x-gemini-api-key") || undefined
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
