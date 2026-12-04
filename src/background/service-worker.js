/**
 * Event-driven MV3 background service worker.
 * Zero polling, zero timers — sleeps immediately when idle to save RAM & battery.
 */
importScripts('../shared/context-engine.js', '../shared/store.js');

const CONTEXT_MENU_ID = 'ai-context-switch-save-selection';

function createContextMenu() {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: 'Save selection to AI Context Switch',
        contexts: ['selection'],
        documentUrlPatterns: ['https://chat.deepseek.com/*']
      }, () => {
        // Ignore duplicate/creation warnings safely
        void chrome.runtime.lastError;
      });
    });
  } catch (_) {
    // Ignore if unavailable
  }
}

chrome.runtime.onInstalled.addListener(() => {
  AIContextStore.ensureInitialized().catch(() => {});
  createContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  AIContextStore.ensureInitialized().catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !info.selectionText) return;
  const text = info.selectionText.trim();
  if (!text) return;

  AIContextStore.addMemoryToProfile(null, {
    title: 'Saved Selection',
    content: text
  }).then((res) => {
    if (tab && typeof tab.id === 'number' && tab.id >= 0) {
      const msg = res.added
        ? 'Saved selection to active profile'
        : 'Already exists in active profile';
      chrome.tabs.sendMessage(tab.id, { type: 'SHOW_TOAST', text: msg }, () => {
        void chrome.runtime.lastError;
      });
    }
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'ENSURE_INITIALIZED') {
    AIContextStore.ensureInitialized()
      .then((state) => sendResponse({ ok: true, state }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});
