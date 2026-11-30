// src/renderer/main.tsx

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import { FloatingLyricsWindow } from "./components/FloatingLyricsWindow.tsx";
import "./index.css";
import { initMochyApiBridge } from "./api/tauriBridge.ts";

initMochyApiBridge();

const windowKind =
  typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("window")
    : null;
const isFloatingLyrics = windowKind === "floating-lyrics";

if (isFloatingLyrics) {
  document.documentElement.classList.add("floating-transparent");
}

const rootElement = document.getElementById("root");
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      {isFloatingLyrics ? <FloatingLyricsWindow /> : <App />}
    </React.StrictMode>
  );
}
