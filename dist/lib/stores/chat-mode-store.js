"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.useChatModeStore = void 0;
var _zustand = require("zustand");
var _logger = _interopRequireDefault(require("../logger"));
var _settingService = require("../database/services/setting-service");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
const SETTING_KEY = 'chat_thinking';

/** The chat's Fast or Thinking choice, kept on this device. Fast (thinking off) by default. */

const useChatModeStore = exports.useChatModeStore = (0, _zustand.create)()(set => ({
  thinking: false,
  hydrated: false,
  hydrate: async () => {
    try {
      const raw = await (0, _settingService.getSetting)(SETTING_KEY);
      set({
        thinking: raw === '1',
        hydrated: true
      });
    } catch (err) {
      _logger.default.captureException(err, {
        tags: {
          store: 'chat-mode-store'
        }
      });
      set({
        hydrated: true
      });
    }
  },
  setThinking: value => {
    set({
      thinking: value
    });
    (0, _settingService.setSetting)(SETTING_KEY, value ? '1' : '0').catch(err => _logger.default.captureException(err, {
      tags: {
        store: 'chat-mode-store'
      }
    }));
  }
}));