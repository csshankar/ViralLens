import { z } from "zod";

export const DocTypeSchema = z.enum([
  "contract",
  "policy",
  "manual",
  "report",
  "spreadsheet",
  "other",
]);
export type DocType = z.infer<typeof DocTypeSchema>;

export const VersionStatusSchema = z.enum([
  "processing",
  "ready",
  "superseded",
  "failed",
]);
export type VersionStatus = z.infer<typeof VersionStatusSchema>;

export const ChunkTypeSchema = z.enum(["prose", "table", "list"]);
export type ChunkType = z.infer<typeof ChunkTypeSchema>;

export const OutlineItemSchema = z.object({
  title: z.string(),
  level: z.number().int().min(1).max(6),
  page: z.number().int().min(1).nullable(),
});
export type OutlineItem = z.infer<typeof OutlineItemSchema>;

export const DocumentIntelligenceSchema = z.object({
  docType: DocTypeSchema,
  summary: z.string(),
  keyTopics: z.array(z.string()),
  outline: z.array(OutlineItemSchema),
  suggestedQuestions: z.array(z.string()),
});
export type DocumentIntelligence = z.infer<typeof DocumentIntelligenceSchema>;

export const ParsedChunkSchema = z.object({
  chunkIndex: z.number().int().min(0),
  chunkType: ChunkTypeSchema,
  sectionPath: z.string().nullable(),
  pageStart: z.number().int().min(1).nullable(),
  pageEnd: z.number().int().min(1).nullable(),
  tableTitle: z.string().nullable(),
  content: z.string().min(1),
  tokenCount: z.number().int().min(1),
  metadata: z.record(z.unknown()).default({}),
});
export type ParsedChunk = z.infer<typeof ParsedChunkSchema>;

export const ParseResultSchema = z.object({
  pageCount: z.number().int().min(1),
  tableCount: z.number().int().min(0),
  isScannedPdf: z.boolean(),
  warning: z.string().nullable(),
  outline: z.array(OutlineItemSchema),
  chunks: z.array(ParsedChunkSchema),
});
export type ParseResult = z.infer<typeof ParseResultSchema>;

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  createdAt: z.string(),
});
export type User = z.infer<typeof UserSchema>;

export const DocumentVersionSchema = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  versionNumber: z.number().int().min(1),
  status: VersionStatusSchema,
  isActive: z.boolean(),
  fileName: z.string(),
  mimeType: z.string(),
  fileSize: z.number().int().min(0),
  fileHash: z.string(),
  pageCount: z.number().int().nullable(),
  tableCount: z.number().int().nullable(),
  errorMessage: z.string().nullable(),
  supersededAt: z.string().nullable(),
  createdAt: z.string(),
});
export type DocumentVersion = z.infer<typeof DocumentVersionSchema>;

export const DocumentSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  docType: DocTypeSchema.nullable(),
  summary: z.string().nullable(),
  keyTopics: z.array(z.string()),
  outline: z.array(OutlineItemSchema),
  suggestedQuestions: z.array(z.string()),
  activeVersion: DocumentVersionSchema.nullable(),
  latestVersion: DocumentVersionSchema.nullable(),
  versionCount: z.number().int().min(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DocumentSummary = z.infer<typeof DocumentSummarySchema>;

export const CitationSchema = z.object({
  index: z.number().int().min(1),
  chunkId: z.string().uuid().nullable(),
  documentId: z.string().uuid().nullable(),
  versionId: z.string().uuid().nullable(),
  versionNumber: z.number().int().min(1).nullable(),
  documentTitle: z.string(),
  pageStart: z.number().int().nullable(),
  pageEnd: z.number().int().nullable(),
  sectionPath: z.string().nullable(),
  chunkType: ChunkTypeSchema,
  tableTitle: z.string().nullable(),
  excerpt: z.string(),
  similarityScore: z.number().nullable(),
  deleted: z.boolean().optional(),
});
export type Citation = z.infer<typeof CitationSchema>;

export const AnswerStatusSchema = z.enum([
  "answered",
  "partial",
  "insufficient_evidence",
]);
export type AnswerStatus = z.infer<typeof AnswerStatusSchema>;

export const AskScopeSchema = z.object({
  documentIds: z.array(z.string().uuid()).optional(),
  docTypes: z.array(DocTypeSchema).optional(),
});
export type AskScope = z.infer<typeof AskScopeSchema>;

export const AskQuestionRequestSchema = z.object({
  conversationId: z.string().uuid().optional(),
  question: z.string().trim().min(1).max(4000),
  scope: AskScopeSchema.optional(),
});
export type AskQuestionRequest = z.infer<typeof AskQuestionRequestSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  status: AnswerStatusSchema.nullable(),
  citations: z.array(CitationSchema),
  unverifiedWarning: z.string().nullable(),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ConversationSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export const HardDeleteReceiptSchema = z.object({
  deleted: z.literal(true),
  documentId: z.string().uuid(),
  purgedVersions: z.number().int().min(0),
  purgedChunks: z.number().int().min(0),
  purgedFiles: z.number().int().min(0),
  scrubbedMessages: z.number().int().min(0),
});
export type HardDeleteReceipt = z.infer<typeof HardDeleteReceiptSchema>;
