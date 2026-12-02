import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // @metamask/connect-stellar (pulled in by stellar-wallets-kit >= 2.8) imports the kit
      // under its npm name "@creit.tech/..." but doesn't declare it as a dependency. We install
      // the kit from JSR as "@creit-tech/...", so point the npm name at it. ModuleType lives in /types.
      "@creit.tech/stellar-wallets-kit": "@creit-tech/stellar-wallets-kit/types",
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
  },
});
