export function formatGeminiError(err: unknown): Error & { statusCode?: number } {
  const status =
    typeof (err as { status?: unknown })?.status === "number"
      ? (err as { status: number }).status
      : undefined;
  const raw = err instanceof Error ? err.message : String(err);

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return Object.assign(
      new Error(
        "Gemini API quota or rate limit exceeded (429). Wait a moment or add your own Gemini API key in Settings (BYOK)."
      ),
      { statusCode: 429 }
    );
  }
  if (status === 400 || status === 401 || status === 403 || /API_KEY_INVALID|permission/i.test(raw)) {
    return Object.assign(
      new Error(
        `Gemini API key was rejected (${status ?? 401}). Check your key in Settings (BYOK) or server .env.`
      ),
      { statusCode: 401 }
    );
  }
  if (status === 404) {
    return Object.assign(
      new Error(`Gemini model not found (404): ${raw.slice(0, 180)}`),
      { statusCode: 502 }
    );
  }
  return Object.assign(new Error(`Gemini API error: ${raw.slice(0, 220)}`), {
    statusCode: status && status >= 400 ? status : 502,
  });
}
