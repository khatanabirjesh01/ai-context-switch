# AI Context Switch

> **Status:** **v1 Ready (Chromium MV3 + DeepSeek)** — Ultra-lightweight, zero-dependency implementation built for low RAM and zero idle CPU/thermal overhead.

A **local-first browser extension** that acts as a toggleable **Context Switch** and persistent local knowledge base for stateless AI web interfaces — starting with **DeepSeek** (`chat.deepseek.com`), built Chromium-first with cross-browser support planned for **Safari**.

---

## 1. What This Project Is About

Stateless AI chat interfaces — especially **DeepSeek** — lose track of who you are across new conversations and long threads. Every time you start a new chat, you end up repeating your identity, constraints, active priorities, and ongoing projects.

**AI Context Switch** solves this at the browser layer:

- **Turn it ON:** Injects a compact, relevance-filtered context block from your local browser storage (`chrome.storage.local`) when you send prompts on DeepSeek.
- **Turn it OFF:** Leaves DeepSeek completely untouched for a clean session.
- **Switch Profiles:** Swap between isolated memory profiles (e.g., *Core & Daily*, *Study & CS*, *Fitness & Diet*) in one click.
- **Increment Knowledge Over Time:** Save new facts while chatting via `/remember`, highlighted text, or 1-click session distillation.

---

## 2. Low-RAM & Zero-Heating Design (v1)

Built specifically to avoid stressing memory or heating laptops:

- **Zero dependencies / zero build bloat:** Pure vanilla JS, HTML, and CSS (no React, no WASM vector DB, no background daemon).
- **Zero background polling:** The MV3 service worker (`src/background/service-worker.js`) is strictly event-driven and sleeps when idle.
- **Zero streaming DOM observers:** The content script (`src/content/deepseek.js`) runs **only** on `https://chat.deepseek.com/*` and does **not** attach `MutationObserver` loops during AI token streaming. It only wakes on submit/key events or explicit button clicks.
- **Zero-dependency `chrome.storage.local`:** Direct local JSON storage accessible across the popup, service worker, and DeepSeek tab, paired with 1-click **JSON / Markdown export & import**.

---

## 3. How to Install & Run (Chromium Browsers)

Works on **Chrome, Brave, Edge, Arc, and Vivaldi**:

1. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this repository folder.
4. *(Optional personal seed)* Copy `seed-profile.example.json` to `local-seed.json` (already gitignored) before loading if you want a pre-populated local profile on first run, or import `.json` / `.md` from the popup under **Settings & Files**.
5. Visit `https://chat.deepseek.com/` and use the top-right `CS` floating pill (starts **Locked** so it won't move accidentally; click **Locked** to unlock into **Move** mode, drag to adjust position, then click **Move** to lock it back).

---

## 4. How Context Fetching & Incrementing Works

```mermaid
flowchart LR
    U["User on chat.deepseek.com"] -->|"Enter / Send"| CS["DeepSeek Content Script (Submit Hook)"]
    CS -->|"Switch ON: Score & Budget"| CE["Context Engine"]
    CE <-->|"Read / Write Active Profile"| DB["chrome.storage.local"]
    CE -->|"Compact Context Block"| CS
    U -->|"/remember or Highlight or Distill"| CS
    CS -->|"Increment Facts"| DB
    UI["Extension Popup"] <-->|"Manage Profiles & JSON/MD Export"| DB
```

### Smart Fetching & Invisible Delivery (`src/shared/context-engine.js`, `src/content/deepseek-fetch.js`)
- **Invisible Mode (Default):** Intercepts outgoing `/api/.../chat` `fetch` calls in the page context so your input box and sent chat bubbles stay completely clean while DeepSeek silently receives your background context. (Can be switched back to **Visible** mode in **Settings & Files**.)
- **Turn 1 (New Chat):** Injects **Pinned** core facts + top keyword-matched contextual memories within `maxContextChars` (default `1400` chars).
- **Turns 2..N:** Skips repeating already-injected facts in the same thread to save tokens, only injecting newly relevant memories if your prompt shifts topic.
- **Drift Refresh:** Every `driftInterval` turns (default `10`), automatically re-injects a concise `[AI Context Refresh]` reminder.

### Incrementing Knowledge
- **`/remember <fact> #tag`:** Type directly in DeepSeek's chat box and hit Enter—intercepted locally without sending a prompt.
- **Highlight & Save:** Select text on DeepSeek, right-click **Save selection to AI Context Switch** (or use the floating pill).
- **Distill Session:** Click **Insert Distill Prompt** in the floating pill, send it, then click **Import Distilled Facts** to save `[MEMORY_UPDATE]` bullets into `chrome.storage.local`.
- **Popup Editor:** Add, search, pin/unpin, delete, switch profiles, and export/import `.json` or `.md` files.

---

## 5. Project Structure

```text
manifest.json                  # Chromium MV3 manifest (scoped to chat.deepseek.com)
seed-profile.example.json      # Public template for initial local seed schema
icons/                         # Minimal PNG toolbar icons
src/
  shared/context-engine.js     # Pure scoring, budget fitting, /remember & Markdown parsers
  shared/store.js              # chrome.storage.local wrapper & first-run seed loader
  background/service-worker.js # Event-driven context menu & init worker
  content/deepseek-fetch.js    # Page-world fetch hook for invisible context delivery
  content/deepseek.js          # Content script, SPA tracker, Shadow DOM toggle pill
  content/deepseek.css         # Minimal host positioning
  popup/popup.{html,css,js}    # Profile switcher, memory CRUD, settings, JSON/MD export
tests/
  context-engine.test.js       # Unit tests (runnable via macOS jsc or Node)
```

> **Privacy Note:** `local-seed.json` and `*.local.*` backups are listed in `.gitignore` so personal seed profiles stay strictly on your local machine and are never pushed to GitHub.

### Running Unit Tests

```bash
# macOS JavaScriptCore
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc tests/context-engine.test.js

# Or Node.js
node tests/context-engine.test.js
```

---

## 6. Next Milestones

- **Live DeepSeek QA & Selector Hardening:** Continue verifying DeepSeek DOM/API changes across updates.
- **Safari Packaging:** Wrap the WebExtension via `xcrun safari-web-extension-converter` for macOS Safari.
- **Additional Site Adapters:** Modularize beyond DeepSeek to ChatGPT, Claude, or Gemini if needed.
