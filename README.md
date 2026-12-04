# Stateless AI Context Switch Extension

> **Status:** Planning & Architecture Phase (documentation-only initialization; extension source files are not generated yet).

A **local-first browser extension** that acts as a toggleable **Context Switch** and persistent local knowledge base for stateless AI web interfaces — starting with **DeepSeek** (`chat.deepseek.com`), built Chromium-first with cross-browser support planned for **Safari** and other browsers.

---

## 1. What This Project Is About

Many web-based AI chat interfaces — especially **DeepSeek** — behave as stateless sessions or lose track of who you are across new conversations and long threads. Every time you open a fresh chat (or when a thread gets long), you end up repeating:

- Who you are, your background, and your preferred tone/style
- Your technical stack, workflow, and constraints
- Ongoing project details, decisions, and history

This project solves that by introducing a **browser-level Context Switch**:

- **Turn it ON:** The extension reads relevant context from a persistent local database stored on your computer and injects a compact context payload into your AI conversation automatically (or on demand).
- **Turn it OFF:** The AI receives zero injected context, giving you a clean, uninfluenced session.
- **Switch Profiles:** Maintain separate context workspaces (for example: *Personal*, *Work*, *Specific Project*) and swap active context without mixing unrelated memories.
- **Increment Knowledge Over Time:** As you chat, new preferences, facts, and project updates can be captured and incrementally saved back into your local database.

---

## 2. How It Helps

| Pain Point | How This Extension Helps |
| :--- | :--- |
| **Repeatedly re-introducing yourself** | Core identity, preferences, and active project notes are automatically available in new DeepSeek chats when the switch is ON. |
| **Context drift in long conversations** | Tracks conversation length/turns and allows periodic or one-click context refresh so the model doesn't forget key facts mid-thread. |
| **Privacy & vendor lock-in** | Your memory lives **locally on your own computer**, not inside a proprietary AI provider's cloud memory feature. |
| **Noisy mixed-up memories** | Separate profiles/tags and an explicit **ON/OFF Context Switch** keep work, personal, and experimental chats cleanly isolated. |
| **Browser portability** | Designed around WebExtension standards (Manifest V3), prioritizing **Chromium** browsers (Chrome, Brave, Edge, Arc, Vivaldi) while keeping a clean path to **Safari**. |

---

## 3. How We Will Achieve It (Architecture Overview)

Because a browser extension cannot modify DeepSeek's server-side weights or hidden backend system prompt, it operates at the **browser UI and prompt-submission layer**:

```mermaid
flowchart LR
    U["User in AI Chat (e.g. DeepSeek)"] -->|"Prompts & Replies"| CS["Content Script + Site Adapter"]
    CS -->|"Switch ON: Request Context"| CE["Context Engine"]
    CE -->|"Query Profile & Relevant Facts"| DB["Local Knowledge DB (On-Computer)"]
    DB -->|"Ranked Memory Snippet"| CE
    CE -->|"Prepend Compact Context"| CS
    CS -->|"Capture / Increment Knowledge"| KE["Knowledge Extractor"]
    KE -->|"Save Atomic Facts & Updates"| DB
    UI["Extension Popup / Side Panel"] <-->|"Toggle Switch, Switch Profiles, Edit & Export"| DB
```

### Core Capabilities

1. **Toggleable Context Switch & Profiles**
   - A simple **ON / OFF** switch plus profile selector (*Default*, *Work*, *Coding*, etc.) inside the extension UI.
   - Visual indicator on the AI chat page showing whether context injection is active and which profile is armed.

2. **Incremental Local Knowledge Base**
   - Stores structured atomic facts (identity, preferences, project state, rules) rather than dumping raw unedited chat logs.
   - Supports multiple capture paths:
     - **Quick-Save / Highlight:** Select text on the page or type a quick note (`/remember ...`) to store a fact immediately.
     - **Profile Editor:** View, edit, tag, pin, or delete stored context entries anytime.
     - **Incremental Extraction:** Distill new facts from completed chat turns into small, reusable memory items (via lightweight rules, manual confirmation, or optional local-LLM assistance).

3. **Smart Context Injection (Without Prompt Bloat)**
   - **First-Turn Injection:** Injects core profile + relevant context when starting a new conversation so you don't repeat the full payload on every message.
   - **Relevance Filtering:** Matches stored facts against the active profile, tags, and current prompt keywords so only useful context is included within a configurable token/character budget.
   - **Drift Refresh:** Tracks conversation state per thread ID so long chats can re-inject a concise reminder when needed.

4. **Local Database Stored on Your Computer**
   - **Phase 1 (Zero-Setup Browser Storage):** Uses `IndexedDB` + `browser.storage.local` inside your local browser profile, paired with human-readable **JSON / Markdown export & import** for backups and portability.
   - **Phase 2 (Optional Shared Disk / SQLite Bridge):** Connects via Native Messaging or a lightweight local companion service to store memories directly as local files (`.md` / `.json` / SQLite) in a folder on your machine—allowing Chromium browsers and Safari to share the exact same knowledge base.

---

## 4. How to Implement It (Roadmap & Modular Design)

To keep the extension maintainable and cross-browser friendly, the future implementation will be split into five decoupled modules:

### Planned Module Breakdown

1. **Cross-Browser Extension Shell (`Manifest V3`)**
   - Uses standard WebExtension APIs behind a thin browser abstraction layer so Chromium-specific APIs (like Chrome `Side Panel`) degrade gracefully to popup/in-page drawer UI in Safari.
2. **Site Adapter Layer (Starting with DeepSeek)**
   - Isolates all DOM selectors, React-compatible input updates, message observers, and thread ID detection inside site-specific adapters (starting with `chat.deepseek.com`), making it easy to fix UI changes or add ChatGPT, Claude, or Gemini later.
3. **Storage Adapter (`Local DB`)**
   - Defines a single storage interface for profiles, memory records, tags, pinned rules, and conversation injection state—backed first by `IndexedDB` and extensible to a disk/SQLite native bridge later.
4. **Context & Retrieval Engine**
   - Handles prompt enrichment: selects pinned core facts + top relevant memories within a size cap, formats a clean context header, and tracks whether a thread has already received initial context.
5. **Context Switch UI**
   - Minimal, fast interface to flip the **Context Switch ON/OFF**, switch profiles, inspect what context will be sent, review newly captured knowledge before/after saving, and export/import the local database.

### Phased Rollout Plan

- **Milestone 1 — Chromium + DeepSeek MVP**
  - Manifest V3 extension for Chromium browsers (Chrome, Brave, Edge, Arc).
  - DeepSeek site adapter (`chat.deepseek.com`) with Context Switch ON/OFF toggle.
  - Local `IndexedDB` store for user profile + manual/quick-save facts and first-message injection.
- **Milestone 2 — Incremental Knowledge & Smart Retrieval**
  - Highlight-to-save and `/remember` capture workflows.
  - Relevance scoring + character/token budget control + long-chat drift refresh.
  - One-click JSON / Markdown export & import.
- **Milestone 3 — Safari Support & Shared Local Disk DB**
  - Wrap WebExtension via `xcrun safari-web-extension-converter` for Safari on macOS.
  - Optional local companion / Native Messaging bridge for file-backed Markdown/SQLite storage shared across browsers, plus optional local LLM (e.g., Ollama) summarization.
  - Additional site adapters beyond DeepSeek.

---

## 5. Repository Status

- **Current contents:** Architecture and implementation overview (`README.md` only).
- **Next step:** Finalize storage preference (browser-only `IndexedDB` vs. local disk companion) and knowledge-capture workflow before scaffolding the Chromium extension source files.
