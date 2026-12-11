const configuredApiUrl = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");
const isLoopbackUrl = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configuredApiUrl);

export function getApiBase(): string {
  if (isLoopbackUrl) {
    if (process.env.VERCEL) return "";
    if (
      typeof window !== "undefined" &&
      window.location.hostname !== "localhost" &&
      window.location.hostname !== "127.0.0.1"
    ) {
      return "";
    }
  }
  return configuredApiUrl;
}
