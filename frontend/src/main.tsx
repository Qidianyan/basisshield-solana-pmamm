import "./polyfills";
import "./theme.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Dynamic import AFTER polyfills prevents Vite ESM import hoisting before globalThis.Buffer is set
import("./App").then(({ default: App }) => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
});
