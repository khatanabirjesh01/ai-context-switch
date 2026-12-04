/**
 * Automated tests for AIContextEngine.
 * Runs via macOS JavaScriptCore (`jsc tests/context-engine.test.js`) or Node.
 */
(function () {
  'use strict';

  var Engine;
  if (typeof require === 'function') {
    Engine = require('../src/shared/context-engine.js');
  } else if (typeof load === 'function') {
    var globalObj = typeof globalThis !== 'undefined' ? globalThis : this;
    load('src/shared/context-engine.js');
    Engine = globalObj.AIContextEngine;
  }

  var passed = 0;
  var failed = 0;

  function assert(cond, msg) {
    if (!cond) {
      failed += 1;
      throw new Error('ASSERTION FAILED: ' + msg);
    }
    passed += 1;
  }

  var log = typeof print === 'function' ? print : console.log;

  function test(name, fn) {
    try {
      fn();
      log('PASS: ' + name);
    } catch (err) {
      failed += 1;
      log('FAIL: ' + name + ' -> ' + (err && err.message ? err.message : err));
    }
  }

  test('createDefaultState and normalizeState bounds & dedup', function () {
    var def = Engine.createDefaultState();
    assert(def.enabled === true, 'default enabled should be true');
    assert(def.deliveryMode === 'invisible', 'default deliveryMode should be invisible');
    assert(def.profiles.length === 1, 'default should have 1 profile');

    var normalized = Engine.normalizeState({
      enabled: false,
      maxContextChars: 50,
      driftInterval: 999,
      injectionMode: 'invalid',
      deliveryMode: 'bad_value',
      profiles: [
        {
          id: 'p1',
          name: 'Test',
          memories: [
            { title: 'A', content: 'Same fact', tags: ['Tag1'] },
            { title: 'B', content: 'same   fact', tags: ['tag2'] }
          ]
        }
      ]
    });
    assert(normalized.enabled === false, 'enabled preserved');
    assert(normalized.maxContextChars === 250, 'min clamp maxContextChars');
    assert(normalized.driftInterval === 100, 'max clamp driftInterval');
    assert(normalized.injectionMode === 'smart', 'invalid mode falls back to smart');
    assert(normalized.deliveryMode === 'invisible', 'invalid deliveryMode falls back to invisible');
    assert(normalized.profiles[0].memories.length === 1, 'duplicate memory deduplicated');
    assert(Engine.normalizeState({ deliveryMode: 'visible' }).deliveryMode === 'visible', 'valid deliveryMode preserved');
    assert(def.widgetLocked === true && def.widgetPosition === null, 'default widget locked at default pos');
    var posState = Engine.normalizeState({ widgetLocked: false, widgetPosition: { left: 120.4, top: -10 } });
    assert(posState.widgetLocked === false, 'widgetLocked false preserved');
    assert(posState.widgetPosition && posState.widgetPosition.left === 120 && posState.widgetPosition.top === 0, 'widgetPosition clamped and rounded');
  });

  test('smart mode Turn 1, Turn 2 skip, Turn 3 topic shift, Turn 11 drift refresh', function () {
    var profile = {
      id: 'core',
      name: 'Core & Daily',
      memories: [
        { id: 'm_pin', title: 'Identity', content: 'CS student on 16GB MacBook Pro', tags: ['cs'], pinned: true, updatedAt: 10 },
        { id: 'm_fit', title: 'Fitness', content: 'Trains with barbell and bench press at home', tags: ['barbell', 'bench', 'gym'], pinned: false, updatedAt: 20 },
        { id: 'm_gen', title: 'Genetics', content: 'Interested in CRISPR and longevity', tags: ['crispr', 'genetics'], pinned: false, updatedAt: 30 }
      ]
    };

    // Turn 1: prompt about OS/DSA -> includes pinned, skips unrelated fitness/genetics
    var r1 = Engine.selectContextMemories({
      profile: profile,
      promptText: 'Help me study Operating Systems deadlocks',
      mode: 'smart',
      threadState: null,
      maxContextChars: 1400,
      driftInterval: 10
    });
    assert(r1.shouldInject === true, 'Turn 1 should inject');
    assert(r1.selected.length === 1 && r1.selected[0].id === 'm_pin', 'Turn 1 includes pinned item');
    assert(r1.text.indexOf('AI Context Switch') !== -1, 'Contains switch header');
    assert(r1.text.length <= 1400, 'Respects char budget');

    // Turn 2: generic follow-up -> should NOT re-inject
    var tState = { turnCount: r1.nextTurnCount, injectedIds: ['m_pin'] };
    var r2 = Engine.selectContextMemories({
      profile: profile,
      promptText: 'Can you explain step 2 again?',
      mode: 'smart',
      threadState: tState,
      maxContextChars: 1400,
      driftInterval: 10
    });
    assert(r2.shouldInject === false, 'Turn 2 generic follow-up should skip');

    // Turn 3: topic shift to barbell workout -> injects Fitness memory
    tState.turnCount = r2.nextTurnCount;
    var r3 = Engine.selectContextMemories({
      profile: profile,
      promptText: 'Design a barbell bench press routine for me',
      mode: 'smart',
      threadState: tState,
      maxContextChars: 1400,
      driftInterval: 10
    });
    assert(r3.shouldInject === true, 'Topic shift should inject newly relevant memory');
    assert(r3.selected.some(function (m) { return m.id === 'm_fit'; }), 'Includes fitness memory');
    assert(!r3.selected.some(function (m) { return m.id === 'm_pin'; }), 'Does not repeat pinned on middle turn');

    // Turn 11: drift refresh
    tState.turnCount = 10;
    tState.injectedIds.push('m_fit');
    var r11 = Engine.selectContextMemories({
      profile: profile,
      promptText: 'What should I do next?',
      mode: 'smart',
      threadState: tState,
      maxContextChars: 1400,
      driftInterval: 10
    });
    assert(r11.shouldInject === true && r11.isRefresh === true, 'Turn 11 triggers drift refresh');
    assert(r11.text.indexOf('AI Context Refresh') !== -1, 'Refresh header present');
  });

  test('manual mode and marker protection', function () {
    var profile = {
      id: 'core',
      name: 'Core',
      memories: [{ id: 'm1', title: 'Role', content: 'Developer', tags: [], pinned: true }]
    };
    var autoRes = Engine.selectContextMemories({
      profile: profile,
      promptText: 'hello',
      mode: 'manual'
    });
    assert(autoRes.shouldInject === false, 'manual mode does not auto-inject');

    var manualRes = Engine.selectContextMemories({
      profile: profile,
      promptText: 'hello',
      mode: 'manual',
      forceManual: true
    });
    assert(manualRes.shouldInject === true, 'forceManual injects in manual mode');
    assert(Engine.hasContextMarker(manualRes.text) === true, 'marker detected');
  });

  test('parseRememberCommand parses fact and hashtags', function () {
    var none = Engine.parseRememberCommand('regular prompt text');
    assert(none.matched === false, 'regular text ignored');

    var res = Engine.parseRememberCommand('/remember OS exam is next Monday #os #exam');
    assert(res.matched === true, 'matches /remember');
    assert(res.content === 'OS exam is next Monday', 'strips tags from content');
    assert(res.tags.length === 2 && res.tags[0] === 'os' && res.tags[1] === 'exam', 'extracts tags');
  });

  test('parseMemoryUpdateBlock extracts distilled facts', function () {
    var reply = [
      'Sure, here is the summary:',
      '[MEMORY_UPDATE]',
      '- **DSA Focus:** Practicing dynamic programming patterns daily',
      '- **Diet:** Prefers high-protein vegetarian dairy meals',
      '[/MEMORY_UPDATE]'
    ].join('\n');
    var items = Engine.parseMemoryUpdateBlock(reply);
    assert(items.length === 2, 'parses 2 bullets');
    assert(items[0].title === 'DSA Focus', 'extracts bold title');
    assert(items[1].content.indexOf('vegetarian') !== -1, 'extracts content');
  });

  test('parseMarkdownProfile and exportProfileToMarkdown round-trip', function () {
    var md = [
      '## Basic Introduction',
      '- **Name:** Birjesh Khatana',
      '## Hobbies',
      '- **Gaming:** Plays PUBG / BGMI.'
    ].join('\n');
    var items = Engine.parseMarkdownProfile(md);
    assert(items.length === 2, 'parses markdown items');
    assert(items[0].pinned === true, 'Basic Introduction auto-pinned');
    assert(items[1].pinned === false, 'Hobbies unpinned');

    var exported = Engine.exportProfileToMarkdown({ id: 'c', name: 'Core', memories: items });
    assert(exported.indexOf('# Core') !== -1, 'exports heading');
    assert(exported.indexOf('Birjesh Khatana') !== -1, 'exports content');
  });

  log('Summary: ' + passed + ' assertions passed, ' + failed + ' failed.');
  if (failed > 0 && typeof quit === 'function') {
    quit(1);
  }
})();
