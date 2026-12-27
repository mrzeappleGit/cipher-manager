import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { ConnectionGate } from "./components/ConnectionGate";
import { ignoreStrayPresses } from "./lib/strayPress";
import { initTheme } from "./lib/theme";
import "./index.css";

const App = React.lazy(() => import("./App"));

initTheme();
ignoreStrayPresses();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <HashRouter>
      <ConnectionGate>
        <React.Suspense fallback={<div className="p-6 text-muted">Opening Cipher…</div>}>
          <App />
        </React.Suspense>
      </ConnectionGate>
    </HashRouter>
  </React.StrictMode>
);

// Register the PWA service worker only in a real browser (not the Tauri
// webview, and not the baked snapshot page — its host has no /sw.js).
const isTauriShell = "__TAURI_INTERNALS__" in window;
const isSnapshotPage = "__CIPHER_SNAPSHOT__" in window;
if (!isTauriShell && !isSnapshotPage && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* installability is best-effort */
    });
  });
}
