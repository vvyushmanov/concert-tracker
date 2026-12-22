import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        background: "var(--background)",
        foreground: "var(--foreground)",
        shell: {
          DEFAULT: "var(--shell)",
          ink: "var(--shell-ink)",
          mute: "var(--shell-mute)",
          hover: "var(--shell-hover)",
          active: "var(--shell-active)",
          brand: "var(--shell-brand)",
        },
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        // Headings, dates and big numbers: condensed, like the concerts-page prototype.
        head: ["var(--font-head)", "Arial Narrow", "sans-serif"],
      },
      // The screen between the bars: a page as tall as what is visible, whatever the layout.
      height: { page: "calc(100dvh - var(--bar-top) - var(--bar-bottom))" },
      minHeight: { page: "calc(100dvh - var(--bar-top) - var(--bar-bottom))" },
    },
  },
  plugins: [],
};
export default config;
