"use client";

import {
  ChatMessage,
  Citation,
  ConversationSummary,
  DocType,
  DocumentSummary,
  User,
} from "@virallens/shared";
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  KeyRound,
  Lock,
  LogOut,
  MessageSquarePlus,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  Upload,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getStoredGeminiKey, HealthResponse } from "@/lib/api";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { MarkdownWithCitations } from "./MarkdownWithCitations";
import { SettingsModal } from "./SettingsModal";
import { InspectorTab, SourceInspector } from "./SourceInspector";
import { UploadModal } from "./UploadModal";

const DOC_TYPES = [
  { value: "all", label: "All Types" },
  { value: "contract", label: "Contracts" },
  { value: "policy", label: "Policies" },
  { value: "manual", label: "Manuals" },
  { value: "report", label: "Reports" },
  { value: "spreadsheet", label: "Tables / Sheets" },
];

export function Workspace({ initialUser }: { initialUser: User }) {
  const router = useRouter();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [scopedDocIds, setScopedDocIds] = useState<string[]>([]);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);

  const [selectedDoc, setSelectedDoc] = useState<DocumentSummary | null>(null);
  const [selectedCitation, setSelectedCitation] = useState<{ msgId?: string; citation: Citation } | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("overview");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hasByok, setHasByok] = useState(false);
  const [uploadTargetDoc, setUploadTargetDoc] = useState<DocumentSummary | null>(null);
  const [deleteTargetDoc, setDeleteTargetDoc] = useState<DocumentSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const docReqSeqRef = useRef(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 5000);
  }, []);

  const loadDocuments = useCallback(async (search = searchQuery, docType = typeFilter) => {
    const seq = ++docReqSeqRef.current;
    const res = await api.listDocuments({
      search: search || undefined,
      docType: docType !== "all" ? docType : undefined,
    });
    if (seq !== docReqSeqRef.current) return;
    setDocuments(res.documents);
    setSelectedDoc((prev) =>
      prev ? res.documents.find((d) => d.id === prev.id) || res.documents[0] || null : res.documents[0] || null
    );
  }, [searchQuery, typeFilter]);

  const loadConversations = useCallback(async () => {
    const res = await api.listConversations();
    setConversations(res.conversations);
  }, []);

  useEffect(() => {
    setHasByok(Boolean(getStoredGeminiKey()));
    api.health().then(setHealth).catch(() => {});
    loadConversations().catch(() => {});
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [loadConversations]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadDocuments(searchQuery, typeFilter).catch(() => {});
    }, searchQuery ? 200 : 0);
    return () => clearTimeout(timer);
  }, [searchQuery, typeFilter, loadDocuments]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, asking]);

  async function selectConversation(convId: string) {
    setActiveConversationId(convId);
    setAskError(null);
    try {
      const res = await api.getMessages(convId);
      setMessages(res.messages);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "Failed to load conversation");
    }
  }

  async function handleAsk(e: React.FormEvent, overrideQuestion?: string) {
    e.preventDefault();
    const qText = (overrideQuestion ?? question).trim();
    if (!qText || asking) return;
    setAsking(true);
    setAskError(null);
    if (!overrideQuestion) setQuestion("");

    try {
      const scope =
        scopedDocIds.length > 0
          ? { documentIds: scopedDocIds }
          : typeFilter !== "all"
          ? { docTypes: [typeFilter as DocType] }
          : undefined;
      const res = await api.askQuestion({
        conversationId: activeConversationId ?? undefined,
        question: qText,
        scope,
      });
      setActiveConversationId(res.conversation.id);
      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      loadConversations().catch(() => {});

      if (res.assistantMessage.citations.length > 0) {
        setSelectedCitation({ msgId: res.assistantMessage.id, citation: res.assistantMessage.citations[0] });
        setInspectorTab("citation");
      }
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "Failed to answer question");
    } finally {
      setAsking(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTargetDoc) return;
    setDeleting(true);
    try {
      const target = deleteTargetDoc;
      const receipt = await api.hardDeleteDocument(target.id);
      setScopedDocIds((prev) => prev.filter((id) => id !== target.id));
      if (selectedCitation?.citation.documentId === target.id) setSelectedCitation(null);
      if (activeConversationId) {
        const refreshed = await api.getMessages(activeConversationId);
        setMessages(refreshed.messages);
      }
      setDeleteTargetDoc(null);
      await loadDocuments();
      showToast(
        `Permanently erased "${target.title}" (${receipt.purgedVersions} version(s), ${receipt.purgedChunks} chunks, ${receipt.purgedFiles} file(s)).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setDeleting(false);
    }
  }

  async function handleLogout() {
    try {
      await api.logout();
    } finally {
      router.push("/login");
    }
  }

  const starterQuestions = useMemo(
    () =>
      documents
        .flatMap((d) => d.suggestedQuestions.slice(0, 2).map((q) => ({ docTitle: d.title, question: q })))
        .slice(0, 6),
    [documents]
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-paper text-ink">
      <header className="flex shrink-0 items-center justify-between border-b border-hairline bg-surface px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink text-paper">
            <ShieldCheck className="h-4 w-4 text-orange-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold tracking-tight text-ink">ViralLens</span>
              <span className="font-mono-meta badge-ok inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                <Lock className="h-2.5 w-2.5" />
                Private Vault
              </span>
              {hasByok && (
                <span className="font-mono-meta inline-flex items-center gap-1 rounded border border-copper-600/30 bg-copper-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-copper-700">
                  <KeyRound className="h-2.5 w-2.5" />
                  BYOK
                </span>
              )}
            </div>
            <p className="font-mono-meta text-[11px] text-ink-muted">
              embed:{health?.services.embeddings.model || "gemini-embedding-001"} •{" "}
              {health?.services.llm.ok ? health.services.llm.detail : "LLM check"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {health && !health.ok && (
            <span
              title={Object.values(health.services).map((s) => s.detail).join(" | ")}
              className="badge-warn inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium"
            >
              <AlertCircle className="h-3.5 w-3.5" />
              Service warning
            </span>
          )}
          <span className="font-mono-meta hidden text-xs text-ink-muted sm:inline">{initialUser.email}</span>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-paper px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-paper-muted"
          >
            <Settings className="h-3.5 w-3.5" />
            Settings
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-paper px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-paper-muted"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      {toast && (
        <div className="badge-ok border-b px-4 py-2 text-xs font-medium">
          {toast}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[310px_1fr_390px]">
        {/* Left Sidebar: Document Library */}
        <aside className="flex min-h-0 flex-col border-r border-hairline bg-surface">
          <div className="border-b border-hairline p-3">
            <button
              type="button"
              onClick={() => {
                setUploadTargetDoc(null);
                setUploadOpen(true);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-copper-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-copper-700"
            >
              <Upload className="h-4 w-4" />
              Upload Document
            </button>
            <div className="relative mt-2.5">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-ink-muted" />
              <input
                type="search"
                aria-label="Filter documents"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search library..."
                className="w-full rounded-lg border border-hairline bg-paper py-1.5 pl-8 pr-3 text-xs text-ink focus:border-copper-600 focus:bg-surface focus:outline-none"
              />
            </div>
            <div className="mt-2 flex gap-1 overflow-x-auto pb-1">
              {DOC_TYPES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  onClick={() => setTypeFilter(t.value)}
                  className={`shrink-0 rounded border px-2 py-1 text-[11px] font-medium transition ${
                    typeFilter === t.value
                      ? "border-ink bg-ink text-paper"
                      : "border-hairline bg-paper text-ink-muted hover:text-ink"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto bg-paper/50 p-2.5">
            {documents.length === 0 ? (
              <div className="rounded-lg border border-dashed border-hairline bg-surface p-4 text-center text-xs text-ink-muted">
                No documents yet. Upload PDFs, contracts, policies, or spreadsheets.
              </div>
            ) : (
              documents.map((doc) => {
                const isSelected = selectedDoc?.id === doc.id;
                const isScoped = scopedDocIds.includes(doc.id);
                const ver = doc.activeVersion || doc.latestVersion;
                return (
                  <div
                    key={doc.id}
                    className={`rounded-lg border p-2.5 transition ${
                      isSelected ? "border-copper-600 bg-surface ring-1 ring-copper-600/20" : "border-hairline bg-surface hover:border-ink-muted/50"
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={isScoped}
                        onChange={() =>
                          setScopedDocIds((prev) => (prev.includes(doc.id) ? prev.filter((id) => id !== doc.id) : [...prev, doc.id]))
                        }
                        aria-label={`Limit Q&A scope to ${doc.title}`}
                        title="Check to restrict Q&A to selected document(s)"
                        className="mt-1 rounded border-hairline accent-copper-600"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDoc(doc);
                          setInspectorTab("overview");
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-semibold text-ink">{doc.title}</span>
                          {ver && (
                            <span
                              className={`font-mono-meta shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                ver.status === "ready"
                                  ? "badge-ok"
                                  : ver.status === "failed"
                                  ? "badge-err"
                                  : "badge-warn"
                              }`}
                            >
                              v{ver.versionNumber} {ver.status !== "ready" ? ver.status : ""}
                            </span>
                          )}
                        </div>
                        <div className="font-mono-meta mt-1 flex items-center gap-2 text-[11px] text-ink-muted">
                          {doc.docType && <span className="font-sans capitalize">{doc.docType}</span>}
                          {ver?.pageCount && (
                            <span className="inline-flex items-center gap-0.5">
                              <FileText className="h-3 w-3" />
                              {ver.pageCount}p
                            </span>
                          )}
                          {(ver?.tableCount ?? 0) > 0 && (
                            <span className="inline-flex items-center gap-0.5">
                              <Table2 className="h-3 w-3" />
                              {ver?.tableCount}t
                            </span>
                          )}
                        </div>
                        {ver?.status === "failed" && ver.errorMessage && (
                          <p className="badge-err mt-1.5 line-clamp-2 rounded border px-2 py-1 text-[11px]">
                            {ver.errorMessage}
                          </p>
                        )}
                      </button>
                    </div>
                    <div className="mt-2 flex items-center justify-end gap-2.5 border-t border-hairline pt-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setUploadTargetDoc(doc);
                          setUploadOpen(true);
                        }}
                        className="font-medium text-copper-700 hover:underline"
                      >
                        New version
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTargetDoc(doc)}
                        className="inline-flex items-center gap-0.5 text-red-500 hover:underline"
                      >
                        <Trash2 className="h-3 w-3" />
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Center: Grounded Q&A */}
        <main className="flex min-h-0 flex-col bg-paper">
          <div className="flex items-center justify-between gap-2 border-b border-hairline bg-surface px-4 py-2">
            <div className="flex items-center gap-2 overflow-x-auto">
              <button
                type="button"
                onClick={() => {
                  setActiveConversationId(null);
                  setMessages([]);
                  setAskError(null);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-hairline bg-paper px-2.5 py-1 text-xs font-medium text-ink hover:bg-paper-muted"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                New Chat
              </button>
              {conversations.slice(0, 4).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => selectConversation(c.id)}
                  className={`max-w-[180px] shrink-0 truncate rounded-md px-2.5 py-1 text-xs ${
                    activeConversationId === c.id
                      ? "border border-copper-600/30 bg-copper-50 font-semibold text-copper-700"
                      : "text-ink-muted hover:bg-paper-muted hover:text-ink"
                  }`}
                >
                  {c.title}
                </button>
              ))}
            </div>
            <div className="font-mono-meta shrink-0 text-[11px] text-ink-muted">
              Scope:{" "}
              <span className="font-semibold text-ink">
                {scopedDocIds.length > 0 ? `${scopedDocIds.length} doc(s)` : typeFilter !== "all" ? typeFilter : "All active"}
              </span>
              {scopedDocIds.length > 0 && (
                <button type="button" onClick={() => setScopedDocIds([])} className="ml-1.5 font-sans text-copper-700 hover:underline">
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5">
            {messages.length === 0 ? (
              <div className="mx-auto max-w-2xl py-8">
                <div className="rounded-xl border border-hairline bg-surface p-6">
                  <div className="flex items-center gap-2 text-copper-700">
                    <Sparkles className="h-4 w-4" />
                    <h2 className="text-base font-semibold text-ink">Ask questions grounded in your active documents</h2>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                    Every answer cites the exact document version, page, and table or paragraph it came from. If your documents don&apos;t contain the answer, ViralLens tells you instead of guessing.
                  </p>
                  {starterQuestions.length > 0 && (
                    <div className="mt-5">
                      <p className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                        Explore your uploaded documents
                      </p>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        {starterQuestions.map((item, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={(e) => handleAsk(e, item.question)}
                            className="rounded-lg border border-hairline bg-paper p-3 text-left transition hover:border-copper-600 hover:bg-copper-50"
                          >
                            <p className="font-mono-meta text-[10px] font-semibold uppercase text-copper-700">{item.docTitle}</p>
                            <p className="mt-0.5 text-xs font-medium text-ink">{item.question}</p>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="mx-auto max-w-3xl space-y-5">
                {messages.map((msg) =>
                  msg.role === "user" ? (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-xl bg-ink px-4 py-2.5 text-sm text-paper">{msg.content}</div>
                    </div>
                  ) : (
                    <div key={msg.id} className="rounded-xl border border-hairline bg-surface p-5">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        {msg.status === "insufficient_evidence" ? (
                          <span className="badge-warn inline-flex items-center gap-1.5 rounded border px-2.5 py-0.5 text-xs font-semibold">
                            <AlertCircle className="h-3.5 w-3.5" />
                            Insufficient Evidence — Did Not Guess
                          </span>
                        ) : (
                          <span className="badge-ok inline-flex items-center gap-1.5 rounded border px-2.5 py-0.5 text-xs font-semibold">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {msg.status === "partial" ? "Partially Grounded" : "Grounded"} ({msg.citations.length} source
                            {msg.citations.length === 1 ? "" : "s"})
                          </span>
                        )}
                      </div>

                      <MarkdownWithCitations
                        content={msg.content}
                        citations={msg.citations}
                        onSelectCitation={(c) => {
                          setSelectedCitation({ msgId: msg.id, citation: c });
                          setInspectorTab("citation");
                        }}
                      />

                      {msg.unverifiedWarning && (
                        <p className="badge-warn mt-3 rounded border px-3 py-1.5 text-xs">
                          {msg.unverifiedWarning}
                        </p>
                      )}

                      {msg.citations.length > 0 && (
                        <div className="mt-4 border-t border-hairline pt-3">
                          <p className="font-mono-meta mb-2 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                            Sources Used (click to inspect)
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {msg.citations.map((c) => {
                              const isActiveCit =
                                selectedCitation?.msgId === msg.id && selectedCitation?.citation.index === c.index;
                              return (
                                <button
                                  key={`${msg.id}-c-${c.index}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedCitation({ msgId: msg.id, citation: c });
                                    setInspectorTab("citation");
                                  }}
                                  className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs transition ${
                                    isActiveCit ? "border-copper-600 bg-copper-50 text-ink" : "border-hairline bg-paper text-ink hover:border-copper-600"
                                  }`}
                                >
                                  <span className="font-mono-meta font-bold text-copper-700">[{c.index}]</span>
                                  <span className="max-w-[160px] truncate font-medium">{c.documentTitle}</span>
                                  {c.versionNumber && <span className="font-mono-meta text-[10px] text-ink-muted">v{c.versionNumber}</span>}
                                  {c.pageStart && <span className="font-mono-meta text-[10px] text-ink-muted">p.{c.pageStart}</span>}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                )}
                {asking && (
                  <div className="rounded-xl border border-hairline bg-surface p-4 text-xs text-ink-muted">
                    Searching active document versions &amp; verifying citations...
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>

          <div className="border-t border-hairline bg-surface p-3">
            {askError && (
              <p className="badge-err mb-2 rounded border px-3 py-1.5 text-xs">{askError}</p>
            )}
            <form onSubmit={(e) => handleAsk(e)} className="mx-auto flex max-w-3xl gap-2">
              <input
                type="text"
                aria-label="Ask a question about your documents"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask a question in plain language (e.g. What is the termination notice period for Enterprise tier?)"
                className="flex-1 rounded-lg border border-hairline bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-copper-600 focus:bg-surface focus:outline-none focus:ring-1 focus:ring-copper-600"
              />
              <button
                type="submit"
                disabled={asking || !question.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-copper-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-copper-700 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                Ask
              </button>
            </form>
          </div>
        </main>

        <SourceInspector
          activeTab={inspectorTab}
          onTabChange={setInspectorTab}
          selectedCitation={selectedCitation?.citation ?? null}
          selectedDocument={selectedDoc}
          onSelectQuestion={(q) => setQuestion(q)}
          onRequestUploadVersion={(doc) => {
            setUploadTargetDoc(doc);
            setUploadOpen(true);
          }}
          onRequestDeleteDocument={(doc) => setDeleteTargetDoc(doc)}
          onVersionDeleted={() => loadDocuments().catch(() => {})}
        />
      </div>

      <UploadModal
        open={uploadOpen}
        targetDocument={uploadTargetDoc}
        onClose={() => setUploadOpen(false)}
        onUploaded={(doc) => {
          loadDocuments().catch(() => {});
          setSelectedDoc(doc);
          setInspectorTab("overview");
          showToast(
            `Indexed "${doc.title}" (v${doc.activeVersion?.versionNumber ?? doc.latestVersion?.versionNumber}).`
          );
        }}
      />

      <ConfirmDeleteDialog
        open={Boolean(deleteTargetDoc)}
        title={`Delete "${deleteTargetDoc?.title || ""}"?`}
        description="Are you sure you want to permanently delete this document and every uploaded version?"
        busy={deleting}
        onCancel={() => setDeleteTargetDoc(null)}
        onConfirm={handleConfirmDelete}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaved={(usingByok) => {
          setHasByok(usingByok);
          api.health().then(setHealth).catch(() => {});
          showToast(usingByok ? "Saved your Gemini API key (BYOK)." : "Cleared BYOK key; using server configuration.");
        }}
      />
    </div>
  );
}
