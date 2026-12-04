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

function injectIntoOpenDeepSeekTabs() {
  if (!chrome.scripting || !chrome.tabs || !chrome.tabs.query) return;
  try {
    chrome.tabs.query({ url: 'https://chat.deepseek.com/*' }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (let i = 0; i < tabs.length; i++) {
        const tab = tabs[i];
        if (!tab || typeof tab.id !== 'number' || tab.id < 0) continue;
        chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ['src/content/deepseek.css']
        }, () => { void chrome.runtime.lastError; });
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          files: ['src/content/deepseek-fetch.js']
        }, () => { void chrome.runtime.lastError; });
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: [
            'src/shared/context-engine.js',
            'src/shared/store.js',
            'src/content/deepseek.js'
          ]
        }, () => { void chrome.runtime.lastError; });
      }
    });
  } catch (_) {
    // Ignore
  }
}

chrome.runtime.onInstalled.addListener(() => {
  AIContextStore.ensureInitialized().catch(() => {});
  createContextMenu();
  injectIntoOpenDeepSeekTabs();
});

chrome.runtime.onStartup.addListener(() => {
  AIContextStore.ensureInitialized().catch(() => {});
  injectIntoOpenDeepSeekTabs();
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

  if (message.type === 'ENSURE_TAB_MOUNTED') {
    injectIntoOpenDeepSeekTabs();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
