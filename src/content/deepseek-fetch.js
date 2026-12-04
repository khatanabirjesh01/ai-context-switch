/**
 * Page-world (MAIN) fetch hook for invisible context injection on chat.deepseek.com.
 * Keeps DeepSeek's input box and chat bubbles clean while enriching outgoing prompts.
 */
(function () {
  'use strict';

  if (window.__aicsFetchHooked || typeof window.fetch !== 'function') return;
  window.__aicsFetchHooked = true;

  const origFetch = window.fetch;
  const pending = new Map();
  let seq = 0;

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.__aics !== 'ENRICH_RES' || !msg.reqId) return;
    const resolve = pending.get(msg.reqId);
    if (!resolve) return;
    pending.delete(msg.reqId);
    resolve(msg.enrichedPrompt || null);
  });

  function requestEnrichment(prompt) {
    return new Promise((resolve) => {
      const reqId = `aics_${Date.now().toString(36)}_${++seq}`;
      const timer = window.setTimeout(() => {
        if (pending.has(reqId)) {
          pending.delete(reqId);
          resolve(null);
        }
      }, 180);

      pending.set(reqId, (result) => {
        window.clearTimeout(timer);
        resolve(result);
      });

      window.postMessage(
        {
          __aics: 'ENRICH_REQ',
          reqId,
          prompt,
          pathname: window.location.pathname || '/'
        },
        window.location.origin
      );
    });
  }

  function getUrl(input) {
    if (typeof input === 'string') return input;
    if (input && typeof input.url === 'string') return input.url;
    return '';
  }

  function getMethod(input, init) {
    if (init && init.method) return String(init.method).toUpperCase();
    if (input && typeof input.method === 'string') return String(input.method).toUpperCase();
    return 'GET';
  }

  function findPromptKey(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const keys = ['prompt', 'content', 'message'];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof payload[k] === 'string' && payload[k].trim().length > 0) {
        return k;
      }
    }
    return null;
  }

  window.fetch = async function (input, init) {
    try {
      const method = getMethod(input, init);
      const url = getUrl(input);

      if (method === 'POST' && /\/api\/.*\/chat/i.test(url)) {
        let bodyText = null;
        if (init && typeof init.body === 'string') {
          bodyText = init.body;
        } else if (typeof Request !== 'undefined' && input instanceof Request && (!init || init.body === undefined)) {
          bodyText = await input.clone().text();
        }

        if (bodyText && bodyText.trimStart().startsWith('{')) {
          const payload = JSON.parse(bodyText);
          const promptKey = findPromptKey(payload);
          if (promptKey && !payload[promptKey].trimStart().startsWith('[AI Context ')) {
            const enriched = await requestEnrichment(payload[promptKey]);
            if (typeof enriched === 'string' && enriched.length > 0) {
              payload[promptKey] = enriched;
              const nextBody = JSON.stringify(payload);
              if (typeof Request !== 'undefined' && input instanceof Request && (!init || init.body === undefined)) {
                const nextReq = new Request(input, { body: nextBody });
                return origFetch.call(this, nextReq);
              }
              const nextInit = Object.assign({}, init || {}, { body: nextBody });
              return origFetch.call(this, input, nextInit);
            }
          }
        }
      }
    } catch (_) {
      // Fall back to untouched original request on any error
    }

    return origFetch.apply(this, arguments);
  };
})();
