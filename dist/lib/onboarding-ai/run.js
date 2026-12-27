"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.REQUEST_TIMEOUT_MS = exports.OVERALL_TIMEOUT_MS = void 0;
exports.runTask = runTask;
var _logger = _interopRequireDefault(require("../logger"));
var _cloudComplete = require("../llm/cloudComplete");
var _completeLocal = require("../llm/completeLocal");
var _onDeviceGate = require("../llm/on-device-gate");
var _prewarm = require("../llm/prewarm");
var _structuredJson = require("../mera-protocol-toolkit/core/structured-json");
var _networkStore = require("../stores/network-store");
var _supportedLanguages = require("../supported-languages");
var _prompts = require("./prompts");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// One onboarding model call: skip when it cannot be reached, run it in the mode the reader chose,
// and return the parsed reply or null. Nothing here throws, and nothing is reported to Sentry
// (an exhausted cloud lane is already reported by the router). Logs carry no text.

const OVERALL_TIMEOUT_MS = exports.OVERALL_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = exports.REQUEST_TIMEOUT_MS = 6_000;
const HINT_TOKENS = 160;
/** Ten hints, each with its headline number. */
const TODAY_TOKENS = 400;
const REPLY_TOKENS = 1000;
/** Tasks that stay open to readers without Mera AI access. */
const FOLLOW_TASKS = new Set(['follow-hints', 'follow-world', 'follow-today', 'follow-complete']);

/** The cloud reply is read loosely on the kind, which the caller maps to generic. */
function cloudSchema(task) {
  const schema = _prompts.ONBOARDING_SCHEMAS[task];
  if (task === 'follow-hints') {
    // A hint that lost its headline number is still a hint; on device the schema asks for it.
    const hints = JSON.parse(JSON.stringify(schema));
    hints.properties.hints.items.required = ['text'];
    return hints;
  }
  if (task === 'follow-world' || task === 'follow-today') {
    // An English reader's reply has no text, and a story that lost its number or kind fails in the caller, alone.
    const loose = JSON.parse(JSON.stringify(schema));
    loose.required = [];
    for (const {
      items
    } of Object.values(loose.properties)) {
      items.required = ['search'];
      for (const key of ['headline', 'kind', 'news', 'person']) delete items.properties[key];
    }
    return loose;
  }
  if (task === 'follow-complete') {
    // A story with a field missing fails in the caller, alone, and so does one Mera knows itself (`known`).
    const loose = JSON.parse(JSON.stringify(schema));
    loose.properties.options.items.required = [];
    delete loose.properties.options.items.properties.headline;
    // What the words were taken to mean; the phone's prompt asks for it no more than its schema does.
    loose.properties.meant = {
      type: 'array',
      items: {
        type: 'string'
      }
    };
    return loose;
  }
  if (task !== 'clean-fact') return schema;
  const loose = JSON.parse(JSON.stringify(schema));
  delete loose.properties.versions.items.properties.kind.enum;
  // The cloud prompt alone may ask for one missing detail (the device prompt has no room for it).
  loose.properties.ask = {
    type: 'object',
    properties: {
      question: {
        type: 'string'
      },
      options: {
        type: 'array',
        items: {
          type: 'string'
        },
        maxItems: 3
      }
    },
    required: ['question', 'options']
  };
  return loose;
}

/** Settles with `work`, or with undefined once `signal` aborts; a result after the abort is dropped. */
function until(work, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve(undefined);
    const onAbort = () => resolve(undefined);
    signal.addEventListener('abort', onAbort, {
      once: true
    });
    work.then(v => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? undefined : v);
    }, e => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) resolve(undefined);else reject(e);
    });
  });
}
async function runTask(input, opts) {
  const started = Date.now();
  const done = (outcome, length = 0) => {
    _logger.default.info('[onboarding-ai] call', {
      task: input.task,
      ms: Date.now() - started,
      outcome,
      length
    });
    return null;
  };
  if (opts.signal?.aborted) return done('aborted');
  const device = await (0, _onDeviceGate.isOnDeviceMode)();
  // The phone's model needs no network; the cloud skips offline and after a failed readiness ping.
  if (!device && !_networkStore.useNetworkStore.getState().isConnected) return done('offline');
  if (!device && _prewarm.useChatReadiness.getState().status === 'error') return done('not-ready');
  const controller = new AbortController();
  const stop = () => controller.abort();
  opts.signal?.addEventListener('abort', stop, {
    once: true
  });
  const timer = setTimeout(stop, OVERALL_TIMEOUT_MS);
  try {
    const {
      system,
      prompt,
      schema
    } = (0, _prompts.buildOnboardingPrompt)(input, device ? 'device' : 'cloud', (0, _supportedLanguages.promptLanguageName)(opts.language));
    const maxTokens = input.task === 'follow-hints' ? TODAY_TOKENS : input.task === 'fact-hints' ? HINT_TOKENS : REPLY_TOKENS;
    // The same names every time, so the news check's searches are ones the server already knows.
    const temperature = input.task === 'follow-world' ? 0 : 0.3;
    let value;
    if (device) {
      const reply = await until((0, _completeLocal.completeLocalStructured)({
        systemPrompt: system,
        prompt,
        schema,
        maxTokens,
        temperature
      }), controller.signal);
      value = reply !== undefined && (0, _structuredJson.fitsSchema)(reply, schema) ? reply : undefined;
    } else {
      const text = await (0, _cloudComplete.cloudComplete)({
        systemPrompt: system,
        prompt,
        route: 'chat-single',
        maxTokens,
        temperature
      }, {
        lane: 'interactive',
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        signal: controller.signal,
        ...(FOLLOW_TASKS.has(input.task) ? {
          meraLane: 'follow'
        } : {})
      });
      value = controller.signal.aborted ? undefined : (0, _structuredJson.readStructured)(text, cloudSchema(input.task));
    }
    if (value === undefined) {
      done(controller.signal.aborted ? 'aborted' : 'unreadable');
      return null;
    }
    _logger.default.info('[onboarding-ai] call', {
      task: input.task,
      ms: Date.now() - started,
      outcome: 'ok',
      length: JSON.stringify(value).length
    });
    return value;
  } catch {
    return done(controller.signal.aborted ? 'aborted' : 'failed');
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', stop);
  }
}