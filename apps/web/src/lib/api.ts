import { getApiBase } from "./apiBase";
import {
  AskScope,
  ChatMessage,
  ConversationSummary,
  DocumentSummary,
  DocumentVersion,
  HardDeleteReceipt,
  User,
} from "@virallens/shared";

export const API_BASE = getApiBase();
export const BYOK_STORAGE_KEY = "virallens_gemini_api_key";

export function getStoredGeminiKey(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(BYOK_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function setStoredGeminiKey(key: string): void {
  if (typeof window === "undefined") return;
  try {
    const trimmed = key.trim();
    if (trimmed) window.localStorage.setItem(BYOK_STORAGE_KEY, trimmed);
    else window.localStorage.removeItem(BYOK_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const userGeminiKey = getStoredGeminiKey();
  const base = getApiBase();
  const res = await fetch(`${base}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(userGeminiKey ? { "X-Gemini-Api-Key": userGeminiKey } : {}),
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export interface HealthResponse {
  ok: boolean;
  services: {
    database: { ok: boolean; detail: string };
    parser: { ok: boolean; detail: string };
    embeddings: {
      ok: boolean;
      detail: string;
      model: string;
      dimensions: number;
      localOnly: boolean;
    };
    llm: { ok: boolean; detail: string };
  };
}

export const api = {
  health: () => apiFetch<HealthResponse>("/api/health"),
  verifyHealth: (geminiKeyOverride?: string) =>
    apiFetch<HealthResponse>(
      "/api/health?verify=1",
      geminiKeyOverride?.trim()
        ? { headers: { "X-Gemini-Api-Key": geminiKeyOverride.trim() } }
        : undefined
    ),

  me: () => apiFetch<{ user: User }>("/api/auth/me"),
  login: (email: string, password: string) =>
    apiFetch<{ user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  register: (name: string, email: string, password: string) =>
    apiFetch<{ user: User }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    }),
  logout: () =>
    apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  listDocuments: (params?: { search?: string; docType?: string }) => {
    const q = new URLSearchParams();
    if (params?.search) q.set("search", params.search);
    if (params?.docType && params.docType !== "all") q.set("docType", params.docType);
    const suffix = q.toString() ? `?${q.toString()}` : "";
    return apiFetch<{ documents: DocumentSummary[] }>(`/api/documents${suffix}`);
  },

  checkDuplicate: (title: string) =>
    apiFetch<{ match: DocumentSummary | null }>(
      `/api/documents/check-duplicate?title=${encodeURIComponent(title)}`
    ),

  uploadDocument: (file: File, opts?: { title?: string; replaceDocumentId?: string }) => {
    const fd = new FormData();
    fd.append("file", file);
    if (opts?.title) fd.append("title", opts.title);
    if (opts?.replaceDocumentId) fd.append("replaceDocumentId", opts.replaceDocumentId);
    return apiFetch<{ document: DocumentSummary }>("/api/documents/upload", {
      method: "POST",
      body: fd,
    });
  },

  uploadNewVersion: (documentId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return apiFetch<{ document: DocumentSummary }>(
      `/api/documents/${documentId}/versions`,
      { method: "POST", body: fd }
    );
  },

  getDocument: (documentId: string) =>
    apiFetch<{ document: DocumentSummary; versions: DocumentVersion[] }>(
      `/api/documents/${documentId}`
    ),

  getDocumentChunks: (documentId: string, page?: number | null) =>
    apiFetch<{
      chunks: Array<{
        id: string;
        chunkIndex: number;
        chunkType: "prose" | "table" | "list";
        sectionPath: string | null;
        pageStart: number | null;
        pageEnd: number | null;
        tableTitle: string | null;
        content: string;
      }>;
    }>(
      `/api/documents/${documentId}/chunks${
        page ? `?page=${encodeURIComponent(String(page))}` : ""
      }`
    ),

  getDownloadUrl: (documentId: string, versionId: string) =>
    `${getApiBase()}/api/documents/${documentId}/versions/${versionId}/file`,

  hardDeleteDocument: (documentId: string) =>
    apiFetch<HardDeleteReceipt>(`/api/documents/${documentId}`, {
      method: "DELETE",
    }),

  hardDeleteVersion: (documentId: string, versionId: string) =>
    apiFetch<{ deleted: true; purgedChunks: number; purgedFiles: number }>(
      `/api/documents/${documentId}/versions/${versionId}`,
      { method: "DELETE" }
    ),

  listConversations: () =>
    apiFetch<{ conversations: ConversationSummary[] }>("/api/chat/conversations"),

  getMessages: (conversationId: string) =>
    apiFetch<{ messages: ChatMessage[] }>(
      `/api/chat/conversations/${conversationId}/messages`
    ),

  deleteConversation: (conversationId: string) =>
    apiFetch<{ deleted: true }>(`/api/chat/conversations/${conversationId}`, {
      method: "DELETE",
    }),

  askQuestion: (payload: {
    conversationId?: string;
    question: string;
    scope?: AskScope;
  }) =>
    apiFetch<{
      conversation: ConversationSummary;
      userMessage: ChatMessage;
      assistantMessage: ChatMessage;
    }>("/api/chat/ask", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
