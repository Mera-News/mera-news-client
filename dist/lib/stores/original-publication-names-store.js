"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.useOriginalPublicationNamesStore = void 0;
var _zustand = require("zustand");
var _settingService = require("../database/services/setting-service");
var _logger = _interopRequireDefault(require("../logger"));
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// original-publication-names-store: the "Original publication names" switch. On,
// every publication is named as it names itself, whatever the app language. A
// device preference; publication-display-service follows it.

const SETTING_KEY = 'original_publication_names';
const useOriginalPublicationNamesStore = exports.useOriginalPublicationNamesStore = (0, _zustand.create)()(set => ({
  originalNames: false,
  hydrated: false,
  hydrate: async () => {
    try {
      const raw = await (0, _settingService.getSetting)(SETTING_KEY);
      set({
        originalNames: raw === '1',
        hydrated: true
      });
    } catch (err) {
      _logger.default.captureException(err, {
        tags: {
          store: 'original-publication-names-store'
        }
      });
      set({
        hydrated: true
      });
    }
  },
  setOriginalNames: value => {
    set({
      originalNames: value
    });
    (0, _settingService.setSetting)(SETTING_KEY, value ? '1' : '0').catch(err => _logger.default.captureException(err, {
      tags: {
        store: 'original-publication-names-store'
      }
    }));
  }
}));