"use client";

import { KeyRound, Monitor, Moon, Sun, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getStoredGeminiKey, HealthResponse, setStoredGeminiKey, api } from "@/lib/api";

export type ThemePreference = "system" | "light" | "dark";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: (hasByok: boolean) => void;
}

function readStoredTheme(): ThemePreference {
  try {
    const val = window.localStorage.getItem("color-scheme");
    return val === "light" || val === "dark" ? val : "system";
  } catch {
    return "system";
  }
}

function applyTheme(pref: ThemePreference): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const content = pref === "system" ? "light dark" : pref;
  if (meta) meta.content = content;
  try {
    if (pref === "system") window.localStorage.removeItem("color-scheme");
    else window.localStorage.setItem("color-scheme", pref);
  } catch {
    // Ignore storage restriction
  }
}

export function SettingsModal({ open, onClose, onSaved }: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [theme, setTheme] = useState<ThemePreference>("system");
  const [systemDark, setSystemDark] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<HealthResponse | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    setTheme(readStoredTheme());
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const onMqChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "color-scheme") {
        const next = readStoredTheme();
        setTheme(next);
        const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
        if (meta) meta.content = next === "system" ? "light dark" : next;
      }
    };
    mq.addEventListener("change", onMqChange);
    window.addEventListener("storage", onStorage);
    return () => {
      mq.removeEventListener("change", onMqChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setTheme(readStoredTheme());
      setApiKey(getStoredGeminiKey());
      setShowKey(false);
      setTestResult(null);
      setTestError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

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

  function handleSelectTheme(next: ThemePreference) {
    setTheme(next);
    applyTheme(next);
  }

  function handleSaveKey(e: React.FormEvent) {
    e.preventDefault();
    setStoredGeminiKey(apiKey);
    onSaved(Boolean(apiKey.trim()));
    onClose();
  }

  function handleClearKey() {
    setApiKey("");
    setStoredGeminiKey("");
    setTestResult(null);
    setTestError(null);
    onSaved(false);
  }

  async function handleTestQuota() {
    setTesting(true);
    setTestError(null);
    try {
      const res = await api.verifyHealth(apiKey);
      setTestResult(res);
    } catch (err) {
      setTestResult(null);
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  }

  const themeOptions: Array<{ id: ThemePreference; label: string; icon: React.ReactNode }> = [
    {
      id: "system",
      label: `System (${systemDark ? "Currently dark" : "Currently light"})`,
      icon: <Monitor className="h-3.5 w-3.5" />,
    },
    { id: "light", label: "Light", icon: <Sun className="h-3.5 w-3.5" /> },
    { id: "dark", label: "Dark", icon: <Moon className="h-3.5 w-3.5" /> },
  ];

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="settings-modal-title"
      className="w-full max-w-md rounded-xl border border-hairline bg-surface p-0 text-ink shadow-xl"
    >
      <form onSubmit={handleSaveKey} className="p-6">
        <div className="flex items-center justify-between">
          <h1 id="settings-modal-title" className="text-lg font-semibold text-ink">
            Workspace Settings
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings dialog"
            className="rounded-lg p-1.5 text-ink-muted hover:bg-paper-muted hover:text-ink"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Appearance */}
        <div className="mt-5">
          <p className="font-mono-meta text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
            Appearance
          </p>
          <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
            {themeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectTheme(opt.id)}
                aria-pressed={theme === opt.id}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                  theme === opt.id
                    ? "border-copper-600 bg-copper-50 text-copper-700"
                    : "border-hairline bg-paper text-ink-muted hover:text-ink"
                }`}
              >
                {opt.icon}
                <span className="truncate">{opt.id === "system" ? "System" : opt.label}</span>
              </button>
            ))}
          </div>
          {theme === "system" && (
            <p className="mt-1.5 text-[11px] text-ink-muted">
              Following OS preference (Currently {systemDark ? "dark" : "light"}).
            </p>
          )}
        </div>

        {/* BYOK Gemini Key */}
        <div className="mt-6 border-t border-hairline pt-5">
          <div className="flex items-center justify-between">
            <label htmlFor="byok-gemini-key" className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <KeyRound className="h-4 w-4 text-copper-700" />
              Bring Your Own Gemini API Key (BYOK)
            </label>
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              className="text-xs font-medium text-copper-700 hover:underline"
            >
              {showKey ? "Hide" : "Show"}
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            Optional. Stored only in this browser&apos;s <span className="font-mono-meta">localStorage</span> and sent per request via{" "}
            <span className="font-mono-meta">X-Gemini-Api-Key</span> for embeddings and Q&amp;A. Leave blank to use the server key.
          </p>
          <input
            id="byok-gemini-key"
            type={showKey ? "text" : "password"}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="AIza..."
            className="font-mono-meta mt-2.5 block w-full rounded-lg border border-hairline bg-paper px-3 py-2 text-xs text-ink focus:border-copper-600 focus:bg-surface focus:outline-none focus:ring-1 focus:ring-copper-600"
          />
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleTestQuota}
              disabled={testing}
              className="rounded-lg border border-hairline bg-paper px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-muted disabled:opacity-50"
            >
              {testing ? "Testing AI & services..." : "Test Key & Quota"}
            </button>
            <span className="text-[11px] text-ink-muted">
              Runs live Gemini embed + chat check
            </span>
          </div>
          {testError && (
            <p className="badge-err mt-2 rounded-lg border px-2.5 py-2 text-xs">
              {testError}
            </p>
          )}
          {testResult && (
            <div className="mt-2 space-y-1 rounded-lg border border-hairline bg-paper p-2.5 text-[11px]">
              {[
                { label: "Parser", s: testResult.services.parser },
                { label: "Embeddings", s: testResult.services.embeddings },
                { label: "Chat LLM", s: testResult.services.llm },
              ].map((item) => (
                <div key={item.label} className="flex items-start justify-between gap-2">
                  <span className="font-semibold text-ink">{item.label}</span>
                  <span
                    className={`text-right ${
                      item.s.ok ? "text-ink-muted" : "text-red-500 font-medium"
                    }`}
                  >
                    {item.s.detail}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleClearKey}
            disabled={!apiKey}
            className="rounded-lg border border-hairline bg-paper px-3 py-2 text-xs font-medium text-ink-muted hover:bg-paper-muted hover:text-ink disabled:opacity-40"
          >
            Clear Key
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-hairline bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-paper-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-copper-600 px-4 py-2 text-sm font-semibold text-white hover:bg-copper-700"
            >
              Save
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
