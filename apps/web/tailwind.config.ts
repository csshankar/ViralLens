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
          DEFAULT: "#FAF8F5",
          muted: "#F3EFE8",
        },
        ink: {
          DEFAULT: "#1A171F",
          muted: "#5C5664",
        },
        hairline: "#E4DFD7",
        copper: {
          50: "#FFF7ED",
          100: "#FFEDD5",
          600: "#C2410C",
          700: "#9A3412",
        },
      },
    },
  },
  plugins: [],
};

export default config;
