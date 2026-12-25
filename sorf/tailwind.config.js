/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        void: "#121212",
        panel: "#1A1A1B",
        glass: "#1E1E20",
        ink: "#F4F4F5",
        mist: "#9B9BA3",
        iris: "#FFFFFF",
        "iris-dim": "#C7C7CC",
        violet: "#D4D4D8",
        ember: "#E5E5E7",
        "ember-dim": "#A1A1AA",
        "signal-teal": "#A1A1AA",
        hairline: "rgba(255,255,255,0.08)",
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      fontFamily: {
        display: ["Montserrat", "system-ui", "sans-serif"],
        accent: ["Montserrat", "system-ui", "sans-serif"],
        sans: ["Montserrat", "system-ui", "sans-serif"],
        mono: ["IBM Plex Mono", "ui-monospace", "monospace"],
      },
      fontSize: {
        "display-lg": ["32px", { lineHeight: "40px", letterSpacing: "0" }],
        "display-sm": ["22px", { lineHeight: "30px", letterSpacing: "0" }],
        body: ["14px", { lineHeight: "20px" }],
        "body-sm": ["13px", { lineHeight: "18px" }],
        label: ["11px", { lineHeight: "14px", letterSpacing: "0.04em" }],
        "mono-sm": ["12px", { lineHeight: "16px" }],
      },
      borderRadius: {
        sm: "8px",
        md: "14px",
        lg: "20px",
        hud: "26px",
        pill: "999px",
      },
      backdropBlur: {
        panel: "24px",
      },
      blur: {
        bloom: "90px",
      },
      boxShadow: {
        panel: "0 24px 60px -22px rgba(0, 0, 0, 0.7)",
        "inset-hairline": "inset 0 1px 0 rgba(255, 255, 255, 0.06)",
        orb: "0 18px 42px -12px rgba(80, 104, 220, 0.5)",
        focus: "0 0 0 3px rgba(143, 176, 255, 0.35)",
      },
      keyframes: {
        "fade-in": {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
        "slide-up": {
          "0%": { opacity: "0", transform: "translateY(8px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        "fade-in": "fade-in 180ms ease-out",
        "slide-up": "slide-up 180ms ease-out",
      },
    },
  },
  plugins: [],
}
