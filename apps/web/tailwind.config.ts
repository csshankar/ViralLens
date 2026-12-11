import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      colors: {
        paper: {
          DEFAULT: "var(--paper)",
          muted: "var(--paper-muted)",
        },
        surface: "var(--surface)",
        ink: {
          DEFAULT: "var(--ink)",
          muted: "var(--ink-muted)",
        },
        hairline: "var(--hairline)",
        copper: {
          50: "var(--copper-50)",
          100: "var(--copper-100)",
          600: "var(--copper-600)",
          700: "var(--copper-700)",
        },
      },
    },
  },
  plugins: [],
};

export default config;
