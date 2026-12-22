"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.chatCanThink = chatCanThink;
exports.chatRunsInCloud = chatRunsInCloud;
exports.useChatCanThink = useChatCanThink;
exports.useChatRunsInCloud = void 0;
var _graphqlTypes = require("../generated/graphql-types");
var _meraProtocolStore = require("../stores/mera-protocol-store");
var _profiles = require("./profiles");
var _router = require("./router");
// Where CHAT runs. Private cloud runs everything in the cloud; On this phone runs
// chat on the phone unless the reader turned on cloud chat (`chatInCloud`), and
// even then the feed, topic gen and every background job stay on the phone
// (they read `processingMode`, never this). The gate's async twin of this rule is
// `assertCloudAllowed('chat')` in on-device-gate.ts.

const runsInCloud = s => s.processingMode !== _graphqlTypes.ProcessingMode.OnDevice || s.chatInCloud === true;

/** True when a chat turn uses the cloud engine, model and tools. */
function chatRunsInCloud() {
  return runsInCloud(_meraProtocolStore.useMeraProtocolStore.getState());
}

/** Reactive `chatRunsInCloud()` for components. */
const useChatRunsInCloud = () => (0, _meraProtocolStore.useMeraProtocolStore)(runsInCloud);

/**
 * True when Thinking can change a chat turn: chat runs in the cloud and the model it uses first can think.
 * The transports never ask a harness with `thinking` false to think, so on one the switch would do nothing.
 */
exports.useChatRunsInCloud = useChatRunsInCloud;
function chatCanThink() {
  return (0, _router.routeLane)('chat-tools')[0]?.params.thinking === true;
}

/** Reactive `chatCanThink()`: follows the routing table, the mode and lane outages. */
function useChatCanThink() {
  const active = (0, _router.useRoutingState)().lanes['chat-tools'].active;
  return active !== null && (0, _profiles.isProfileId)(active.id) && _profiles.PROFILES[active.id].params.thinking === true;
}