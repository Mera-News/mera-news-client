"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.resetPickSlots = resetPickSlots;
exports.usePickSlots = usePickSlots;
exports.writeSlot = writeSlot;
var _react = require("react");
var _settingService = require("../database/services/setting-service");
var _logger = _interopRequireDefault(require("../logger"));
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// Which saved pick each onboarding page holds, by id. A page shows the pick it saved, not the nth in save
// order, so replacing follow 1 never moves follow 2 onto its page. Kept in a settings row so a resume finds
// the same pages; a page with no slot yet (an older install) falls back to save order.

const KEY = 'onboarding_pick_slots';
let slots = {};
let loaded = false;
const listeners = new Set();
const emit = () => listeners.forEach(l => l());
async function load() {
  if (loaded) return slots;
  try {
    const raw = await (0, _settingService.getSetting)(KEY);
    // A write that landed while reading wins.
    if (!loaded) slots = {
      ...(raw ? JSON.parse(raw) : {}),
      ...slots
    };
  } catch (error) {
    _logger.default.warn('[onboarding] pick slots not read', {
      error: String(error)
    });
  }
  loaded = true;
  emit();
  return slots;
}

/** Record the pick a page now holds. */
async function writeSlot(slot, id) {
  await load();
  slots = {
    ...slots,
    [slot]: id
  };
  emit();
  await (0, _settingService.setSetting)(KEY, JSON.stringify(slots));
}

/** The pages' picks, live; empty until the row is read. */
function usePickSlots() {
  return (0, _react.useSyncExternalStore)(listener => {
    listeners.add(listener);
    if (!loaded) void load();
    return () => listeners.delete(listener);
  }, () => slots);
}

/** Tests start from an empty database: forget what this process read. */
function resetPickSlots() {
  slots = {};
  loaded = false;
}