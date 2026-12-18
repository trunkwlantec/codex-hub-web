import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  build: { rollupOptions: { input: { local: "index.html", portal: "portal.html" } } },
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4317",
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (out, req) => {
            if (
              req.headers.origin === "http://127.0.0.1:5173" ||
              req.headers.origin === "http://localhost:5173"
            )
              out.setHeader("origin", "http://127.0.0.1:4317");
          });
        },
      },
    },
  },
});
