"use client";

import { Citation, DocumentSummary, DocumentVersion } from "@virallens/shared";
import {
  BookOpen,
  Download,
  FileText,
  History,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { MarkdownWithCitations } from "./MarkdownWithCitations";

export type InspectorTab = "citation" | "overview" | "versions";

interface SourceInspectorProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  selectedCitation: Citation | null;
  selectedDocument: DocumentSummary | null;
  onSelectQuestion: (q: string) => void;
  onRequestUploadVersion: (doc: DocumentSummary) => void;
  onRequestDeleteDocument: (doc: DocumentSummary) => void;
  onVersionDeleted: (docId: string) => void;
}

export function SourceInspector({
  activeTab,
  onTabChange,
  selectedCitation,
  selectedDocument,
  onSelectQuestion,
  onRequestUploadVersion,
  onRequestDeleteDocument,
  onVersionDeleted,
}: SourceInspectorProps) {
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [previewPage, setPreviewPage] = useState<number | null>(null);
  const [pageChunks, setPageChunks] = useState<
    Array<{
      id: string;
      chunkType: string;
      sectionPath: string | null;
      pageStart: number | null;
      tableTitle: string | null;
      content: string;
    }>
  >([]);
  const [loadingChunks, setLoadingChunks] = useState(false);
  const [versionBusyId, setVersionBusyId] = useState<string | null>(null);

  useEffect(() => {
    setPageChunks([]);
    setPreviewPage(null);
    if (!selectedDocument) {
      setVersions([]);
      return;
    }
    api
      .getDocument(selectedDocument.id)
      .then((res) => setVersions(res.versions))
      .catch(() => setVersions([]));
  }, [selectedDocument?.id, selectedDocument?.updatedAt]);

  async function inspectPage(page: number | null) {
    if (!selectedDocument) return;
    setPreviewPage(page);
    setLoadingChunks(true);
    try {
      const res = await api.getDocumentChunks(selectedDocument.id, page);
      setPageChunks(res.chunks);
    } finally {
      setLoadingChunks(false);
    }
  }

  async function handleDeleteOldVersion(versionId: string) {
    if (!selectedDocument) return;
    setVersionBusyId(versionId);
    try {
      await api.hardDeleteVersion(selectedDocument.id, versionId);
      const res = await api.getDocument(selectedDocument.id);
      setVersions(res.versions);
      onVersionDeleted(selectedDocument.id);
    } finally {
      setVersionBusyId(null);
    }
  }

  return (
    <aside className="flex h-full flex-col border-l border-hairline bg-white">
      <div
        role="tablist"
        aria-label="Source and document inspector"
        className="flex border-b border-hairline bg-paper px-3 pt-1.5"
      >
        <button
          type="button"
          role="tab"
          id="tab-citation"
          aria-selected={activeTab === "citation"}
          onClick={() => onTabChange("citation")}
          className={`px-3 py-2.5 text-xs font-semibold transition ${
            activeTab === "citation"
              ? "text-copper-700"
              : "text-ink-muted hover:text-ink"
          }`}
        >
          Citation Source
        </button>
        <button
          type="button"
          role="tab"
          id="tab-overview"
          aria-selected={activeTab === "overview"}
          onClick={() => onTabChange("overview")}
          className={`px-3 py-2.5 text-xs font-semibold transition ${
            activeTab === "overview"
              ? "text-copper-700"
              : "text-ink-muted hover:text-ink"
          }`}
        >
          Doc Overview
        </button>
        <button
          type="button"
          role="tab"
          id="tab-versions"
          aria-selected={activeTab === "versions"}
          onClick={() => onTabChange("versions")}
          className={`px-3 py-2.5 text-xs font-semibold transition ${
            activeTab === "versions"
              ? "text-copper-700"
              : "text-ink-muted hover:text-ink"
          }`}
        >
          Versions ({versions.length})
        </button>
      </div>

      {/* Panel 1: Citation Source */}
      <div
        role="tabpanel"
        aria-labelledby="tab-citation"
        hidden={activeTab !== "citation"}
        tabIndex={activeTab === "citation" ? 0 : undefined}
        className="flex-1 overflow-y-auto p-4"
      >
        {!selectedCitation ? (
          <div className="rounded-lg border border-dashed border-hairline bg-paper p-5 text-center">
            <BookOpen className="mx-auto h-7 w-7 text-ink-muted" />
            <p className="mt-2 text-sm font-medium text-ink">
              No citation selected
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              Click any numbered badge like{" "}
              <span className="font-mono-meta font-semibold text-copper-700">[1]</span>{" "}
              in an answer to inspect the exact document, version, page, and verbatim
              text or table behind it.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border border-hairline bg-paper p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    {selectedCitation.documentTitle}
                  </h2>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {selectedCitation.versionNumber && (
                      <span className="font-mono-meta rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                        Active v{selectedCitation.versionNumber}
                      </span>
                    )}
                    {selectedCitation.pageStart && (
                      <span className="font-mono-meta rounded border border-hairline bg-white px-2 py-0.5 text-[11px] font-medium text-ink">
                        p.{selectedCitation.pageStart}
                        {selectedCitation.pageEnd &&
                        selectedCitation.pageEnd !== selectedCitation.pageStart
                          ? `–${selectedCitation.pageEnd}`
                          : ""}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded border border-orange-200 bg-copper-50 px-2 py-0.5 text-[11px] font-medium text-copper-700">
                      {selectedCitation.chunkType === "table" ? (
                        <Table2 className="h-3 w-3" />
                      ) : (
                        <FileText className="h-3 w-3" />
                      )}
                      {selectedCitation.chunkType === "table" ? "Table" : "Text"}
                    </span>
                  </div>
                </div>
                {selectedCitation.documentId &&
                  selectedCitation.versionId &&
                  !selectedCitation.deleted && (
                    <a
                      href={api.getDownloadUrl(
                        selectedCitation.documentId,
                        selectedCitation.versionId
                      )}
                      className="inline-flex items-center gap-1 rounded-md border border-hairline bg-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-paper-muted"
                    >
                      <Download className="h-3.5 w-3.5" />
                      File
                    </a>
                  )}
              </div>

              {selectedCitation.sectionPath && (
                <p className="mt-2 text-xs text-ink-muted">
                  <span className="font-medium text-ink">Section:</span>{" "}
                  {selectedCitation.sectionPath}
                </p>
              )}
              {selectedCitation.tableTitle && (
                <p className="mt-1 text-xs text-ink-muted">
                  <span className="font-medium text-ink">Table:</span>{" "}
                  {selectedCitation.tableTitle}
                </p>
              )}
            </div>

            <div>
              <h3 className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Verbatim Source Excerpt
              </h3>
              <div className="mt-2 rounded-lg border border-hairline bg-white p-3.5 text-sm">
                <MarkdownWithCitations content={selectedCitation.excerpt} />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Panel 2: Document Overview & Discovery */}
      <div
        role="tabpanel"
        aria-labelledby="tab-overview"
        hidden={activeTab !== "overview"}
        tabIndex={activeTab === "overview" ? 0 : undefined}
        className="flex-1 overflow-y-auto p-4"
      >
        {!selectedDocument ? (
          <div className="rounded-lg border border-dashed border-hairline bg-paper p-5 text-center text-xs text-ink-muted">
            Select a document from the library to inspect its summary, topics,
            section outline, and suggested questions.
          </div>
        ) : (
          <div className="space-y-5">
            <div>
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-base font-semibold text-ink">
                  {selectedDocument.title}
                </h2>
                {selectedDocument.docType && (
                  <span className="font-mono-meta rounded border border-hairline bg-paper px-2 py-0.5 text-[10px] font-semibold uppercase text-ink-muted">
                    {selectedDocument.docType}
                  </span>
                )}
              </div>
              {selectedDocument.activeVersion && (
                <p className="font-mono-meta mt-1 text-xs text-ink-muted">
                  Active v{selectedDocument.activeVersion.versionNumber} •{" "}
                  {selectedDocument.activeVersion.pageCount ?? "?"} pages •{" "}
                  {selectedDocument.activeVersion.tableCount ?? 0} tables
                </p>
              )}
            </div>

            {selectedDocument.summary && (
              <div>
                <h3 className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Summary
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-ink">
                  {selectedDocument.summary}
                </p>
              </div>
            )}

            {selectedDocument.keyTopics.length > 0 && (
              <div>
                <h3 className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Key Topics
                </h3>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {selectedDocument.keyTopics.map((topic) => (
                    <span
                      key={topic}
                      className="rounded border border-hairline bg-paper px-2 py-1 text-xs text-ink"
                    >
                      {topic}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {selectedDocument.suggestedQuestions.length > 0 && (
              <div>
                <h3 className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Suggested Questions
                </h3>
                <div className="mt-2 space-y-1.5">
                  {selectedDocument.suggestedQuestions.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => onSelectQuestion(q)}
                      className="block w-full rounded-lg border border-hairline bg-paper px-3 py-2 text-left text-xs font-medium text-ink transition hover:border-copper-600 hover:bg-copper-50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {selectedDocument.outline.length > 0 && (
              <div>
                <h3 className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Section Outline (click to inspect)
                </h3>
                <ul className="mt-2 space-y-1">
                  {selectedDocument.outline.map((item, idx) => (
                    <li key={`${item.title}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => inspectPage(item.page)}
                        className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs text-ink hover:bg-paper-muted"
                        style={{ paddingLeft: `${(item.level - 1) * 12 + 8}px` }}
                      >
                        <span className="truncate">{item.title}</span>
                        {item.page && (
                          <span className="font-mono-meta ml-2 shrink-0 text-[11px] text-ink-muted">
                            p.{item.page}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {loadingChunks && (
              <p className="text-xs text-ink-muted">Loading section content...</p>
            )}
            {pageChunks.length > 0 && (
              <div className="space-y-2 border-t border-hairline pt-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    Extracted Content {previewPage ? `(Page ${previewPage})` : ""}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setPageChunks([])}
                    className="text-xs text-ink-muted hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {pageChunks.map((ch) => (
                  <div
                    key={ch.id}
                    className="rounded-lg border border-hairline bg-paper p-3 text-xs"
                  >
                    <MarkdownWithCitations content={ch.content} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Panel 3: Versions & Hard Delete */}
      <div
        role="tabpanel"
        aria-labelledby="tab-versions"
        hidden={activeTab !== "versions"}
        tabIndex={activeTab === "versions" ? 0 : undefined}
        className="flex-1 overflow-y-auto p-4"
      >
        {!selectedDocument ? (
          <div className="rounded-lg border border-dashed border-hairline bg-paper p-5 text-center text-xs text-ink-muted">
            Select a document to manage versions or permanently delete it.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">
                Version History
              </h2>
              <button
                type="button"
                onClick={() => onRequestUploadVersion(selectedDocument)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-copper-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-copper-700"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload New Version
              </button>
            </div>

            <div className="space-y-2">
              {versions.map((ver) => (
                <div
                  key={ver.id}
                  className={`rounded-lg border p-3 text-xs ${
                    ver.isActive
                      ? "border-emerald-300 bg-emerald-50/40"
                      : "border-hairline bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <History className="h-3.5 w-3.5 text-ink-muted" />
                      <span className="font-mono-meta font-semibold text-ink">
                        v{ver.versionNumber}
                      </span>
                      <span
                        className={`font-mono-meta rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          ver.isActive
                            ? "bg-emerald-100 text-emerald-900"
                            : ver.status === "failed"
                            ? "bg-red-100 text-red-800"
                            : "bg-paper-muted text-ink-muted"
                        }`}
                      >
                        {ver.isActive ? "Active" : ver.status}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <a
                        href={api.getDownloadUrl(selectedDocument.id, ver.id)}
                        className="text-ink-muted hover:text-copper-700"
                        title="Download original file"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                      {!ver.isActive && versions.length > 1 && (
                        <button
                          type="button"
                          disabled={versionBusyId === ver.id}
                          onClick={() => handleDeleteOldVersion(ver.id)}
                          title="Permanently delete this old version"
                          className="text-ink-muted hover:text-red-700 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 truncate text-ink">{ver.fileName}</p>
                  <p className="font-mono-meta mt-0.5 text-[11px] text-ink-muted">
                    {new Date(ver.createdAt).toLocaleString()}
                    {ver.supersededAt
                      ? ` • Superseded ${new Date(ver.supersededAt).toLocaleDateString()}`
                      : ""}
                  </p>
                  {ver.errorMessage && (
                    <p className="mt-1.5 rounded bg-red-50 p-1.5 text-[11px] text-red-800">
                      {ver.errorMessage}
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div className="border-t border-hairline pt-4">
              <button
                type="button"
                onClick={() => onRequestDeleteDocument(selectedDocument)}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                <Trash2 className="h-4 w-4" />
                Permanently Delete Document &amp; All Versions
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
