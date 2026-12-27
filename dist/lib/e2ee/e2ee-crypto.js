"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.V2_ALGO = exports.ModelKeyValidationError = exports.ModelKeyAlgoMismatchError = exports.CLIENT_SECRET_LEN = void 0;
exports.algoForKeyBytes = algoForKeyBytes;
exports.buildE2EEHeaders = buildE2EEHeaders;
exports.buildE2EEV2Headers = buildE2EEV2Headers;
exports.bytesToHex = bytesToHex;
exports.decryptContent = decryptContent;
exports.encryptContent = encryptContent;
exports.hasNativeSecp256k1 = void 0;
exports.hexToBytes = hexToBytes;
exports.openField = openField;
exports.sealField = sealField;
exports.setNativeSecp256k1 = setNativeSecp256k1;
exports.setNativeX25519 = setNativeX25519;
exports.v2Aad = v2Aad;
var _ed = require("@noble/curves/ed25519.js");
var _secp256k = require("@noble/curves/secp256k1.js");
var _hkdf = require("@noble/hashes/hkdf.js");
var _sha = require("@noble/hashes/sha2.js");
var _chacha = require("@noble/ciphers/chacha.js");
var _aes = require("@noble/ciphers/aes.js");
var _utils = require("@noble/ciphers/utils.js");
// e2ee-crypto — the E2EE PRIMITIVES, importable from Node.
//
// WHY THIS IS SEPARATE. `e2ee-service.ts` imports `getJwtToken` (better-auth),
// `logger` (Sentry + RN AppState), `gatewayRateLimiter` and `INFERENCE_ENDPOINT`
// (expo-constants) at module scope, so anything that wants `encryptContent`
// drags all four in and cannot load outside React Native. Everything here is
// pure `@noble` plus its own helpers, so a Node harness can build and open a
// real envelope without a device.
//
// NOTHING MOVED BUT THE LOCATION. The curve code, the blob layouts and the algo
// guard are byte-identical to what shipped in `e2ee-service.ts`; this is the one
// area where a "while I am here" tidy is silent locally and surfaces only as a
// NEAR `400 Decryption failed` from another repo. `e2ee-service` re-exports
// every symbol below, so no call site changed.
//
// The ONE signature difference: `encryptContent` and `decryptContent` take an
// `endpoint` for the typed error's detail field, because the value they used to
// read (`ATTESTATION_API`) is derived from `INFERENCE_ENDPOINT` and is exactly
// the impurity this module exists to shed. `e2ee-service` passes it in thin
// wrappers, so Sentry still records the same value it always did.
//
// THE ALGO GUARD TRAVELS WITH THE PRIMITIVES, deliberately. MERA-APP-39 was a
// stale stored algo paired with a freshly attested key of the wrong curve
// throwing an untyped noble error at ENCRYPT time and re-driving a poller every
// ~7s. A Node caller that got the primitives without that guard would be able to
// reproduce it off-device, which is the opposite of useful.

const TAG = '[E2EE]';

/** Signing/encryption algorithm family, keyed off the attestation key length.
 *  32-byte model key → 'ed25519'; 64-byte secp256k1 key → 'ecdsa'. */

/** Client secret length for BOTH families — Ed25519 seeds and secp256k1 scalars
 *  are each 32 bytes. A persisted key of any other length is corrupt. */
const CLIENT_SECRET_LEN = exports.CLIENT_SECRET_LEN = 32;

/** The single place the key-length → curve mapping lives. Every path that pairs
 *  a model key with an algo must agree, or the wrong curve's primitive receives
 *  the key and throws an untyped noble error deep in the stack (see
 *  {@link ModelKeyAlgoMismatchError}). */
function algoForKeyBytes(len) {
  if (len === 32) return 'ed25519';
  if (len === 64) return 'ecdsa';
  throw new Error(`NEAR attestation: unsupported signing-key length ${len} (expected 32 Ed25519 or 64 secp256k1)`);
}

// ─── Per-algo wire constants ─────────────────────────────────────────────────
// The HKDF `info` string mirrors NEAR's `{algo}_encryption` convention — the
// working ed25519 path uses 'ed25519_encryption', so the ecdsa path uses
// 'ecdsa_encryption' (corroborated by the venice-e2ee reference, identical
// primitive stack). Each value below is isolated as a named constant so a
// single-line change corrects it if a live NEAR interop test disproves it.
const HKDF_INFO_ED25519 = new TextEncoder().encode('ed25519_encryption');
const HKDF_INFO_ECDSA = new TextEncoder().encode('ecdsa_encryption');

// ed25519 blob: ephX25519Pub(32) ‖ nonce(24) ‖ ct+tag
const ED25519_EPH_PUB_LEN = 32;
const ED25519_NONCE_LEN = 24;
// ecdsa blob: ephSecp256k1Pub(65, uncompressed 0x04) ‖ iv(12) ‖ ct+tag
const ECDSA_EPH_PUB_LEN = 65;
const ECDSA_IV_LEN = 12;
const GCM_TAG_LEN = 16;

/** Envelope version sent in X-Encryption-Version; '2' for both algo families. */
const ENCRYPTION_VERSION = '2';

/** RedPill's E2EE v2 headers (Dstack-TEE private-ai-gateway spec/e2ee-v2.md). No
 *  `X-Signing-Algo`: sending it selects RedPill's legacy path. `X-Mera-Provider`
 *  rides here so every call site that spreads `ctx.headers` routes to RedPill. */

/** What a v2 ciphertext's AAD binds besides the field: one request's model, nonce and time.
 *  RedPill rejects a reused nonce, so one v2 context serves ONE upstream request. */

/** Per-request crypto state. `privateKey` is the client's secret (Ed25519 or
 *  secp256k1, both 32 bytes) — needed at response-decryption time. Kept as
 *  bytes for in-flight use; serialized to hex for durable storage. `algo` must
 *  travel with the key so decryption picks the matching curve. */

function bytesToHex(b) {
  let hex = '';
  for (let i = 0; i < b.length; i++) hex += b[i].toString(16).padStart(2, '0');
  return hex;
}
function hexToBytes(hex) {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error('Invalid hex string');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.substring(i * 2, i * 2 + 2), 16);
  }
  return out;
}
/**
 * Thrown when the model's attestation key cannot be used for E2EE — currently a
 * 64-byte ecdsa key that is NOT a valid raw secp256k1 (x, y) point. NEAR's fleet
 * occasionally attests a same-length key that is not on the secp256k1 curve; the
 * legacy path only discovered this deep inside noble's `getSharedSecret` at
 * ENCRYPT time ("bad point: is not on curve"), which was uncaught at submit and
 * re-drove the scoring poller every ~7s (MERA-APP-39, 60 events). Detecting it
 * at attestation-fetch time and surfacing a TYPED error lets the caller
 * terminate the affected batch/run instead of looping.
 */
class ModelKeyValidationError extends Error {
  constructor(message, details) {
    super(message);
    this.keyHex = void 0;
    this.algo = void 0;
    this.model = void 0;
    this.endpoint = void 0;
    this.name = 'ModelKeyValidationError';
    this.keyHex = details.keyHex;
    this.algo = details.algo;
    this.model = details.model;
    this.endpoint = details.endpoint;
    if (details.cause !== undefined) {
      this.cause = details.cause;
    }
    // Preserve instanceof across the TS/Babel transpile of `extends Error`.
    Object.setPrototypeOf(this, ModelKeyValidationError.prototype);
  }
}

/**
 * Thrown when a model key and the algo it is paired with disagree — the model
 * key is 64-byte secp256k1 but the context says 'ed25519', or vice versa.
 *
 * This is the root cause of MERA-APP-39. `rebuildE2EEContext` used to warn and
 * keep the STORED algo while adopting the FRESHLY-ATTESTED model key; since
 * NEAR's fleet load-balances curves and the attestation cache only lives 30
 * minutes, a run persisted under ed25519 could be rebuilt against a 64-byte
 * ecdsa key. `encryptEd25519` then fed 64 bytes to `ed25519.utils.toMontgomery`
 * and threw an UNTYPED `"point" expected Uint8Array of length 32, got
 * length=64` — at ENCRYPT time, before any POST, which the old comment here did
 * not anticipate (it assumed a divergence would surface at decrypt). Nothing
 * caught it, so it re-drove the scoring poller every ~7s and the run never
 * terminated, which in turn made every feed-sync cycle a no-op for up to 30
 * minutes at a stretch.
 *
 * Subclassing ModelKeyValidationError is deliberate: the existing terminal
 * handlers in scoring-pipeline already catch that type, so a mismatch now fails
 * the affected batch/run instead of looping, with no call-site changes.
 */
exports.ModelKeyValidationError = ModelKeyValidationError;
class ModelKeyAlgoMismatchError extends ModelKeyValidationError {
  constructor(message, details) {
    super(message, details);
    this.name = 'ModelKeyAlgoMismatchError';
    // Re-set after super(): the base ctor pins the prototype to its own.
    Object.setPrototypeOf(this, ModelKeyAlgoMismatchError.prototype);
  }
}

/**
 * The request headers for one E2EE context.
 *
 * Extracted because the rule in the last line was written TWICE, in
 * `prepareE2EEContext` and `rebuildE2EEContext`, and it is the rule that fails
 * silently: the version header is present for ed25519 and ABSENT for ecdsa, and
 * getting it wrong is not rejected by the gateway (a pure proxy) but by NEAR,
 * as a `400` carrying `Decryption failed`. Two copies of a rule whose breakage
 * surfaces in another repo is a drift risk, not a style preference.
 */
exports.ModelKeyAlgoMismatchError = ModelKeyAlgoMismatchError;
function buildE2EEHeaders(algo, clientPubKeyHex, modelPubKeyHex) {
  return {
    'X-Signing-Algo': algo,
    'X-Client-Pub-Key': clientPubKeyHex,
    'X-Model-Pub-Key': modelPubKeyHex,
    ...(algo === 'ecdsa' ? {} : {
      'X-Encryption-Version': ENCRYPTION_VERSION
    })
  };
}
function encryptContent(plaintext, ctx, endpoint = '') {
  if (ctx.v2) throw new Error(`${TAG} encryptContent: a v2 context seals through sealField (the AAD needs the field path)`);
  // Last line of defence before the raw curve primitives. Any path that builds
  // a context pairing a key with the wrong algo fails HERE, typed and
  // attributable, rather than as an untyped noble error several frames deeper
  // (MERA-APP-39). `rebuildE2EEContext` is the path that used to do this, but
  // the assertion is cheap and covers callers not yet written.
  const keyAlgo = algoForKeyBytes(hexToBytes(ctx.modelPubKeyHex).length);
  if (keyAlgo !== ctx.algo) {
    throw new ModelKeyAlgoMismatchError(`${TAG} encryptContent: model key is ${keyAlgo} but context algo is ${ctx.algo}`, {
      keyHex: ctx.modelPubKeyHex,
      algo: ctx.algo,
      model: '(unknown)',
      endpoint
    });
  }
  return ctx.algo === 'ecdsa' ? encryptEcdsa(plaintext, ctx.modelPubKeyHex) : encryptEd25519(plaintext, ctx.modelPubKeyHex);
}

/** Decrypt a server→client blob. `algo` MUST match the context the request was
 *  encrypted under (persisted alongside the key for the async path). Defaults
 *  to 'ed25519' so legacy callers and jobs written before the ecdsa split keep
 *  working. */
function decryptContent(hexBlob, privateKey, algo = 'ed25519', endpoint = '') {
  // Both curves use a 32-byte client secret; anything else is a corrupt or
  // truncated persisted key and would otherwise throw untyped inside noble.
  if (privateKey.length !== CLIENT_SECRET_LEN) {
    throw new ModelKeyAlgoMismatchError(`${TAG} decryptContent: client secret is ${privateKey.length} bytes, expected ${CLIENT_SECRET_LEN} (algo=${algo})`, {
      keyHex: '',
      algo,
      model: '(unknown)',
      endpoint
    });
  }
  return algo === 'ecdsa' ? decryptEcdsa(hexBlob, privateKey) : decryptEd25519(hexBlob, privateKey);
}

// ─── ed25519: X25519 ECDH + XChaCha20-Poly1305 ───────────────────────────────

/** Raw X25519 (RFC 7748): a 32-byte secret and a 32-byte public key in, the 32-byte shared value out. */

let nativeX25519 = null;

/** Lets a host lend its own X25519, which is far faster than JS on Hermes. Null goes back to JS. */
function setNativeX25519(fn) {
  nativeX25519 = fn;
}

/** JS answers whenever the host's function cannot, and it refuses an all-zero shared value by throwing. */
function sharedX25519(secret, publicKey) {
  try {
    const shared = nativeX25519?.(secret, publicKey);
    if (shared?.length === 32 && shared.some(b => b !== 0)) return shared;
  } catch {
    // Not on this phone, or a key it refuses: JS gives the verdict.
  }
  return _ed.x25519.getSharedSecret(secret, publicKey);
}
function encryptEd25519(plaintext, modelPubKeyHex) {
  // Model's Ed25519 pubkey → X25519 pubkey
  const modelX25519Pub = _ed.ed25519.utils.toMontgomery(hexToBytes(modelPubKeyHex));

  // Ephemeral X25519 key pair for this message
  const ephSecret = (0, _utils.randomBytes)(32);
  const ephPublic = _ed.x25519.getPublicKey(ephSecret);

  // ECDH + HKDF
  const shared = sharedX25519(ephSecret, modelX25519Pub);
  const key = (0, _hkdf.hkdf)(_sha.sha256, shared, undefined, HKDF_INFO_ED25519, 32);
  const nonce = (0, _utils.randomBytes)(ED25519_NONCE_LEN);
  const ct = (0, _chacha.xchacha20poly1305)(key, nonce).encrypt(new TextEncoder().encode(plaintext));
  const blob = new Uint8Array(ED25519_EPH_PUB_LEN + ED25519_NONCE_LEN + ct.length);
  blob.set(ephPublic, 0);
  blob.set(nonce, ED25519_EPH_PUB_LEN);
  blob.set(ct, ED25519_EPH_PUB_LEN + ED25519_NONCE_LEN);
  return bytesToHex(blob);
}
function decryptEd25519(hexBlob, edPrivateKey) {
  const blob = hexToBytes(hexBlob);
  const headerLen = ED25519_EPH_PUB_LEN + ED25519_NONCE_LEN;
  if (blob.length < headerLen + 1) {
    throw new Error(`NEAR decrypt: blob too short (${blob.length} bytes)`);
  }
  const ephPub = blob.slice(0, ED25519_EPH_PUB_LEN);
  const nonce = blob.slice(ED25519_EPH_PUB_LEN, headerLen);
  const ct = blob.slice(headerLen);

  // Our Ed25519 secret → X25519 secret, then ECDH with server's ephemeral
  // X25519 pubkey from the blob.
  const xSecret = _ed.ed25519.utils.toMontgomerySecret(edPrivateKey);
  const shared = sharedX25519(xSecret, ephPub);
  const key = (0, _hkdf.hkdf)(_sha.sha256, shared, undefined, HKDF_INFO_ED25519, 32);
  const plaintext = (0, _chacha.xchacha20poly1305)(key, nonce).decrypt(ct);
  return new TextDecoder().decode(plaintext);
}

// ─── ecdsa: secp256k1 ECDH + AES-256-GCM ─────────────────────────────────────
// secp256k1 signs and does ECDH on the same curve, so the client secret is used
// directly (no Ed25519→Montgomery conversion). The 32-byte x-coordinate of the
// shared point feeds HKDF. Blob: ephPub(65, uncompressed) ‖ iv(12) ‖ ct+tag.

/** `secret` times `publicKey` on secp256k1: a 32-byte secret and a 65-byte uncompressed point in, the
 *  product out in the same 65-byte form. It must refuse, by throwing, a point off the curve. */

let nativeSecp256k1 = null;

/** Lets a host lend its own secp256k1, which is far faster than JS on Hermes. Null goes back to JS. */
function setNativeSecp256k1(fn) {
  nativeSecp256k1 = fn;
}

/** True while a host lends its own. Without it every secp256k1 step costs tens of milliseconds. */
const hasNativeSecp256k1 = () => nativeSecp256k1 !== null;

/** Null whenever the host's function cannot answer: JS then does, or gives the verdict on a bad key. */
exports.hasNativeSecp256k1 = hasNativeSecp256k1;
function nativePoint(secret, publicKey) {
  try {
    const point = nativeSecp256k1?.(secret, publicKey);
    if (point?.length === 65 && point[0] === 0x04 && point.some((b, i) => i > 0 && b !== 0)) return point;
  } catch {
    // Not on this phone, or a key it refuses.
  }
  return null;
}

/** The 32-byte x-coordinate of the shared point between `secret` and the 65-byte uncompressed `peerPub65`. */
function sharedX(secret, peerPub65) {
  return (nativePoint(secret, peerPub65) ?? _secp256k.secp256k1.getSharedSecret(secret, peerPub65)).slice(1, 33);
}
const BASE_POINT = _secp256k.secp256k1.Point.BASE.toBytes(false);

/** The 65-byte uncompressed public key of `secret`: the secret times the curve's base point. */
function publicKeyOf(secret) {
  return nativePoint(secret, BASE_POINT) ?? _secp256k.secp256k1.getPublicKey(secret, false);
}

/** ECDH → HKDF-SHA256 → AES-256 key. */
function deriveEcdsaKey(secret, peerPub65) {
  return (0, _hkdf.hkdf)(_sha.sha256, sharedX(secret, peerPub65), undefined, HKDF_INFO_ECDSA, 32);
}
function encryptEcdsa(plaintext, modelPubKeyHex) {
  // 64-byte raw x‖y attestation key → 65-byte uncompressed point (0x04 ‖ x ‖ y).
  const modelPub65 = new Uint8Array(65);
  modelPub65[0] = 0x04;
  modelPub65.set(hexToBytes(modelPubKeyHex), 1);
  const ephSecret = _secp256k.secp256k1.utils.randomSecretKey();
  const ephPublic = publicKeyOf(ephSecret);
  const key = deriveEcdsaKey(ephSecret, modelPub65);
  const iv = (0, _utils.randomBytes)(ECDSA_IV_LEN);
  const ct = (0, _aes.gcm)(key, iv).encrypt(new TextEncoder().encode(plaintext)); // tag appended

  const blob = new Uint8Array(ECDSA_EPH_PUB_LEN + ECDSA_IV_LEN + ct.length);
  blob.set(ephPublic, 0);
  blob.set(iv, ECDSA_EPH_PUB_LEN);
  blob.set(ct, ECDSA_EPH_PUB_LEN + ECDSA_IV_LEN);
  return bytesToHex(blob);
}
function decryptEcdsa(hexBlob, privateKey) {
  const blob = hexToBytes(hexBlob);
  const headerLen = ECDSA_EPH_PUB_LEN + ECDSA_IV_LEN;
  if (blob.length < headerLen + GCM_TAG_LEN) {
    throw new Error(`NEAR decrypt: ecdsa blob too short (${blob.length} bytes)`);
  }
  const ephPub = blob.slice(0, ECDSA_EPH_PUB_LEN);
  const iv = blob.slice(ECDSA_EPH_PUB_LEN, headerLen);
  const ct = blob.slice(headerLen);
  const key = deriveEcdsaKey(privateKey, ephPub);
  const plaintext = (0, _aes.gcm)(key, iv).decrypt(ct);
  return new TextDecoder().decode(plaintext);
}

// ─── RedPill E2EE v2: secp256k1 ECDH + HKDF + AES-256-GCM with a JCS AAD ─────
// Spec: Dstack-TEE/private-ai-gateway spec/e2ee-v2.md (frozen through 2027-02-10).
// Blob layout matches the NEAR ecdsa blob; the HKDF info differs and every field
// carries an AAD binding it to its path, the request's model, nonce and time.

const V2_ALGO = exports.V2_ALGO = 'secp256k1-aes-256-gcm-hkdf-sha256';
const HKDF_INFO_V2 = new TextEncoder().encode('aci.e2ee.v2.secp256k1');

/** RFC 8785 JCS of the AAD object. Every value is a string or an integer, so sorted keys
 *  plus JSON.stringify per value is exact JCS. `responseId` given = response direction. */
function v2Aad(algo, p, field, responseId) {
  const o = {
    purpose: responseId === undefined ? 'aci.e2ee.request.v2' : 'aci.e2ee.response.v2',
    algo,
    model: p.model,
    field,
    nonce: p.nonce,
    ts: p.ts,
    ...(responseId === undefined ? {} : {
      id: responseId
    })
  };
  const body = Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${JSON.stringify(o[k])}`).join(',');
  return new TextEncoder().encode(`{${body}}`);
}
function deriveV2Key(secret, peerPub65) {
  return (0, _hkdf.hkdf)(_sha.sha256, sharedX(secret, peerPub65), undefined, HKDF_INFO_V2, 32);
}

/** The v2 request headers. `modelPubKeyHex` is the raw 64-byte key; RedPill's keyset lists
 *  it as the 65-byte `04` form, and the header must equal that entry. */
function buildE2EEV2Headers(clientPubKeyHex, modelPubKeyHex, p) {
  return {
    'X-E2EE-Version': '2',
    'X-Client-Pub-Key': clientPubKeyHex,
    'X-Model-Pub-Key': `04${modelPubKeyHex}`,
    'X-E2EE-Nonce': p.nonce,
    'X-E2EE-Timestamp': String(p.ts),
    'X-Mera-Provider': 'redpill'
  };
}

/** Seal one request field (`messages.<i>.content`). NEAR contexts ignore `field`. */
function sealField(plaintext, ctx, field, endpoint = '') {
  if (!ctx.v2) return encryptContent(plaintext, ctx, endpoint);
  const modelPub65 = new Uint8Array(65);
  modelPub65[0] = 0x04;
  modelPub65.set(hexToBytes(ctx.modelPubKeyHex), 1);
  const eph = _secp256k.secp256k1.utils.randomSecretKey();
  const iv = (0, _utils.randomBytes)(ECDSA_IV_LEN);
  const ct = (0, _aes.gcm)(deriveV2Key(eph, modelPub65), iv, v2Aad(V2_ALGO, ctx.v2, field)).encrypt(new TextEncoder().encode(plaintext));
  const blob = new Uint8Array(ECDSA_EPH_PUB_LEN + ECDSA_IV_LEN + ct.length);
  blob.set(publicKeyOf(eph), 0);
  blob.set(iv, ECDSA_EPH_PUB_LEN);
  blob.set(ct, ECDSA_EPH_PUB_LEN + ECDSA_IV_LEN);
  return bytesToHex(blob);
}

/** Open one response field. `field` is its path (`choices.<index>.delta.content`) and
 *  `responseId` the clear response or chunk `id` (`''` when absent). NEAR ignores both. */
function openField(hexBlob, ctx, field, responseId, endpoint = '') {
  if (!ctx.v2) return decryptContent(hexBlob, ctx.privateKey, ctx.algo, endpoint);
  const blob = hexToBytes(hexBlob);
  const headerLen = ECDSA_EPH_PUB_LEN + ECDSA_IV_LEN;
  if (blob.length < headerLen + GCM_TAG_LEN) {
    throw new Error(`RedPill decrypt: v2 blob too short (${blob.length} bytes)`);
  }
  const key = deriveV2Key(ctx.privateKey, blob.slice(0, ECDSA_EPH_PUB_LEN));
  const aad = v2Aad(V2_ALGO, ctx.v2, field, responseId);
  return new TextDecoder().decode((0, _aes.gcm)(key, blob.slice(ECDSA_EPH_PUB_LEN, headerLen), aad).decrypt(blob.slice(headerLen)));
}