/**
 * Ultra-lightweight DeepSeek adapter for AI Context Switch.
 * - Zero background polling and zero streaming MutationObserver.
 * - React-safe textarea / contenteditable wrapping on submit.
 * - Supports /remember <fact> #tag, context switching, and on-demand distill.
 */
(function () {
  'use strict';

  if (typeof window.__aicsCleanup === 'function') {
    window.__aicsCleanup();
  }

  const Engine = window.AIContextEngine;
  const Store = window.AIContextStore;

  const DISTILL_PROMPT = [
    'Before ending, list 3-5 durable new facts about me, my constraints, preferences, or current project goals learned in this chat.',
    'Format strictly as:',
    '[MEMORY_UPDATE]',
    '- **Topic:** Concise standalone fact',
    '[/MEMORY_UPDATE]'
  ].join('\n');

  let cachedState = null;
  let isBypassingSubmit = false;
  let isExpanded = false;
  let toastTimer = null;

  // Bounded per-thread injection cache (max 25 threads to keep RAM flat)
  const threadCache = new Map();
  let lastRootInjection = null;
  let lastSeenPath = location.pathname;

  // Shadow DOM UI refs
  let hostEl = null;
  let shadowRoot = null;
  let wrapEl = null;
  let pillEl = null;
  let dragHandleEl = null;
  let toggleBtnEl = null;
  let profileBtnEl = null;
  let lockBtnEl = null;
  let expandBtnEl = null;
  let panelEl = null;
  let toastEl = null;
  let activeDragCleanup = null;

  function loadInitialState() {
    ensureWidgetMounted();
    Store.getState()
      .then((state) => {
        cachedState = state;
        renderWidget();
      })
      .catch(() => {
        cachedState = cachedState || Engine.createDefaultState();
        renderWidget();
      });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[Store.STORAGE_KEY]) return;
    cachedState = Engine.normalizeState(changes[Store.STORAGE_KEY].newValue);
    renderWidget();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'SHOW_TOAST' && msg.text) {
      showToast(msg.text);
    }
  });

  function isElementVisible(el, minW, minH) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= (minW || 12) && rect.height >= (minH || 12);
  }

  function findComposerInput(preferredEl) {
    if (preferredEl && (preferredEl.tagName === 'TEXTAREA' || preferredEl.isContentEditable)) {
      if (!hostEl || !hostEl.contains(preferredEl)) return preferredEl;
    }

    const textareas = Array.from(document.querySelectorAll('textarea'));
    const visibleTextareas = textareas.filter((ta) => isElementVisible(ta, 80, 20) && !ta.readOnly && !ta.disabled);
    if (visibleTextareas.length > 0) {
      visibleTextareas.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
      return visibleTextareas[0];
    }

    const editables = Array.from(document.querySelectorAll('[contenteditable="true"]'))
      .filter((el) => isElementVisible(el, 80, 20) && (!hostEl || !hostEl.contains(el)));
    if (editables.length > 0) {
      editables.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
      return editables[0];
    }
    return null;
  }

  function getInputText(inputEl) {
    if (!inputEl) return '';
    if (inputEl.tagName === 'TEXTAREA') return inputEl.value || '';
    return inputEl.innerText || inputEl.textContent || '';
  }

  function setInputText(inputEl, nextText) {
    if (!inputEl) return;
    if (inputEl.tagName === 'TEXTAREA') {
      const prevValue = inputEl.value;
      const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
      if (descriptor && descriptor.set) {
        descriptor.set.call(inputEl, nextText);
      } else {
        inputEl.value = nextText;
      }
      // Reset React's internal _valueTracker so React detects the programmatic change
      try {
        if (inputEl._valueTracker && typeof inputEl._valueTracker.setValue === 'function') {
          inputEl._valueTracker.setValue(prevValue === nextText ? '' : prevValue);
        }
      } catch (_) {
        // Ignore
      }
      inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: nextText }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    inputEl.focus();
    inputEl.textContent = nextText;
    inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, data: nextText, inputType: 'insertText' }));
  }

  function isDisabledButton(btn) {
    if (!btn) return true;
    if (btn.disabled) return true;
    if (btn.getAttribute('aria-disabled') === 'true') return true;
    const style = window.getComputedStyle(btn);
    if (style.pointerEvents === 'none' || style.cursor === 'not-allowed') return true;
    return false;
  }

  function isToolbarUtilityButton(btn) {
    const label = [
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.getAttribute('data-testid') || '',
      btn.textContent || ''
    ].join(' ').toLowerCase();

    return /\b(deepthink|think|reason|r1|search|web|attach|upload|file|image|mic|voice|stop|cancel|pause|new chat)\b/.test(label);
  }

  function isExplicitSendButton(btn) {
    const label = [
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.getAttribute('data-testid') || '',
      btn.className || ''
    ].join(' ').toLowerCase();
    if (btn.getAttribute('type') === 'submit') return true;
    return /\b(send|submit)\b/.test(label);
  }

  function findComposerContainer(inputEl) {
    if (!inputEl) return null;
    const form = inputEl.closest('form');
    if (form) return form;
    let best = inputEl.parentElement;
    let node = inputEl.parentElement;
    for (let depth = 0; depth < 6 && node && node !== document.body && node !== document.documentElement; depth++) {
      const rect = node.getBoundingClientRect();
      if (rect.height > 420) break;
      if (rect.width >= 200) {
        best = node;
      }
      node = node.parentElement;
    }
    return best;
  }

  function collectActionButtons(container) {
    if (!container) return [];
    const found = new Set();
    const semantic = container.querySelectorAll('button, [role="button"], [tabindex]');
    for (let i = 0; i < semantic.length; i++) {
      found.add(semantic[i]);
    }
    // Also detect clickable div icon buttons that lack role="button"
    const svgs = container.querySelectorAll('svg');
    for (let i = 0; i < svgs.length; i++) {
      let cur = svgs[i].parentElement;
      for (let depth = 0; depth < 3 && cur && cur !== container; depth++) {
        const rect = cur.getBoundingClientRect();
        if (rect.width >= 14 && rect.width <= 96 && rect.height >= 14 && rect.height <= 64) {
          if (window.getComputedStyle(cur).cursor === 'pointer') {
            found.add(cur);
            break;
          }
        }
        cur = cur.parentElement;
      }
    }

    return Array.from(found).filter((el) => {
      if (hostEl && hostEl.contains(el)) return false;
      if (el.querySelector && el.querySelector('textarea')) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width > 160 || rect.height > 80) return false;
      return isElementVisible(el, 14, 14) && !isDisabledButton(el);
    });
  }

  function findSendButton(inputEl) {
    const container = findComposerContainer(inputEl);
    if (!container) return null;
    const buttons = collectActionButtons(container);

    for (let i = 0; i < buttons.length; i++) {
      if (isExplicitSendButton(buttons[i]) && !isToolbarUtilityButton(buttons[i])) {
        return buttons[i];
      }
    }

    // Fallback: rightmost bottom-right icon button inside composer that is not a known mode toggle
    const candidates = buttons.filter((b) => !isToolbarUtilityButton(b) && b.querySelector && b.querySelector('svg'));
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      if (Math.abs(rb.bottom - ra.bottom) > 12) return rb.bottom - ra.bottom;
      return rb.right - ra.right;
    });
    return candidates[0];
  }

  function findClickedActionButton(target, container) {
    if (!target || !container) return null;
    const semantic = target.closest ? target.closest('button, [role="button"], [tabindex]') : null;
    if (semantic && container.contains(semantic)) return semantic;
    const buttons = collectActionButtons(container);
    for (let i = 0; i < buttons.length; i++) {
      if (buttons[i] === target || buttons[i].contains(target)) {
        return buttons[i];
      }
    }
    return null;
  }

  function getSendButtonTarget(target, inputEl) {
    const container = findComposerContainer(inputEl);
    if (!container || !container.contains(target)) return null;

    const btn = findClickedActionButton(target, container);
    if (!btn || isDisabledButton(btn)) return null;
    if (hostEl && hostEl.contains(btn)) return null;
    if (isToolbarUtilityButton(btn)) return null;
    if (isExplicitSendButton(btn)) return btn;

    const detectedSend = findSendButton(inputEl);
    return detectedSend === btn ? btn : null;
  }

  function syncThreadPathState() {
    const currentPath = location.pathname;
    if (currentPath !== lastSeenPath) {
      if (currentPath === '/' || currentPath === '/new') {
        lastRootInjection = null;
      } else if (lastRootInjection && !threadCache.has(currentPath)) {
        const ageMs = Date.now() - lastRootInjection.timestamp;
        if (ageMs < 15 * 60 * 1000) {
          setThreadState(currentPath, {
            turnCount: lastRootInjection.turnCount,
            injectedIds: Array.from(lastRootInjection.injectedIds)
          });
        }
        lastRootInjection = null;
      }
      lastSeenPath = currentPath;
    }
  }

  function getThreadKey() {
    syncThreadPathState();
    return location.pathname || '/';
  }

  function getThreadState(key) {
    return threadCache.get(key) || null;
  }

  function setThreadState(key, state) {
    if (threadCache.has(key)) {
      threadCache.delete(key);
    }
    threadCache.set(key, state);
    if (threadCache.size > 25) {
      const oldestKey = threadCache.keys().next().value;
      threadCache.delete(oldestKey);
    }
  }

  function recordInjection(threadKey, selectedMemories, nextTurnCount) {
    const prev = getThreadState(threadKey);
    const mergedIds = new Set(prev && Array.isArray(prev.injectedIds) ? prev.injectedIds : []);
    for (let i = 0; i < selectedMemories.length; i++) {
      mergedIds.add(selectedMemories[i].id);
    }
    const nextState = {
      turnCount: nextTurnCount,
      injectedIds: Array.from(mergedIds)
    };
    setThreadState(threadKey, nextState);
    if (threadKey === '/' || threadKey === '/new') {
      lastRootInjection = {
        timestamp: Date.now(),
        turnCount: nextTurnCount,
        injectedIds: Array.from(mergedIds)
      };
    }
  }

  function handleRememberShortcut(rawText, inputEl) {
    const parsed = Engine.parseRememberCommand(rawText);
    if (!parsed.matched) return false;

    setInputText(inputEl, '');
    Store.addMemoryToProfile(null, {
      title: parsed.title,
      content: parsed.content,
      tags: parsed.tags,
      pinned: false
    }).then((res) => {
      cachedState = res.state;
      renderWidget();
      if (res.added) {
        showToast(`Saved: "${parsed.content.slice(0, 36)}${parsed.content.length > 36 ? '...' : ''}"`);
      } else if (res.duplicate) {
        showToast('Already saved in active profile');
      }
    }).catch(() => {
      showToast('Failed to save note');
    });
    return true;
  }

  function triggerResubmit(inputEl, sendBtn) {
    isBypassingSubmit = true;
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        try {
          const activeBtn = sendBtn && sendBtn.isConnected && !isDisabledButton(sendBtn)
            ? sendBtn
            : findSendButton(inputEl);
          if (activeBtn) {
            activeBtn.click();
          } else {
            inputEl.focus();
            inputEl.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true
            }));
          }
        } finally {
          window.setTimeout(() => {
            isBypassingSubmit = false;
          }, 50);
        }
      }, 45);
    });
  }

  function computePromptEnrichment(rawText, state) {
    if (!state || !state.enabled) return null;
    if (Engine.hasContextMarker(rawText)) return null;

    const profile = Store.getActiveProfile(state);
    if (!profile) return null;

    const threadKey = getThreadKey();
    const threadState = getThreadState(threadKey);
    const result = Engine.selectContextMemories({
      profile,
      promptText: rawText,
      mode: state.injectionMode,
      threadState,
      maxContextChars: state.maxContextChars,
      driftInterval: state.driftInterval,
      forceManual: false
    });

    if (!result.shouldInject) {
      if (state.injectionMode === 'smart') {
        const prev = getThreadState(threadKey) || { turnCount: 0, injectedIds: [] };
        setThreadState(threadKey, {
          turnCount: result.nextTurnCount,
          injectedIds: prev.injectedIds
        });
        if (threadKey === '/' || threadKey === '/new') {
          lastRootInjection = {
            timestamp: Date.now(),
            turnCount: result.nextTurnCount,
            injectedIds: prev.injectedIds.slice()
          };
        }
      }
      return null;
    }

    const wrapped = Engine.wrapPromptWithContext(result.text, rawText);
    recordInjection(threadKey, result.selected, result.nextTurnCount);
    return {
      wrapped,
      count: result.selected.length,
      chars: result.text.length,
      isRefresh: result.isRefresh
    };
  }

  function maybeInjectAndIntercept(e, inputEl, sendBtn) {
    if (!inputEl) return false;
    const rawText = getInputText(inputEl);
    if (!rawText || !rawText.trim()) return false;

    if (handleRememberShortcut(rawText, inputEl)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return true;
    }

    if (!cachedState || !cachedState.enabled) return false;
    if (cachedState.deliveryMode !== 'visible') return false;

    const enriched = computePromptEnrichment(rawText, cachedState);
    if (!enriched) return false;

    e.preventDefault();
    e.stopImmediatePropagation();

    setInputText(inputEl, enriched.wrapped);
    const actionWord = enriched.isRefresh ? 'Refreshed' : 'Injected';
    showToast(`${actionWord} ${enriched.count} items (${enriched.chars} chars)`);
    triggerResubmit(inputEl, sendBtn);
    return true;
  }

  async function onWindowMessage(event) {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.__aics !== 'ENRICH_REQ' || !msg.reqId) return;

    let enrichedPrompt = null;
    try {
      const state = cachedState || await Store.getState();
      cachedState = state;
      if (state && state.enabled && state.deliveryMode !== 'visible') {
        const res = computePromptEnrichment(msg.prompt, state);
        if (res) {
          enrichedPrompt = res.wrapped;
          const verb = res.isRefresh ? 'Context refreshed' : 'Context applied';
          showToast(`${verb} (${res.count} items)`);
        }
      }
    } catch (_) {
      enrichedPrompt = null;
    }

    window.postMessage(
      {
        __aics: 'ENRICH_RES',
        reqId: msg.reqId,
        enrichedPrompt
      },
      window.location.origin
    );
  }

  function onDocumentKeyDown(e) {
    if (isBypassingSubmit) return;
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target;
    if (!target || (target.tagName !== 'TEXTAREA' && !target.isContentEditable)) return;
    if (hostEl && hostEl.contains(target)) return;
    maybeInjectAndIntercept(e, target, null);
  }

  function onDocumentClick(e) {
    if (isBypassingSubmit) return;
    if (hostEl && hostEl.contains(e.target)) return;

    const inputEl = findComposerInput();
    if (!inputEl) return;

    // Reset root tracker if user clicks New Chat
    const navBtn = e.target && e.target.closest ? e.target.closest('button, a, [role="button"]') : null;
    if (navBtn) {
      const label = (navBtn.getAttribute('aria-label') || navBtn.textContent || '').trim().toLowerCase();
      if (label === 'new chat' || label.includes('new chat')) {
        lastRootInjection = null;
        return;
      }
    }

    const sendTarget = getSendButtonTarget(e.target, inputEl);
    if (sendTarget) {
      maybeInjectAndIntercept(e, inputEl, sendTarget);
    }
  }

  window.addEventListener('message', onWindowMessage);
  document.addEventListener('keydown', onDocumentKeyDown, true);
  document.addEventListener('click', onDocumentClick, true);

  window.__aicsCleanup = function () {
    if (typeof activeDragCleanup === 'function') activeDragCleanup();
    window.removeEventListener('message', onWindowMessage);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    document.removeEventListener('click', onDocumentClick, true);
    if (hostEl && hostEl.isConnected) hostEl.remove();
  };

  function injectManuallyIntoBox() {
    if (!cachedState) return;
    const inputEl = findComposerInput();
    if (!inputEl) {
      showToast('Chat box not found');
      return;
    }
    const rawText = getInputText(inputEl);
    if (Engine.hasContextMarker(rawText)) {
      showToast('Context already in input box');
      return;
    }
    const profile = Store.getActiveProfile(cachedState);
    if (!profile || profile.memories.length === 0) {
      showToast('No memories in active profile');
      return;
    }

    const threadKey = getThreadKey();
    const threadState = getThreadState(threadKey);
    const result = Engine.selectContextMemories({
      profile,
      promptText: rawText || profile.name,
      mode: cachedState.injectionMode,
      threadState,
      maxContextChars: cachedState.maxContextChars,
      driftInterval: cachedState.driftInterval,
      forceManual: true
    });

    if (!result.shouldInject) {
      showToast('Nothing to inject');
      return;
    }

    const wrapped = rawText.trim()
      ? Engine.wrapPromptWithContext(result.text, rawText)
      : `${result.text}\n\n`;
    setInputText(inputEl, wrapped);
    inputEl.focus();
    recordInjection(threadKey, result.selected, result.nextTurnCount);
    showToast(`Inserted ${result.selected.length} memories`);
  }

  function saveCurrentSelection() {
    const selection = window.getSelection ? String(window.getSelection().toString() || '').trim() : '';
    if (!selection) {
      showToast('Highlight text in the chat first');
      return;
    }
    Store.addMemoryToProfile(null, {
      title: 'Saved Selection',
      content: selection
    }).then((res) => {
      cachedState = res.state;
      renderWidget();
      showToast(res.added ? 'Saved highlight to memory' : 'Already in active profile');
    }).catch(() => {
      showToast('Failed to save highlight');
    });
  }

  function insertDistillPrompt() {
    const inputEl = findComposerInput();
    if (!inputEl) {
      showToast('Chat box not found');
      return;
    }
    setInputText(inputEl, DISTILL_PROMPT);
    inputEl.focus();
    showToast('Distill prompt ready — press Enter to send');
  }

  function importLastDistilledReply() {
    const blocks = Array.from(document.querySelectorAll('main, [class*="chat"], [class*="message"], .ds-markdown, article, div'))
      .filter((el) => {
        if (hostEl && hostEl.contains(el)) return false;
        return el.textContent && el.textContent.includes('[MEMORY_UPDATE]') && el.children.length < 25;
      });

    if (blocks.length === 0) {
      showToast('No [MEMORY_UPDATE] block found on page');
      return;
    }

    const latest = blocks[blocks.length - 1].innerText || blocks[blocks.length - 1].textContent || '';
    const parsed = Engine.parseMemoryUpdateBlock(latest);
    if (parsed.length === 0) {
      showToast('Could not parse facts from [MEMORY_UPDATE]');
      return;
    }

    Store.addManyMemories(null, parsed).then((res) => {
      cachedState = res.state;
      renderWidget();
      showToast(res.addedCount > 0 ? `Imported ${res.addedCount} new facts` : 'All distilled facts already saved');
    }).catch(() => {
      showToast('Import failed');
    });
  }

  function toggleContextSwitch() {
    if (!cachedState) return;
    Store.updateState((s) => {
      s.enabled = !s.enabled;
      return s;
    }).then((next) => {
      cachedState = next;
      renderWidget();
      showToast(next.enabled ? 'Context Switch ON' : 'Context Switch OFF');
    });
  }

  function cycleActiveProfile() {
    if (!cachedState || !cachedState.profiles || cachedState.profiles.length < 2) return;
    Store.updateState((s) => {
      const idx = s.profiles.findIndex((p) => p.id === s.activeProfileId);
      const nextIdx = (idx + 1) % s.profiles.length;
      s.activeProfileId = s.profiles[nextIdx].id;
      return s;
    }).then((next) => {
      cachedState = next;
      const active = Store.getActiveProfile(next);
      renderWidget();
      showToast(`Profile: ${active ? active.name : 'Default'}`);
    });
  }

  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove('visible');
    }, 2600);
  }

  function toggleWidgetLock() {
    if (!cachedState) return;
    Store.updateState((s) => {
      s.widgetLocked = !s.widgetLocked;
      return s;
    }).then((next) => {
      cachedState = next;
      renderWidget();
      showToast(next.widgetLocked ? 'Pill fixed in place' : 'Pill unlocked (drag grip to move)');
    });
  }

  function resetWidgetPosition() {
    if (!cachedState) return;
    Store.updateState((s) => {
      s.widgetPosition = null;
      return s;
    }).then((next) => {
      cachedState = next;
      renderWidget();
      showToast('Pill moved to top-right');
    });
  }

  function updatePanelPlacement() {
    if (!hostEl || !wrapEl || !expandBtnEl) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    let rect = { left: vw - 220, top: 16, width: 200, height: 34 };
    if (typeof hostEl.getBoundingClientRect === 'function') {
      const r = hostEl.getBoundingClientRect();
      if (r && Number.isFinite(r.top)) rect = r;
    }

    const openDown = rect.top < vh * 0.5;
    const alignLeft = (rect.left + rect.width / 2) < vw * 0.5;

    wrapEl.classList.toggle('open-down', openDown);
    wrapEl.classList.toggle('align-left', alignLeft);
    if (openDown) {
      expandBtnEl.textContent = isExpanded ? '▲' : '▼';
    } else {
      expandBtnEl.textContent = isExpanded ? '▼' : '▲';
    }
  }

  function applyWidgetPosition(pos) {
    if (!hostEl) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const w = hostEl.offsetWidth || 210;
    const h = hostEl.offsetHeight || 36;

    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      const clampedLeft = Math.min(Math.max(8, vw - w - 8), Math.max(8, pos.left));
      const clampedTop = Math.min(Math.max(8, vh - h - 8), Math.max(8, pos.top));
      hostEl.style.setProperty('left', `${clampedLeft}px`, 'important');
      hostEl.style.setProperty('top', `${clampedTop}px`, 'important');
      hostEl.style.setProperty('right', 'auto', 'important');
      hostEl.style.setProperty('bottom', 'auto', 'important');
    } else {
      hostEl.style.setProperty('top', '16px', 'important');
      hostEl.style.setProperty('right', '20px', 'important');
      hostEl.style.setProperty('left', 'auto', 'important');
      hostEl.style.setProperty('bottom', 'auto', 'important');
    }
    updatePanelPlacement();
  }

  function startDrag(e) {
    if (e.button !== 0) return;
    const isLocked = cachedState ? Boolean(cachedState.widgetLocked) : true;
    if (isLocked) return;
    e.preventDefault();

    const startX = e.clientX;
    const startY = e.clientY;
    const rect = hostEl.getBoundingClientRect();
    let currentLeft = rect.left;
    let currentTop = rect.top;
    let moved = false;

    dragHandleEl.style.cursor = 'grabbing';
    if (pillEl) pillEl.style.cursor = 'grabbing';

    function onMove(ev) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const w = hostEl.offsetWidth || rect.width || 210;
      const h = hostEl.offsetHeight || rect.height || 36;
      currentLeft = Math.min(Math.max(8, vw - w - 8), Math.max(8, rect.left + dx));
      currentTop = Math.min(Math.max(8, vh - h - 8), Math.max(8, rect.top + dy));
      hostEl.style.setProperty('left', `${Math.round(currentLeft)}px`, 'important');
      hostEl.style.setProperty('top', `${Math.round(currentTop)}px`, 'important');
      hostEl.style.setProperty('right', 'auto', 'important');
      hostEl.style.setProperty('bottom', 'auto', 'important');
      updatePanelPlacement();
    }

    function cleanup() {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      if (dragHandleEl) dragHandleEl.style.cursor = 'grab';
      if (pillEl) pillEl.style.cursor = '';
      activeDragCleanup = null;
    }

    function onUp() {
      cleanup();
      if (!moved) return;
      const nextPos = {
        left: Math.round(currentLeft),
        top: Math.round(currentTop)
      };
      Store.updateState((s) => {
        s.widgetPosition = nextPos;
        return s;
      }).then((next) => {
        cachedState = next;
      }).catch(() => {});
    }

    activeDragCleanup = cleanup;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  }

  function renderLockButton(locked) {
    if (!lockBtnEl || !dragHandleEl) return;
    lockBtnEl.className = `btn-lock ${locked ? 'locked' : 'unlocked'}`;
    lockBtnEl.title = locked ? 'Locked in place (click to unlock and move)' : 'Unlocked for moving (drag pill, then click to lock)';
    lockBtnEl.setAttribute('aria-pressed', locked ? 'true' : 'false');
    dragHandleEl.classList.toggle('locked', locked);
    if (pillEl) pillEl.classList.toggle('movable', !locked);
    lockBtnEl.innerHTML = locked
      ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg><span>Locked</span>'
      : '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg><span>Move</span>';
  }

  function ensureWidgetMounted() {
    if (hostEl && hostEl.isConnected) return;
    const stale = document.getElementById('aics-widget-host');
    if (stale) stale.remove();

    hostEl = document.createElement('div');
    hostEl.id = 'aics-widget-host';
    hostEl.style.cssText = [
      'display: block !important',
      'position: fixed !important',
      'top: 16px !important',
      'right: 20px !important',
      'width: auto !important',
      'height: auto !important',
      'margin: 0 !important',
      'padding: 0 !important',
      'z-index: 2147483647 !important',
      'visibility: visible !important',
      'opacity: 1 !important',
      'pointer-events: auto !important'
    ].join(';');
    shadowRoot = hostEl.attachShadow({ mode: 'open' });

    shadowRoot.innerHTML = `
      <style>
        .wrap {
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 6px;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
          font-size: 12px;
          color: #f4f4f5;
          -webkit-font-smoothing: antialiased;
        }
        .wrap.open-down {
          flex-direction: column-reverse;
        }
        .wrap.align-left {
          align-items: flex-start;
        }
        .toast {
          display: none;
          background: #161618;
          color: #e4e4e7;
          border: 1px solid rgba(255, 255, 255, 0.11);
          border-radius: 8px;
          padding: 5px 10px;
          font-size: 11px;
          letter-spacing: -0.005em;
          max-width: 260px;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
        }
        .toast.visible { display: block; }
        .pill {
          display: flex;
          align-items: center;
          gap: 5px;
          background: #161618;
          border: 1px solid rgba(255, 255, 255, 0.10);
          border-radius: 999px;
          padding: 4px 6px 4px 8px;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.05);
          transition: border-color 0.14s ease, box-shadow 0.14s ease;
        }
        .pill.movable {
          border-color: rgba(255, 255, 255, 0.30);
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45), 0 0 0 2px rgba(255, 255, 255, 0.06);
          cursor: grab;
        }
        button {
          all: unset;
          cursor: pointer;
          border-radius: 999px;
          padding: 3px 8px;
          font-size: 11px;
          font-weight: 500;
          letter-spacing: -0.01em;
          line-height: 1.35;
          user-select: none;
          transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
        }
        .drag-handle {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 3px 3px;
          color: #71717a;
          cursor: grab;
          touch-action: none;
          user-select: none;
        }
        .drag-handle:hover { color: #e4e4e7; }
        .drag-handle.locked { display: none; }
        .toggle-switch {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 2px 4px;
        }
        .toggle-label {
          font-size: 11px;
          font-weight: 600;
          color: #71717a;
        }
        .toggle-track {
          position: relative;
          width: 28px;
          height: 16px;
          border-radius: 999px;
          background: #27272c;
          border: 1px solid rgba(255, 255, 255, 0.08);
          display: inline-block;
          transition: background-color 0.14s ease, border-color 0.14s ease;
        }
        .toggle-thumb {
          position: absolute;
          top: 2px;
          left: 2px;
          width: 12px;
          height: 12px;
          border-radius: 50%;
          background: #a1a1aa;
          transition: transform 0.14s ease, background-color 0.14s ease;
        }
        .toggle-switch.on .toggle-track {
          background: #3f7d63;
          border-color: rgba(255, 255, 255, 0.14);
        }
        .toggle-switch.on .toggle-label {
          color: #e4e4e7;
        }
        .toggle-switch.on .toggle-thumb {
          transform: translateX(12px);
          background: #fafafa;
        }
        .btn-profile {
          color: #d4d4d8;
          background: #222226;
          border: 1px solid rgba(255, 255, 255, 0.06);
          max-width: 132px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }
        .btn-profile:hover {
          background: #2b2b30;
          color: #fafafa;
        }
        .btn-lock {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          font-size: 10.5px;
          font-weight: 500;
          border-radius: 999px;
          border: 1px solid rgba(255, 255, 255, 0.07);
        }
        .btn-lock.locked {
          background: #1e1e22;
          color: #8b8b95;
        }
        .btn-lock.locked:hover {
          background: #27272c;
          color: #d4d4d8;
        }
        .btn-lock.unlocked {
          background: #2b2b30;
          color: #f4f4f5;
          border-color: rgba(255, 255, 255, 0.22);
        }
        .btn-expand {
          color: #71717a;
          padding: 3px 6px;
          font-size: 10px;
        }
        .btn-expand:hover {
          color: #e4e4e7;
        }
        .panel {
          display: none;
          flex-direction: column;
          gap: 2px;
          background: #161618;
          border: 1px solid rgba(255, 255, 255, 0.10);
          border-radius: 10px;
          padding: 5px;
          min-width: 172px;
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.05);
        }
        .panel.open { display: flex; }
        .panel button {
          border-radius: 6px;
          padding: 6px 9px;
          background: transparent;
          color: #d4d4d8;
          font-weight: 500;
          text-align: left;
        }
        .panel button:hover {
          background: #242429;
          color: #fafafa;
        }
        .panel .sep {
          height: 1px;
          background: rgba(255, 255, 255, 0.07);
          margin: 3px 4px;
        }
      </style>
      <div class="wrap" id="aics-wrap">
        <div class="toast" id="aics-toast"></div>
        <div class="panel" id="aics-panel">
          <button id="aics-inject" type="button">Inject Context Now</button>
          <button id="aics-save-sel" type="button">Save Highlighted Text</button>
          <button id="aics-distill" type="button">Insert Distill Prompt</button>
          <button id="aics-import-distill" type="button">Import Distilled Facts</button>
          <div class="sep"></div>
          <button id="aics-reset-pos" type="button">Reset Pill Position</button>
        </div>
        <div class="pill" id="aics-pill">
          <span class="drag-handle locked" id="aics-drag" title="Drag to move pill">
            <svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor"><circle cx="2" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/><circle cx="2" cy="6" r="1.2"/><circle cx="7" cy="6" r="1.2"/><circle cx="2" cy="10" r="1.2"/><circle cx="7" cy="10" r="1.2"/></svg>
          </span>
          <button class="toggle-switch on" id="aics-toggle" type="button" role="switch" aria-checked="true" title="Toggle AI Context Switch">
            <span class="toggle-label">CS</span>
            <span class="toggle-track"><span class="toggle-thumb"></span></span>
          </button>
          <button class="btn-profile" id="aics-profile" type="button" title="Click to switch profile">Core</button>
          <button class="btn-lock locked" id="aics-lock" type="button" title="Locked in place (click to unlock and move)" aria-pressed="true"></button>
          <button class="btn-expand" id="aics-expand" type="button" title="More actions">▼</button>
        </div>
      </div>
    `;

    wrapEl = shadowRoot.getElementById('aics-wrap');
    pillEl = shadowRoot.getElementById('aics-pill');
    dragHandleEl = shadowRoot.getElementById('aics-drag');
    toggleBtnEl = shadowRoot.getElementById('aics-toggle');
    profileBtnEl = shadowRoot.getElementById('aics-profile');
    lockBtnEl = shadowRoot.getElementById('aics-lock');
    expandBtnEl = shadowRoot.getElementById('aics-expand');
    panelEl = shadowRoot.getElementById('aics-panel');
    toastEl = shadowRoot.getElementById('aics-toast');

    renderLockButton(true);

    dragHandleEl.addEventListener('pointerdown', startDrag);
    pillEl.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      startDrag(e);
    });
    toggleBtnEl.addEventListener('click', toggleContextSwitch);
    profileBtnEl.addEventListener('click', cycleActiveProfile);
    lockBtnEl.addEventListener('click', toggleWidgetLock);
    expandBtnEl.addEventListener('click', () => {
      isExpanded = !isExpanded;
      panelEl.classList.toggle('open', isExpanded);
      updatePanelPlacement();
    });

    shadowRoot.getElementById('aics-inject').addEventListener('click', injectManuallyIntoBox);
    shadowRoot.getElementById('aics-save-sel').addEventListener('click', saveCurrentSelection);
    shadowRoot.getElementById('aics-distill').addEventListener('click', insertDistillPrompt);
    shadowRoot.getElementById('aics-import-distill').addEventListener('click', importLastDistilledReply);
    shadowRoot.getElementById('aics-reset-pos').addEventListener('click', resetWidgetPosition);

    document.documentElement.appendChild(hostEl);
    updatePanelPlacement();
  }

  function renderWidget() {
    if (!cachedState) return;
    if (!cachedState.showFloatingWidget) {
      if (hostEl && hostEl.isConnected) hostEl.remove();
      return;
    }

    ensureWidgetMounted();
    const active = Store.getActiveProfile(cachedState);
    const count = active && active.memories ? active.memories.length : 0;

    const on = Boolean(cachedState.enabled);
    toggleBtnEl.className = `toggle-switch ${on ? 'on' : 'off'}`;
    toggleBtnEl.setAttribute('aria-checked', on ? 'true' : 'false');
    toggleBtnEl.title = on ? 'AI Context Switch: ON' : 'AI Context Switch: OFF';
    profileBtnEl.textContent = `${active ? active.name : 'Core'} · ${count}`;

    renderLockButton(Boolean(cachedState.widgetLocked));
    applyWidgetPosition(cachedState.widgetPosition);
  }

  loadInitialState();
})();
