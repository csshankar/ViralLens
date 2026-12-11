"use client";

import { DocumentSummary } from "@virallens/shared";
import { FileUp, Layers, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

interface UploadModalProps {
  open: boolean;
  targetDocument?: DocumentSummary | null;
  onClose: () => void;
  onUploaded: (doc: DocumentSummary) => void;
}

export function UploadModal({
  open,
  targetDocument = null,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [duplicateMatch, setDuplicateMatch] = useState<DocumentSummary | null>(null);
  const [mode, setMode] = useState<"new" | "replace">("new");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setFile(null);
      setTitle(targetDocument ? targetDocument.title : "");
      setDuplicateMatch(null);
      setMode(targetDocument ? "replace" : "new");
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, targetDocument]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onDialogClose = () => {
      dialog.returnValue = "";
      if (open) onClose();
    };
    dialog.addEventListener("close", onDialogClose);
    return () => dialog.removeEventListener("close", onDialogClose);
  }, [open, onClose]);

  async function handleFileChange(selected: File | null) {
    setFile(selected);
    setError(null);
    if (!selected || targetDocument) return;

    const guessedTitle = selected.name.replace(/\.[^.]+$/, "");
    if (!title.trim()) {
      setTitle(guessedTitle);
    }

    try {
      const { match } = await api.checkDuplicate(title.trim() || guessedTitle);
      setDuplicateMatch(match);
      if (match) setMode("replace");
    } catch {
      // Ignore duplicate check failure
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError("Please select a document to upload.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      let doc: DocumentSummary;
      if (targetDocument) {
        const res = await api.uploadNewVersion(targetDocument.id, file);
        doc = res.document;
      } else if (duplicateMatch && mode === "replace") {
        const res = await api.uploadDocument(file, {
          replaceDocumentId: duplicateMatch.id,
        });
        doc = res.document;
      } else {
        const res = await api.uploadDocument(file, {
          title: title.trim() || undefined,
        });
        doc = res.document;
      }

      if (doc.latestVersion?.status === "failed") {
        setError(
          doc.latestVersion.errorMessage ||
            "Document could not be parsed cleanly. Check the file format or OCR requirement."
        );
        onUploaded(doc);
        setSubmitting(false);
        return;
      }

      onUploaded(doc);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="upload-modal-title"
      className="w-full max-w-lg rounded-xl border border-hairline bg-white p-0 shadow-xl"
    >
      <form onSubmit={handleSubmit} className="p-6">
        <div className="flex items-center justify-between">
          <h1
            id="upload-modal-title"
            className="text-lg font-semibold text-ink"
          >
            {targetDocument
              ? `Upload New Version of "${targetDocument.title}"`
              : "Upload Private Document"}
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upload dialog"
            className="rounded-lg p-1.5 text-ink-muted hover:bg-paper-muted hover:text-ink"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mt-1 text-xs text-ink-muted">
          Supports PDF (with table extraction), DOCX, XLSX, CSV, Markdown, and TXT.
          Indexed locally via EmbeddingGemma 2.
        </p>

        {targetDocument && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
            <Layers className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Uploading a new version immediately supersedes{" "}
              <strong className="font-mono-meta">
                v{targetDocument.activeVersion?.versionNumber ?? targetDocument.versionCount}
              </strong>{" "}
              so answers will never come from the outdated file.
            </span>
          </div>
        )}

        <div className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="doc-file-input"
              className="block text-sm font-medium text-ink"
            >
              Document file
            </label>
            <div className="mt-1.5 flex items-center justify-center rounded-lg border border-dashed border-hairline bg-paper px-4 py-6 hover:border-copper-600">
              <div className="text-center">
                <FileUp className="mx-auto h-7 w-7 text-ink-muted" />
                <div className="mt-2">
                  <input
                    id="doc-file-input"
                    type="file"
                    accept=".pdf,.docx,.xlsx,.csv,.md,.markdown,.txt"
                    onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                    className="block w-full text-xs text-ink-muted file:mr-3 file:rounded-md file:border file:border-hairline file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-ink hover:file:bg-paper-muted"
                  />
                </div>
                {file && (
                  <p className="font-mono-meta mt-2 text-xs font-medium text-ink">
                    {file.name} ({(file.size / 1024).toFixed(1)} KB)
                  </p>
                )}
              </div>
            </div>
          </div>

          {!targetDocument && (
            <div>
              <label
                htmlFor="doc-title-input"
                className="block text-sm font-medium text-ink"
              >
                Document title
              </label>
              <input
                id="doc-title-input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Vendor Master Services Agreement"
                className="mt-1 block w-full rounded-lg border border-hairline bg-white px-3 py-2 text-sm text-ink focus:border-copper-600 focus:outline-none focus:ring-1 focus:ring-copper-600"
              />
            </div>
          )}

          {!targetDocument && duplicateMatch && (
            <div className="rounded-lg border border-orange-200 bg-copper-50 p-3 text-xs text-ink">
              <p className="font-semibold">
                Existing document found: &ldquo;{duplicateMatch.title}&rdquo; (
                <span className="font-mono-meta">
                  v{duplicateMatch.activeVersion?.versionNumber ?? duplicateMatch.versionCount}
                </span>
                )
              </p>
              <div className="mt-2 space-y-1.5">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="dupMode"
                    checked={mode === "replace"}
                    onChange={() => setMode("replace")}
                  />
                  <span>
                    Upload as new version (supersedes old version immediately)
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="dupMode"
                    checked={mode === "new"}
                    onChange={() => setMode("new")}
                  />
                  <span>Keep as a separate document</span>
                </label>
              </div>
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          )}
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            autoFocus={!file}
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg border border-hairline bg-white px-4 py-2 text-sm font-medium text-ink hover:bg-paper-muted"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || !file}
            className="rounded-lg bg-copper-600 px-4 py-2 text-sm font-semibold text-white hover:bg-copper-700 disabled:opacity-50"
          >
            {submitting ? "Parsing & Indexing..." : "Upload & Index"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
