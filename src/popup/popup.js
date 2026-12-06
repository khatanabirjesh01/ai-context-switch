/**
 * Lightweight popup controller for AI Context Switch.
 */
(function () {
  'use strict';

  const Engine = window.AIContextEngine;
  const Store = window.AIContextStore;

  let currentState = null;
  let searchQuery = '';
  let confirmDeleteProfile = false;
  let confirmDeleteTimer = null;

  const masterToggle = document.getElementById('master-toggle');
  const profileSelect = document.getElementById('profile-select');
  const newProfileBtn = document.getElementById('new-profile-btn');
  const deleteProfileBtn = document.getElementById('delete-profile-btn');
  const newProfileRow = document.getElementById('new-profile-row');
  const newProfileName = document.getElementById('new-profile-name');
  const saveProfileBtn = document.getElementById('save-profile-btn');
  const cancelProfileBtn = document.getElementById('cancel-profile-btn');

  const tabs = Array.from(document.querySelectorAll('.tab'));
  const tabPanels = Array.from(document.querySelectorAll('.tab-panel'));

  const searchInput = document.getElementById('search-input');
  const memoryCount = document.getElementById('memory-count');
  const memoryList = document.getElementById('memory-list');

  const addForm = document.getElementById('add-form');
  const addTitle = document.getElementById('add-title');
  const addContent = document.getElementById('add-content');
  const addTags = document.getElementById('add-tags');
  const addPinned = document.getElementById('add-pinned');

  const settingDelivery = document.getElementById('setting-delivery');
  const settingMode = document.getElementById('setting-mode');
  const settingMaxChars = document.getElementById('setting-max-chars');
  const settingDrift = document.getElementById('setting-drift');
  const settingWidget = document.getElementById('setting-widget');
  const settingWidgetLocked = document.getElementById('setting-widget-locked');
  const resetPillBtn = document.getElementById('reset-pill-btn');

  const exportJsonBtn = document.getElementById('export-json-btn');
  const exportMdBtn = document.getElementById('export-md-btn');
  const importFileInput = document.getElementById('import-file-input');
  const importMdText = document.getElementById('import-md-text');
  const importMdBtn = document.getElementById('import-md-btn');
  const statusBar = document.getElementById('status-bar');

  function setStatus(msg) {
    statusBar.textContent = msg;
  }

  function switchTab(tabName) {
    tabs.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
    tabPanels.forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${tabName}`));
  }

  function renderMasterSwitch() {
    const on = Boolean(currentState && currentState.enabled);
    masterToggle.className = `toggle-switch ${on ? 'on' : 'off'}`;
    masterToggle.setAttribute('aria-checked', on ? 'true' : 'false');
    masterToggle.title = on ? 'Context Switch is ON' : 'Context Switch is OFF';
  }

  function renderProfiles() {
    profileSelect.textContent = '';
    const profiles = currentState.profiles || [];
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} · ${p.memories.length}`;
      if (p.id === currentState.activeProfileId) {
        opt.selected = true;
      }
      profileSelect.appendChild(opt);
    }
    deleteProfileBtn.disabled = profiles.length <= 1;
  }

  function createMemoryCard(mem) {
    const card = document.createElement('div');
    card.className = `mem-card${mem.pinned ? ' pinned' : ''}`;

    const top = document.createElement('div');
    top.className = 'mem-top';

    const titleEl = document.createElement('div');
    titleEl.className = 'mem-title';
    titleEl.textContent = mem.title || 'Note';

    const actions = document.createElement('div');
    actions.className = 'mem-actions';

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = `mini-btn${mem.pinned ? ' pinned' : ''}`;
    pinBtn.textContent = mem.pinned ? 'Pinned' : 'Pin';
    pinBtn.addEventListener('click', () => togglePinMemory(mem.id));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn del';
    delBtn.textContent = 'Del';
    delBtn.addEventListener('click', () => deleteMemory(mem.id));

    actions.appendChild(pinBtn);
    actions.appendChild(delBtn);
    top.appendChild(titleEl);
    top.appendChild(actions);

    const body = document.createElement('div');
    body.className = 'mem-content';
    body.textContent = mem.content;

    card.appendChild(top);
    card.appendChild(body);

    if (mem.tags && mem.tags.length > 0) {
      const tagRow = document.createElement('div');
      tagRow.className = 'mem-tags';
      for (let i = 0; i < mem.tags.length; i++) {
        const chip = document.createElement('span');
        chip.className = 'tag';
        chip.textContent = `#${mem.tags[i]}`;
        tagRow.appendChild(chip);
      }
      card.appendChild(tagRow);
    }

    return card;
  }

  function renderMemories() {
    const profile = Store.getActiveProfile(currentState);
    const all = profile ? profile.memories : [];
    const q = searchQuery.trim().toLowerCase();

    const filtered = q
      ? all.filter((m) => {
          const hay = `${m.title} ${m.content} ${(m.tags || []).map((t) => `#${t}`).join(' ')}`.toLowerCase();
          return hay.includes(q);
        })
      : all;

    // Show pinned first, then newest
    const sorted = filtered.slice().sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    memoryCount.textContent = String(filtered.length);
    memoryList.textContent = '';

    if (sorted.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = all.length === 0
        ? 'No memories in this profile yet. Add one or use /remember in DeepSeek.'
        : 'No memories match your filter.';
      memoryList.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < sorted.length; i++) {
      fragment.appendChild(createMemoryCard(sorted[i]));
    }
    memoryList.appendChild(fragment);
  }

  function renderSettings() {
    settingDelivery.value = currentState.deliveryMode || 'invisible';
    settingMode.value = currentState.injectionMode;
    settingMaxChars.value = String(currentState.maxContextChars);
    settingDrift.value = String(currentState.driftInterval);
    settingWidget.checked = Boolean(currentState.showFloatingWidget);
    settingWidgetLocked.checked = Boolean(currentState.widgetLocked);
  }

  function renderAll() {
    if (!currentState) return;
    renderMasterSwitch();
    renderProfiles();
    renderMemories();
    renderSettings();
  }

  function togglePinMemory(memId) {
    Store.updateState((s) => {
      const prof = Store.getActiveProfile(s);
      if (!prof) return s;
      const target = prof.memories.find((m) => m.id === memId);
      if (target) {
        target.pinned = !target.pinned;
        target.updatedAt = Date.now();
      }
      return s;
    }).then((next) => {
      currentState = next;
      renderAll();
      setStatus('Updated memory priority');
    });
  }

  function deleteMemory(memId) {
    Store.updateState((s) => {
      const prof = Store.getActiveProfile(s);
      if (!prof) return s;
      prof.memories = prof.memories.filter((m) => m.id !== memId);
      return s;
    }).then((next) => {
      currentState = next;
      renderAll();
      setStatus('Deleted memory');
    });
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  masterToggle.addEventListener('click', () => {
    Store.updateState((s) => {
      s.enabled = !s.enabled;
      return s;
    }).then((next) => {
      currentState = next;
      renderAll();
      setStatus(next.enabled ? 'Context Switch ON' : 'Context Switch OFF');
    });
  });

  profileSelect.addEventListener('change', () => {
    const nextId = profileSelect.value;
    Store.updateState((s) => {
      s.activeProfileId = nextId;
      return s;
    }).then((next) => {
      currentState = next;
      renderAll();
      setStatus('Switched active profile');
    });
  });

  newProfileBtn.addEventListener('click', () => {
    newProfileRow.hidden = false;
    newProfileName.value = '';
    newProfileName.focus();
  });

  cancelProfileBtn.addEventListener('click', () => {
    newProfileRow.hidden = true;
  });

  saveProfileBtn.addEventListener('click', () => {
    const name = newProfileName.value.trim();
    if (!name) return;
    Store.updateState((s) => {
      const id = Engine.generateId('prof');
      s.profiles.push({ id, name, memories: [] });
      s.activeProfileId = id;
      return s;
    }).then((next) => {
      currentState = next;
      newProfileRow.hidden = true;
      renderAll();
      setStatus(`Created profile "${name}"`);
    });
  });

  deleteProfileBtn.addEventListener('click', () => {
    if (!currentState || currentState.profiles.length <= 1) return;
    if (!confirmDeleteProfile) {
      confirmDeleteProfile = true;
      deleteProfileBtn.textContent = 'Sure?';
      if (confirmDeleteTimer) clearTimeout(confirmDeleteTimer);
      confirmDeleteTimer = setTimeout(() => {
        confirmDeleteProfile = false;
        deleteProfileBtn.textContent = 'Del';
      }, 3000);
      return;
    }

    confirmDeleteProfile = false;
    deleteProfileBtn.textContent = 'Del';
    Store.updateState((s) => {
      if (s.profiles.length <= 1) return s;
      s.profiles = s.profiles.filter((p) => p.id !== s.activeProfileId);
      s.activeProfileId = s.profiles[0].id;
      return s;
    }).then((next) => {
      currentState = next;
      renderAll();
      setStatus('Deleted profile');
    });
  });

  tabs.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderMemories();
  });

  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const content = addContent.value.trim();
    if (!content) return;
    const title = addTitle.value.trim() || 'Saved Note';
    const tags = addTags.value
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const pinned = addPinned.checked;

    Store.addMemoryToProfile(null, { title, content, tags, pinned }).then((res) => {
      currentState = res.state;
      addTitle.value = '';
      addContent.value = '';
      addTags.value = '';
      addPinned.checked = false;
      renderAll();
      switchTab('memories');
      setStatus(res.added ? 'Saved to local DB' : 'Duplicate memory skipped');
    });
  });

  function saveSettings() {
    Store.updateState((s) => {
      s.deliveryMode = settingDelivery.value;
      s.injectionMode = settingMode.value;
      s.maxContextChars = Number(settingMaxChars.value) || s.maxContextChars;
      s.driftInterval = Number(settingDrift.value);
      s.showFloatingWidget = settingWidget.checked;
      s.widgetLocked = settingWidgetLocked.checked;
      return s;
    }).then((next) => {
      currentState = next;
      renderAll();
      setStatus('Settings saved');
    });
  }

  settingDelivery.addEventListener('change', saveSettings);
  settingMode.addEventListener('change', saveSettings);
  settingMaxChars.addEventListener('change', saveSettings);
  settingDrift.addEventListener('change', saveSettings);
  settingWidget.addEventListener('change', saveSettings);
  settingWidgetLocked.addEventListener('change', saveSettings);

  resetPillBtn.addEventListener('click', () => {
    Store.updateState((s) => {
      s.widgetPosition = null;
      return s;
    }).then((next) => {
      currentState = next;
      renderAll();
      setStatus('Pill position reset to top-right');
    });
  });

  exportJsonBtn.addEventListener('click', () => {
    if (!currentState) return;
    downloadFile(
      'ai-context-switch-backup.json',
      JSON.stringify(currentState, null, 2),
      'application/json'
    );
    setStatus('Exported JSON backup');
  });

  exportMdBtn.addEventListener('click', () => {
    const active = Store.getActiveProfile(currentState);
    if (!active) return;
    const slug = active.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'profile';
    downloadFile(
      `ai-context-${slug}.md`,
      Engine.exportProfileToMarkdown(active),
      'text/markdown'
    );
    setStatus('Exported Markdown file');
  });

  importFileInput.addEventListener('change', () => {
    const file = importFileInput.files && importFileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      if (file.name.toLowerCase().endsWith('.json')) {
        try {
          const parsed = JSON.parse(text);
          if (parsed && Array.isArray(parsed.profiles)) {
            Store.saveState(parsed).then((next) => {
              currentState = next;
              renderAll();
              setStatus('Imported full JSON state');
            });
            return;
          }
          if (parsed && Array.isArray(parsed.memories)) {
            Store.addManyMemories(null, parsed.memories).then((res) => {
              currentState = res.state;
              renderAll();
              setStatus(`Imported ${res.addedCount} memories`);
            });
            return;
          }
        } catch (_) {
          setStatus('Invalid JSON file');
          return;
        }
      }

      const items = Engine.parseMarkdownProfile(text);
      if (items.length === 0) {
        setStatus('No bullet items found in file');
        return;
      }
      Store.addManyMemories(null, items).then((res) => {
        currentState = res.state;
        renderAll();
        setStatus(`Imported ${res.addedCount} facts from file`);
      });
    };
    reader.readAsText(file);
    importFileInput.value = '';
  });

  importMdBtn.addEventListener('click', () => {
    const raw = importMdText.value.trim();
    if (!raw) return;
    const items = Engine.parseMarkdownProfile(raw);
    if (items.length === 0) {
      setStatus('Use "## Section" + "- **Topic:** Fact" bullets');
      return;
    }
    Store.addManyMemories(null, items).then((res) => {
      currentState = res.state;
      importMdText.value = '';
      renderAll();
      switchTab('memories');
      setStatus(`Imported ${res.addedCount} new facts`);
    });
  });

  Store.ensureInitialized().then((state) => {
    currentState = state;
    renderAll();
    if (chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'ENSURE_TAB_MOUNTED' }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
})();
