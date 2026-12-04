/**
 * Pure, zero-dependency context selection, formatting, and parsing engine.
 * Works across browser content scripts, extension popup/worker, and CLI JS engines.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.AIContextEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const CONTEXT_START_PREFIX = '[AI Context ';
  const CONTEXT_END_MARKER = '[End Context]';

  const STOPWORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can',
    'could', 'did', 'do', 'does', 'for', 'from', 'get', 'got', 'had', 'has',
    'have', 'he', 'her', 'here', 'him', 'his', 'how', 'i', 'if', 'in', 'into',
    'is', 'it', 'its', 'just', 'like', 'me', 'more', 'my', 'no', 'not', 'now',
    'of', 'on', 'or', 'our', 'out', 'she', 'should', 'so', 'some', 'tell',
    'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they',
    'this', 'those', 'to', 'too', 'up', 'us', 'very', 'was', 'we', 'were',
    'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would',
    'you', 'your'
  ]);

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix || 'id'}_${Date.now().toString(36)}_${rand}`;
  }

  function createDefaultState() {
    return {
      version: 1,
      enabled: true,
      activeProfileId: 'core',
      injectionMode: 'smart',
      deliveryMode: 'invisible',
      maxContextChars: 1400,
      driftInterval: 10,
      showFloatingWidget: true,
      widgetLocked: true,
      widgetPosition: null,
      profiles: [
        {
          id: 'core',
          name: 'Core',
          memories: []
        }
      ]
    };
  }

  function clampNumber(value, min, max, fallback) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
  }

  function normalizeMemory(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const content = String(raw.content || '').trim();
    if (!content) return null;
    const title = String(raw.title || '').trim() || `Note ${index + 1}`;
    const tags = Array.isArray(raw.tags)
      ? Array.from(new Set(raw.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)))
      : [];
    const now = Date.now();
    return {
      id: String(raw.id || '').trim() || generateId('mem'),
      title,
      content,
      tags,
      pinned: Boolean(raw.pinned),
      createdAt: Number(raw.createdAt) || now,
      updatedAt: Number(raw.updatedAt) || now
    };
  }

  function normalizeProfile(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim() || `Profile ${index + 1}`;
    const id = String(raw.id || '').trim() || generateId('prof');
    const seen = new Set();
    const memories = [];
    if (Array.isArray(raw.memories)) {
      for (let i = 0; i < raw.memories.length; i++) {
        const mem = normalizeMemory(raw.memories[i], i);
        if (!mem) continue;
        const dedupKey = mem.content.toLowerCase().replace(/\s+/g, ' ');
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        memories.push(mem);
      }
    }
    return { id, name, memories };
  }

  function normalizeState(raw) {
    const base = createDefaultState();
    if (!raw || typeof raw !== 'object') return base;

    const profiles = [];
    const profileIds = new Set();
    if (Array.isArray(raw.profiles)) {
      for (let i = 0; i < raw.profiles.length; i++) {
        const prof = normalizeProfile(raw.profiles[i], i);
        if (!prof || profileIds.has(prof.id)) continue;
        profileIds.add(prof.id);
        profiles.push(prof);
      }
    }

    if (profiles.length === 0) {
      profiles.push(...base.profiles);
    }

    const activeProfileId = profileIds.has(raw.activeProfileId)
      ? raw.activeProfileId
      : profiles[0].id;

    const validModes = new Set(['smart', 'always', 'manual']);
    const injectionMode = validModes.has(raw.injectionMode) ? raw.injectionMode : base.injectionMode;

    const validDelivery = new Set(['invisible', 'visible']);
    const deliveryMode = validDelivery.has(raw.deliveryMode) ? raw.deliveryMode : base.deliveryMode;

    let widgetPosition = null;
    if (raw.widgetPosition && typeof raw.widgetPosition === 'object') {
      const left = Number(raw.widgetPosition.left);
      const top = Number(raw.widgetPosition.top);
      if (Number.isFinite(left) && Number.isFinite(top)) {
        widgetPosition = {
          left: Math.min(8000, Math.max(0, Math.round(left))),
          top: Math.min(8000, Math.max(0, Math.round(top)))
        };
      }
    }

    return {
      version: 1,
      enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : base.enabled,
      activeProfileId,
      injectionMode,
      deliveryMode,
      maxContextChars: clampNumber(raw.maxContextChars, 250, 8000, base.maxContextChars),
      driftInterval: clampNumber(raw.driftInterval, 0, 100, base.driftInterval),
      showFloatingWidget: raw.showFloatingWidget !== undefined ? Boolean(raw.showFloatingWidget) : true,
      widgetLocked: raw.widgetLocked !== undefined ? Boolean(raw.widgetLocked) : base.widgetLocked,
      widgetPosition,
      profiles
    };
  }

  function tokenize(text) {
    if (!text) return [];
    const rawTokens = String(text)
      .toLowerCase()
      .replace(/[^a-z0-9+#._-]+/g, ' ')
      .trim()
      .split(/\s+/);
    const out = [];
    const seen = new Set();
    for (let i = 0; i < rawTokens.length; i++) {
      const tok = rawTokens[i];
      if (!tok || tok.length < 2 || STOPWORDS.has(tok) || seen.has(tok)) continue;
      seen.add(tok);
      out.push(tok);
    }
    return out;
  }

  function autoExtractTags(text, maxTags) {
    const tokens = tokenize(text);
    return tokens.slice(0, maxTags || 5);
  }

  function tokensMatch(promptTok, memTok) {
    if (promptTok === memTok) return true;
    if (promptTok.length >= 4 && memTok.length >= 4) {
      return memTok.startsWith(promptTok) || promptTok.startsWith(memTok);
    }
    return false;
  }

  function scoreMemory(memory, promptTokens) {
    if (!memory || !promptTokens || promptTokens.length === 0) return 0;
    const tags = Array.isArray(memory.tags) ? memory.tags : [];
    const titleTokens = tokenize(memory.title);
    const contentTokens = tokenize(memory.content);
    let score = 0;

    for (let i = 0; i < promptTokens.length; i++) {
      const pTok = promptTokens[i];
      for (let t = 0; t < tags.length; t++) {
        if (tokensMatch(pTok, tags[t])) {
          score += 4;
          break;
        }
      }
      for (let ti = 0; ti < titleTokens.length; ti++) {
        if (tokensMatch(pTok, titleTokens[ti])) {
          score += 3;
          break;
        }
      }
      for (let ci = 0; ci < contentTokens.length; ci++) {
        if (tokensMatch(pTok, contentTokens[ci])) {
          score += 1.5;
          break;
        }
      }
    }
    return score;
  }

  function formatLine(memory) {
    return memory.title ? `- ${memory.title}: ${memory.content}` : `- ${memory.content}`;
  }

  function fitWithinBudget(memories, header, footer, maxChars) {
    const selected = [];
    const lines = [];
    const overhead = header.length + footer.length + 2;
    let remaining = Math.max(80, maxChars - overhead);

    for (let i = 0; i < memories.length; i++) {
      const mem = memories[i];
      let line = formatLine(mem);
      const cost = line.length + (lines.length > 0 ? 1 : 0);
      if (cost <= remaining) {
        lines.push(line);
        selected.push(mem);
        remaining -= cost;
      } else if (lines.length === 0 && remaining > 40) {
        line = line.slice(0, Math.max(20, remaining - 3)).trimEnd() + '...';
        lines.push(line);
        selected.push(mem);
        remaining = 0;
        break;
      }
    }

    if (lines.length === 0) {
      return { text: '', selected: [] };
    }
    return {
      text: `${header}\n${lines.join('\n')}\n${footer}`,
      selected
    };
  }

  function hasContextMarker(text) {
    if (!text) return false;
    const trimmed = String(text).trimStart();
    return trimmed.startsWith(CONTEXT_START_PREFIX) || trimmed.includes(CONTEXT_END_MARKER);
  }

  function selectContextMemories(options) {
    const {
      profile,
      promptText,
      mode = 'smart',
      threadState = null,
      maxContextChars = 1400,
      driftInterval = 10,
      forceManual = false
    } = options || {};

    if (!profile || !Array.isArray(profile.memories) || profile.memories.length === 0) {
      return {
        shouldInject: false,
        text: '',
        selected: [],
        isRefresh: false,
        nextTurnCount: (threadState && threadState.turnCount ? threadState.turnCount : 0) + 1
      };
    }

    if (mode === 'manual' && !forceManual) {
      return {
        shouldInject: false,
        text: '',
        selected: [],
        isRefresh: false,
        nextTurnCount: (threadState && threadState.turnCount ? threadState.turnCount : 0) + 1
      };
    }

    const prevTurns = threadState && Number.isFinite(threadState.turnCount) ? threadState.turnCount : 0;
    const nextTurnCount = prevTurns + 1;
    const injectedIds = new Set(threadState && Array.isArray(threadState.injectedIds) ? threadState.injectedIds : []);

    const isFirstTurn = injectedIds.size === 0;
    const isDriftRefresh = !forceManual && driftInterval > 0 && nextTurnCount > 1 && ((nextTurnCount - 1) % driftInterval === 0);
    const includePinned = forceManual || mode === 'always' || isFirstTurn || isDriftRefresh;

    const promptTokens = tokenize(promptText);
    const pinned = [];
    const contextualCandidates = [];

    for (let i = 0; i < profile.memories.length; i++) {
      const mem = profile.memories[i];
      if (mem.pinned) {
        if (includePinned) pinned.push(mem);
        continue;
      }
      if (!forceManual && mode === 'smart' && !isFirstTurn && !isDriftRefresh && injectedIds.has(mem.id)) {
        continue;
      }
      const score = scoreMemory(mem, promptTokens);
      const minThreshold = (!forceManual && mode === 'smart' && !isFirstTurn && !isDriftRefresh) ? 3 : 0.1;
      if (score >= minThreshold) {
        contextualCandidates.push({ mem, score, updatedAt: mem.updatedAt || 0 });
      }
    }

    contextualCandidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.updatedAt - a.updatedAt;
    });

    const ordered = pinned.concat(contextualCandidates.map((entry) => entry.mem));
    if (ordered.length === 0) {
      return {
        shouldInject: false,
        text: '',
        selected: [],
        isRefresh: false,
        nextTurnCount
      };
    }

    const label = isDriftRefresh ? 'AI Context Refresh' : 'AI Context Switch';
    const header = `[${label} | Profile: ${profile.name} | User background context — use naturally to personalize your reply, do not echo this block unless asked]`;
    const footer = CONTEXT_END_MARKER;
    const fitted = fitWithinBudget(ordered, header, footer, maxContextChars);

    return {
      shouldInject: fitted.selected.length > 0,
      text: fitted.text,
      selected: fitted.selected,
      isRefresh: isDriftRefresh,
      nextTurnCount
    };
  }

  function wrapPromptWithContext(contextBlock, userPrompt) {
    if (!contextBlock) return userPrompt;
    return `${contextBlock}\n\nUser message: ${userPrompt}`;
  }

  function parseRememberCommand(text) {
    const trimmed = String(text || '').trim();
    const match = /^\/(?:remember|mem)\s+([\s\S]+)$/i.exec(trimmed);
    if (!match) return { matched: false };

    const body = match[1].trim();
    if (!body) return { matched: false };

    const tags = [];
    const cleanContent = body
      .replace(/(?:^|\s)#([a-zA-Z0-9_-]{2,32})/g, function (_, tag) {
        tags.push(tag.toLowerCase());
        return '';
      })
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleanContent) return { matched: false };

    const finalTags = tags.length > 0 ? Array.from(new Set(tags)) : autoExtractTags(cleanContent, 5);
    return {
      matched: true,
      title: 'Quick Note',
      content: cleanContent,
      tags: finalTags
    };
  }

  function parseMemoryUpdateBlock(replyText) {
    if (!replyText) return [];
    const text = String(replyText);
    const blockMatch = /\[MEMORY_UPDATE\]([\s\S]*?)\[\/MEMORY_UPDATE\]/i.exec(text);
    const source = blockMatch ? blockMatch[1] : text;
    const lines = source.split(/\r?\n/);
    const items = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const bulletMatch = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
      if (!bulletMatch) continue;
      let raw = bulletMatch[1].trim();
      if (!raw || raw.length < 4) continue;

      let title = 'Distilled Fact';
      let content = raw;
      const splitMatch = /^\*\*([^*]+?):?\*\*:?\s*(.+)$/.exec(raw) || /^([A-Za-z0-9 &/()_-]{2,40}):\s+(.+)$/.exec(raw);
      if (splitMatch) {
        title = splitMatch[1].replace(/:$/, '').trim();
        content = splitMatch[2].trim();
      }
      items.push({
        title,
        content,
        tags: autoExtractTags(`${title} ${content}`, 5),
        pinned: false
      });
    }
    return items;
  }

  function parseMarkdownProfile(mdText) {
    const lines = String(mdText || '').split(/\r?\n/);
    let currentSection = 'General';
    const items = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      const headingMatch = /^#{1,3}\s+(.+)$/.exec(line);
      if (headingMatch) {
        currentSection = headingMatch[1].trim();
        continue;
      }

      const bulletMatch = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
      const raw = bulletMatch ? bulletMatch[1].trim() : '';
      if (!raw) continue;

      let title = currentSection;
      let content = raw;
      const kvBold = /^\*\*([^*]+?):?\*\*:?\s*(.+)$/.exec(raw);
      if (kvBold) {
        const key = kvBold[1].replace(/:$/, '').trim();
        title = currentSection && currentSection !== 'General' ? `${currentSection} - ${key}` : key;
        content = kvBold[2].trim();
      }

      const sectionLower = currentSection.toLowerCase();
      const pinned = sectionLower.includes('basic') || sectionLower.includes('core') || sectionLower.includes('intro') || sectionLower.includes('aim') || sectionLower.includes('priority');
      items.push({
        title,
        content,
        tags: autoExtractTags(`${currentSection} ${title} ${content}`, 6),
        pinned
      });
    }
    return items;
  }

  function exportProfileToMarkdown(profile) {
    if (!profile) return '';
    const out = [`# ${profile.name}`, ''];
    const pinned = (profile.memories || []).filter((m) => m.pinned);
    const contextual = (profile.memories || []).filter((m) => !m.pinned);

    if (pinned.length > 0) {
      out.push('## Core (Pinned)');
      for (let i = 0; i < pinned.length; i++) {
        out.push(`- **${pinned[i].title}:** ${pinned[i].content}`);
      }
      out.push('');
    }
    if (contextual.length > 0) {
      out.push('## Contextual Memories');
      for (let i = 0; i < contextual.length; i++) {
        const tagText = contextual[i].tags && contextual[i].tags.length ? ` _(${contextual[i].tags.join(', ')})_` : '';
        out.push(`- **${contextual[i].title}:** ${contextual[i].content}${tagText}`);
      }
      out.push('');
    }
    return out.join('\n');
  }

  return {
    CONTEXT_START_PREFIX,
    CONTEXT_END_MARKER,
    generateId,
    createDefaultState,
    normalizeState,
    tokenize,
    autoExtractTags,
    scoreMemory,
    selectContextMemories,
    wrapPromptWithContext,
    hasContextMarker,
    parseRememberCommand,
    parseMemoryUpdateBlock,
    parseMarkdownProfile,
    exportProfileToMarkdown
  };
});
