"use client";

import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const isRegister = mode === "register";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (isRegister) await api.register(name, email, password);
      else await api.login(email, password);
      router.push("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : isRegister ? "Account creation failed" : "Sign in failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-paper px-4">
      <div className="w-full max-w-md rounded-xl border border-hairline bg-white p-8">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-ink text-white">
            <ShieldCheck className="h-5 w-5 text-orange-400" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-ink">
              {isRegister ? "Create Account" : "Sign in to ViralLens"}
            </h1>
            <p className="text-xs text-ink-muted">
              {isRegister
                ? "Private, isolated document vault and verified Q&A."
                : "Your documents stay strictly isolated to your account."}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {isRegister && (
            <div>
              <label htmlFor="full-name" className="block text-sm font-medium text-ink">
                Full name
              </label>
              <input
                id="full-name"
                name="full-name"
                type="text"
                autoComplete="name"
                enterKeyHint="next"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-hairline bg-paper px-3 py-2 text-sm text-ink focus:border-copper-600 focus:bg-white focus:outline-none focus:ring-1 focus:ring-copper-600"
              />
            </div>
          )}

          <div>
            <label htmlFor="email" className="block text-sm font-medium text-ink">
              Email address
            </label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              spellCheck={false}
              enterKeyHint="next"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-hairline bg-paper px-3 py-2 text-sm text-ink focus:border-copper-600 focus:bg-white focus:outline-none focus:ring-1 focus:ring-copper-600"
            />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="password-input" className="block text-sm font-medium text-ink">
                {isRegister ? "Password (min 8 characters)" : "Password"}
              </label>
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="text-xs font-medium text-copper-700 hover:underline"
              >
                {showPassword ? "Hide password" : "Show password"}
              </button>
            </div>
            <input
              id="password-input"
              name={isRegister ? "new-password" : "current-password"}
              type={showPassword ? "text" : "password"}
              autoComplete={isRegister ? "new-password" : "current-password"}
              enterKeyHint="done"
              minLength={isRegister ? 8 : undefined}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-hairline bg-paper px-3 py-2 text-sm text-ink focus:border-copper-600 focus:bg-white focus:outline-none focus:ring-1 focus:ring-copper-600"
            />
          </div>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-copper-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-copper-700 disabled:opacity-50"
          >
            {submitting
              ? isRegister
                ? "Creating Account..."
                : "Signing In..."
              : isRegister
              ? "Create Account"
              : "Sign In"}
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-ink-muted">
          {isRegister ? "Already have an account? " : "Need a private workspace? "}
          <Link
            href={isRegister ? "/login" : "/register"}
            className="font-semibold text-copper-700 hover:underline"
          >
            {isRegister ? "Sign in" : "Create account"}
          </Link>
        </p>
      </div>
    </main>
  );
}
