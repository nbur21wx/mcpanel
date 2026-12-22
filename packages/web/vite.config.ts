import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const target = process.env.MCPANEL_PANEL_URL ?? "http://127.0.0.1:8080";
const wsTarget = target.replace(/^http/, "ws");

export default defineConfig({
  // Tailwind is here only for the vendored chart components; see charts.css.
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    // Bind explicitly so http://127.0.0.1:5173 works, not just localhost.
    // Set MCPANEL_WEB_HOST=0.0.0.0 to reach it from other devices.
    host: process.env.MCPANEL_WEB_HOST ?? "127.0.0.1",
    port: 5173,
    proxy: {
      "/ws": { target: wsTarget, ws: true },
      "/healthz": { target },
      // Without this, login and every API call 404 against the dev server.
      "/api": { target },
    },
  },
  preview: {
    host: process.env.MCPANEL_WEB_HOST ?? "127.0.0.1",
  },
});
