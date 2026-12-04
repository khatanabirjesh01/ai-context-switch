/**
 * Lightweight chrome.storage.local wrapper and local-seed bootstrapper.
 * Keeps all storage operations direct, bounded, and event-driven.
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'aiContextSwitchState';
  const INIT_DONE_KEY = 'aiContextSwitchInitialized';
  const Engine = root.AIContextEngine;

  function storageGet(keys) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.get(keys, (result) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(result || {});
      });
    });
  }

  function storageSet(obj) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set(obj, () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve();
      });
    });
  }

  function canReadLocalExtensionFiles() {
    if (typeof location === 'undefined') return true; // MV3 service worker
    return location.protocol === 'chrome-extension:';
  }

  async function tryLoadLocalSeed() {
    if (!canReadLocalExtensionFiles()) return null;
    try {
      const url = chrome.runtime.getURL('local-seed.json');
      const res = await fetch(url);
      if (!res.ok) return null;
      const json = await res.json();
      return Engine.normalizeState(json);
    } catch (_) {
      return null;
    }
  }

  async function ensureInitialized() {
    const res = await storageGet([STORAGE_KEY, INIT_DONE_KEY]);
    if (res[STORAGE_KEY]) {
      return Engine.normalizeState(res[STORAGE_KEY]);
    }
    const seeded = await tryLoadLocalSeed();
    const initial = seeded || Engine.createDefaultState();
    await storageSet({
      [STORAGE_KEY]: initial,
      [INIT_DONE_KEY]: true
    });
    return initial;
  }

  async function getState() {
    const res = await storageGet([STORAGE_KEY]);
    if (res[STORAGE_KEY]) {
      return Engine.normalizeState(res[STORAGE_KEY]);
    }
    if (!canReadLocalExtensionFiles() && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        await new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: 'ENSURE_INITIALIZED' }, () => resolve());
        });
        const retry = await storageGet([STORAGE_KEY]);
        if (retry[STORAGE_KEY]) {
          return Engine.normalizeState(retry[STORAGE_KEY]);
        }
      } catch (_) {
        // Fallback below
      }
    }
    return ensureInitialized();
  }

  async function saveState(nextState) {
    const normalized = Engine.normalizeState(nextState);
    await storageSet({
      [STORAGE_KEY]: normalized,
      [INIT_DONE_KEY]: true
    });
    return normalized;
  }

  async function updateState(mutatorFn) {
    const current = await getState();
    const updated = mutatorFn(structuredCloneFallback(current)) || current;
    return saveState(updated);
  }

  function structuredCloneFallback(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function getActiveProfile(state) {
    if (!state || !Array.isArray(state.profiles)) return null;
    return state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0] || null;
  }

  async function addMemoryToProfile(profileId, item) {
    let added = false;
    let duplicate = false;
    const nextState = await updateState((state) => {
      const targetId = profileId || state.activeProfileId;
      const prof = state.profiles.find((p) => p.id === targetId) || state.profiles[0];
      if (!prof) return state;

      const content = String(item && item.content ? item.content : '').trim();
      if (!content) return state;

      const dedupKey = content.toLowerCase().replace(/\s+/g, ' ');
      const exists = prof.memories.some((m) => m.content.toLowerCase().replace(/\s+/g, ' ') === dedupKey);
      if (exists) {
        duplicate = true;
        return state;
      }

      const now = Date.now();
      const title = String(item.title || '').trim() || 'Saved Note';
      const tags = Array.isArray(item.tags) && item.tags.length > 0
        ? Array.from(new Set(item.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)))
        : Engine.autoExtractTags(`${title} ${content}`, 5);

      prof.memories.unshift({
        id: Engine.generateId('mem'),
        title,
        content,
        tags,
        pinned: Boolean(item.pinned),
        createdAt: now,
        updatedAt: now
      });
      added = true;
      return state;
    });
    return { state: nextState, added, duplicate };
  }

  async function addManyMemories(profileId, items) {
    let addedCount = 0;
    const nextState = await updateState((state) => {
      const targetId = profileId || state.activeProfileId;
      const prof = state.profiles.find((p) => p.id === targetId) || state.profiles[0];
      if (!prof || !Array.isArray(items)) return state;

      const existing = new Set(
        prof.memories.map((m) => m.content.toLowerCase().replace(/\s+/g, ' '))
      );
      const now = Date.now();

      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        const content = String(item && item.content ? item.content : '').trim();
        if (!content) continue;
        const key = content.toLowerCase().replace(/\s+/g, ' ');
        if (existing.has(key)) continue;
        existing.add(key);

        const title = String(item.title || '').trim() || 'Note';
        const tags = Array.isArray(item.tags) && item.tags.length > 0
          ? item.tags
          : Engine.autoExtractTags(`${title} ${content}`, 5);

        prof.memories.unshift({
          id: Engine.generateId('mem'),
          title,
          content,
          tags,
          pinned: Boolean(item.pinned),
          createdAt: now,
          updatedAt: now
        });
        addedCount += 1;
      }
      return state;
    });
    return { state: nextState, addedCount };
  }

  root.AIContextStore = {
    STORAGE_KEY,
    ensureInitialized,
    getState,
    saveState,
    updateState,
    getActiveProfile,
    addMemoryToProfile,
    addManyMemories
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
