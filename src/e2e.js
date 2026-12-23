/***********************************************************************
 *          e2e.js
 *
 *      End-to-end encrypted values: the key of the END USER.
 *
 *      A column of a treedb flagged `e2e` holds a value that only its
 *      end user can read. THIS code, in the client, encrypts it; the
 *      backend keeps the text it is given and has no key:
 *
 *          e2e:1:<key id>:<nonce>:<ciphertext>
 *
 *      The backend refuses a plain value in such a column, and cannot
 *      filter, sort nor check what is inside.
 *
 *      The keys
 *      --------
 *      The values are encrypted with a random DATA KEY of 256 bits
 *      (AES-256-GCM, a random nonce of 96 bits for each value). The data
 *      key never leaves the client in clear: it is kept WRAPPED by a key
 *      derived from the passphrase of the user (Argon2id, RFC 9106), in
 *      a KEY DESCRIPTOR that has no secret in clear and that the
 *      application stores wherever it wants, usually in the node of the
 *      user:
 *
 *          {
 *              "e2e": 1,
 *              "kdf": "Argon2id",
 *              "memory_kib": 65536,
 *              "passes": 3,
 *              "lanes": 4,
 *              "salt": "<base64>",
 *              "key_id": "<8 hex digits>",
 *              "wrapped_key": "<base64 nonce>:<base64 ciphertext>"
 *          }
 *
 *      A second device of the user opens the same descriptor with the
 *      same passphrase. A new passphrase wraps the same data key again
 *      (e2e_change_passphrase()): no value is encrypted again. A
 *      descriptor made with another passphrase for the same data key is
 *      a RECOVERY key, for the organisation that wants one.
 *
 *      A LOST PASSPHRASE IS LOST DATA, when no other descriptor of the
 *      data key exists. Nobody else has the key: that is the point.
 *
 *      The descriptor is all that an OFFLINE attack needs: who has it
 *      (the platform, each backup of it) tries passphrases at its own
 *      speed, with no server in between. Argon2id makes each try fill 64
 *      MiB of memory three times, so a graphics card, which has thousands
 *      of cores and not the memory for them all, tries few at once. It
 *      makes a good passphrase much more expensive to find, and it does
 *      not save one that is in a list. So a NEW passphrase has
 *      E2E_MIN_PASSPHRASE_LENGTH characters at least, and the application
 *      should ask for several words.
 *
 *      Argon2id is not in WebCrypto: it is JavaScript (the library
 *      @noble/hashes), about half a second in a computer and more in a
 *      phone, each time that a passphrase is used and never for a value.
 *      It gives the turn back to the page as it works: the drawing, the
 *      timers and the websocket go on.
 *
 *      A value is bound to its CONTEXT, the place where it lives
 *      ("<topic>^<id>^<column>"): the backend cannot move it to another
 *      place. It is not bound to its time: the backend keeps the old
 *      values of a place and can give one back, and it decrypts. An
 *      application that must know the newest one puts a counter or a
 *      date INSIDE the text.
 *
 *      The values and the descriptors are symmetric, with keys of 256
 *      bits, so a quantum computer does not break them (see
 *      DESIGN-encryption-at-rest.md §3 in timeranger2).
 *
 *      Sharing with another user
 *      -------------------------
 *      A value that several users read is encrypted with a SHARED KEY
 *      (e2e_create_shared_key()): a data key like the one of a user,
 *      that can be given to others. It is given WRAPPED for the public
 *      key of each one (e2e_share_key()), and only the private key of
 *      that user opens the wrap (e2e_open_shared_key()). The backend
 *      carries the wraps and can open none.
 *
 *      Each user has an IDENTITY for that (e2e_create_identity()): a
 *      public key, which the application publishes, and a private key,
 *      stored encrypted with the key of the user as any other value.
 *
 *      Here is where a public key is used, so here the wrap is
 *      post-quantum: X25519 (WebCrypto) and ML-KEM-768 (FIPS 203, the
 *      library @noble/post-quantum) TOGETHER. The wrap holds while
 *      either of the two holds.
 *
 *      Who can read a shared value is who got a wrap of its key. To take
 *      a user out, make a new shared key, give it to the others, and
 *      write the new values with it: what the user already read stays
 *      read.
 *
 *      THE BACKEND CARRIES THE PUBLIC KEYS AND THE WRAPS, SO IT CAN
 *      CHANGE THEM. A backend that gives Alice a public key of its own
 *      in the place of Bob's gets the shared key. A backend that wraps a
 *      key of its own for the public key of Bob makes Bob write with a
 *      key the backend has. This module cannot stop either: it does not
 *      know who Bob is. It gives two fingerprints that the users compare
 *      by a channel that is not the backend:
 *
 *          e2e_public_key_fingerprint(public_key)     whose key is this
 *          e2e_shared_key_fingerprint(shared_key)     is it the same key
 *
 *      e2e_share_key() takes the fingerprint that the other user said
 *      and wraps only for the public key of that fingerprint. A share
 *      with no check of the fingerprints protects from who reads the
 *      store, and not from the platform. The key of a user alone (no
 *      sharing) has not this limit.
 *
 *      And who serves the JavaScript can change it, and take the
 *      passphrase when it is typed. Nothing here protects from that: it
 *      is encryption for what is STORED (see the README).
 *
 *      Promises
 *      --------
 *      WebCrypto is asynchronous: every function that encrypts returns a
 *      Promise. A resolved promise is a notification of the system, so a
 *      gclass turns it into an event and does its work in the action:
 *
 *          e2e_encrypt(key, text, context).then((value) => {
 *              gobj_send_event(gobj, "EV_VALUE_ENCRYPTED", {value: value}, gobj);
 *          }).catch((error) => {
 *              gobj_send_event(gobj, "EV_E2E_FAILED", {error: String(error)}, gobj);
 *          });
 *
 *      Never put a key object in a kw: keep it in the private data of
 *      the gobj.
 *
 *      It needs WebCrypto (globalThis.crypto.subtle): a browser in a
 *      secure context (https, or localhost), or Node 22 or later. The
 *      sharing needs X25519 in WebCrypto: Chrome 133, Firefox 130,
 *      Safari 17.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/

import { argon2idAsync } from "@noble/hashes/argon2.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

/***************************************************************
 *              Constants
 ***************************************************************/
const E2E_VERSION = 1;
const E2E_PREFIX = "e2e:1:";
const E2E_KDF = "Argon2id";
/*
 *  The cost of a passphrase. The default is the option of RFC 9106 (§4) for
 *  a machine with little memory; the least is the minimum of OWASP. The
 *  most is what a descriptor from the backend can ask to this device.
 */
const E2E_DEFAULT_MEMORY_KIB = 65536;   // 64 MiB
const E2E_MIN_MEMORY_KIB = 19456;       // 19 MiB
const E2E_MAX_MEMORY_KIB = 262144;      // 256 MiB
const E2E_DEFAULT_PASSES = 3;
const E2E_MIN_PASSES = 2;
const E2E_MAX_PASSES = 10;
const E2E_LANES = 4;
const E2E_MAX_LANES = 16;
const E2E_KDF_TICK = 25;                // ms of work between two turns of the page
const E2E_MIN_PASSPHRASE_LENGTH = 12;   // of a NEW passphrase, in characters
const FINGERPRINT_SIZE = 16;            // bytes: 32 hex digits, in groups of 4
const NONCE_SIZE = 12;
const SALT_SIZE = 16;
const KEY_SIZE = 32;
const X25519_SIZE = 32;
const MLKEM768_PUBLIC_SIZE = 1184;
const MLKEM768_SECRET_SIZE = 2400;
const MLKEM768_CIPHERTEXT_SIZE = 1088;
const IDENTITY_CONTEXT = "e2e-identity";

const KEY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NONCE_TEXT_SIZE = 16;             // base64 of NONCE_SIZE bytes
const E2E_MIN_CIPHERTEXT_TEXT_SIZE = 24;    // base64 of the tag alone

/***************************************************************
 *              Helpers
 ***************************************************************/
function subtle()
{
    const c = globalThis.crypto;
    if(!c || !c.subtle) {
        throw new Error("e2e: no WebCrypto here (a browser needs https or localhost)");
    }
    return c.subtle;
}

function random_bytes(n)
{
    subtle();   // the Error of this module, not a TypeError, when there is no WebCrypto
    const bytes = new Uint8Array(n);
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
}

function bytes_to_base64(bytes)
{
    let binary = "";
    for(let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function base64_to_bytes(text)
{
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for(let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function text_bytes(text)
{
    return new TextEncoder().encode(text);
}

function wipe(bytes)
{
    if(bytes) {
        bytes.fill(0);
    }
}

/*
 *  Has the text, from `from` on, only characters of base64? A loop and not
 *  a regular expression: a value can hold megabytes, and a repeated group
 *  over them ends the stack of the engine ("Maximum call stack size
 *  exceeded"), so a value was written that nobody could read.
 */
function is_base64_text(text, from)
{
    for(let i = from; i < text.length; i++) {
        const c = text.charCodeAt(i);
        const ok = (c >= 0x41 && c <= 0x5A) ||      // A-Z
            (c >= 0x61 && c <= 0x7A) ||             // a-z
            (c >= 0x30 && c <= 0x39) ||             // 0-9
            c === 0x2B || c === 0x2F || c === 0x3D; // + / =
        if(!ok) {
            return false;
        }
    }
    return true;
}

/*
 *  The parts of a value, {key_id, nonce, ciphertext}, or null when it is
 *  not one. The shape the backend checks (tr_treedb.c, e2e_value_ok()):
 *  keep the two the same.
 */
function parse_value(value)
{
    if(typeof value !== "string" || !value.startsWith(E2E_PREFIX)) {
        return null;
    }
    const id_end = value.indexOf(":", E2E_PREFIX.length);
    if(id_end < 0) {
        return null;
    }
    const key_id = value.slice(E2E_PREFIX.length, id_end);
    const nonce_start = id_end + 1;
    const nonce_end = nonce_start + NONCE_TEXT_SIZE;
    if(!KEY_ID_RE.test(key_id) || value[nonce_end] !== ":") {
        return null;
    }
    const nonce = value.slice(nonce_start, nonce_end);
    const ciphertext_size = value.length - (nonce_end + 1);
    if(!is_base64_text(nonce, 0) || ciphertext_size < E2E_MIN_CIPHERTEXT_TEXT_SIZE ||
            ciphertext_size % 4 !== 0 || !is_base64_text(value, nonce_end + 1)) {
        return null;
    }
    return {key_id, nonce, ciphertext: value.slice(nonce_end + 1)};
}

/*
 *  The form of a passphrase that is hashed: NFC. The same letters typed on
 *  two devices can be other code points (an "é" is one, or an "e" and an
 *  accent), and they would be another passphrase.
 */
function normalize_passphrase(passphrase)
{
    return passphrase.normalize("NFC");
}

function check_passphrase(passphrase)
{
    if(typeof passphrase !== "string" || passphrase.length === 0) {
        throw new Error("e2e: a passphrase is a string that is not empty");
    }
}

/*
 *  A NEW passphrase: the descriptor it makes can be attacked offline, so a
 *  short one is refused. The passphrase of a descriptor that exists is
 *  taken as it is (check_passphrase()).
 */
function check_new_passphrase(passphrase)
{
    check_passphrase(passphrase);
    if(Array.from(normalize_passphrase(passphrase)).length < E2E_MIN_PASSPHRASE_LENGTH) {
        throw new Error(
            `e2e: a new passphrase has ${E2E_MIN_PASSPHRASE_LENGTH} characters at least`
        );
    }
}

/*
 *  The context of a value: the name of the place where it lives. Not
 *  optional: a value with no context could be put in any other place of
 *  the same key.
 */
function check_context(context)
{
    if(typeof context !== "string" || context.length === 0) {
        throw new Error(
            "e2e: a context is a string that is not empty, the place of the value (<topic>^<id>^<column>)"
        );
    }
}

/*
 *  A fingerprint for the eyes: the first FINGERPRINT_SIZE bytes of the
 *  SHA-256 of a label and the data, in hex, in groups of 4 digits.
 */
async function fingerprint_of(label, ...parts)
{
    const digest = new Uint8Array(
        await subtle().digest("SHA-256", concat_bytes(text_bytes(label), ...parts))
    );
    const groups = [];
    for(let i = 0; i < FINGERPRINT_SIZE; i += 2) {
        groups.push(
            digest[i].toString(16).padStart(2, "0") + digest[i + 1].toString(16).padStart(2, "0")
        );
    }
    return groups.join(" ");
}

/*
 *  Two fingerprints as a person writes them are the same one: the blanks
 *  and the case do not count
 */
function same_fingerprint(a, b)
{
    if(typeof a !== "string" || typeof b !== "string") {
        return false;
    }
    const digits_a = a.replace(/\s+/g, "").toLowerCase();
    const digits_b = b.replace(/\s+/g, "").toLowerCase();
    return digits_a.length === 2*FINGERPRINT_SIZE && digits_a === digits_b;
}

function in_range(n, min, max)
{
    return Number.isInteger(n) && n >= min && n <= max;
}

/*
 *  The cost of a derivation, {memory_kib, passes, lanes}: of a descriptor,
 *  or of the options of a caller. Out of its range it rejects: a descriptor
 *  that the backend changed must not take all the memory of the device.
 */
function check_cost(cost)
{
    if(!in_range(cost.memory_kib, E2E_MIN_MEMORY_KIB, E2E_MAX_MEMORY_KIB)) {
        throw new Error(
            `e2e: memory_kib out of range (${E2E_MIN_MEMORY_KIB} to ${E2E_MAX_MEMORY_KIB})`
        );
    }
    if(!in_range(cost.passes, E2E_MIN_PASSES, E2E_MAX_PASSES)) {
        throw new Error(`e2e: passes out of range (${E2E_MIN_PASSES} to ${E2E_MAX_PASSES})`);
    }
    if(!in_range(cost.lanes, 1, E2E_MAX_LANES)) {
        throw new Error(`e2e: lanes out of range (1 to ${E2E_MAX_LANES})`);
    }
}

/*
 *  The cost of a new descriptor: what the caller says, or the default. With
 *  `floor` (a descriptor) a cost that the caller does not say is never
 *  lower than the one of that descriptor.
 */
function cost_of_new(options, floor)
{
    const said = options || {};
    const cost = {
        memory_kib: said.memory_kib ||
            Math.max(E2E_DEFAULT_MEMORY_KIB, floor? floor.memory_kib : 0),
        passes: said.passes ||
            Math.max(E2E_DEFAULT_PASSES, floor? floor.passes : 0),
        lanes: E2E_LANES,
    };
    check_cost(cost);
    return cost;
}

/*
 *  Run a long work that gives its turn back now and then, with the timers,
 *  the messages and the drawing of the page before it. The library gives
 *  the turn with scheduler.yield() where there is one, and what goes on
 *  after it has the priority of the task that called it: with the normal
 *  one it passes before every timer and every message of a websocket, which
 *  waited for the whole derivation. Where there is no scheduler (Safari,
 *  Node) the library uses setTimeout(), which waits its turn.
 */
function run_behind_the_page(work)
{
    const scheduler = globalThis.scheduler;
    if(scheduler && typeof scheduler.postTask === "function") {
        return scheduler.postTask(work, {priority: "background"});
    }
    return work();
}

/*
 *  The key that wraps the data key, from the passphrase
 */
async function derive_wrapping_key(passphrase, salt, cost)
{
    const password = text_bytes(normalize_passphrase(passphrase));
    let derived = null;
    try {
        derived = await run_behind_the_page(() => argon2idAsync(password, salt, {
            m: cost.memory_kib,
            t: cost.passes,
            p: cost.lanes,
            dkLen: KEY_SIZE,
            asyncTick: E2E_KDF_TICK,
        }));
        return await subtle().importKey(
            "raw", derived, {name: "AES-GCM"}, false, ["encrypt", "decrypt"]
        );
    } catch(error) {
        // The cost and the salt are checked: what is left is the memory
        throw new Error(
            `e2e: cannot derive the key of the passphrase (${cost.memory_kib} KiB of memory): ${error.message}`
        );
    } finally {
        wipe(password);
        wipe(derived);
    }
}

function wrap_aad(key_id)
{
    return text_bytes(`e2e-key:${E2E_VERSION}:${key_id}`);
}

function value_aad(key_id, context)
{
    return text_bytes(`e2e:${E2E_VERSION}:${key_id}:${context}`);
}

/*
 *  The id of a data key: the first 8 hex digits of its SHA-256. It names
 *  the key in each value, and is no secret.
 */
async function key_id_of(raw_key)
{
    const digest = new Uint8Array(await subtle().digest("SHA-256", raw_key));
    let hex = "";
    for(let i = 0; i < 4; i++) {
        hex += digest[i].toString(16).padStart(2, "0");
    }
    return hex;
}

/*
 *  The key object the callers hold: the id, and a CryptoKey. The key of a
 *  user cannot be exported. A shared key can (`shareable`): it is what
 *  e2e_share_key() wraps for another user.
 */
async function make_key(raw_key, key_id, shareable)
{
    const crypto_key = await subtle().importKey(
        "raw", raw_key, {name: "AES-GCM"}, shareable? true : false, ["encrypt", "decrypt"]
    );
    return Object.freeze({
        key_id: key_id,
        crypto_key: crypto_key,
        shareable: shareable? true : false,
    });
}

function concat_bytes(...parts)
{
    let size = 0;
    for(const part of parts) {
        size += part.length;
    }
    const out = new Uint8Array(size);
    let at = 0;
    for(const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

function base64_of_size(text, size)
{
    if(typeof text !== "string" || !/^[A-Za-z0-9+/=]+$/.test(text)) {
        return null;
    }
    let bytes;
    try {
        bytes = base64_to_bytes(text);
    } catch(error) {
        return null;    // not base64
    }
    return bytes.length === size? bytes : null;
}

/*
 *  The key that wraps a shared key for a user, from the two shared secrets
 *  of the hybrid: HKDF-SHA256 of (ML-KEM secret | X25519 secret), bound to
 *  everything public of the exchange
 */
async function derive_share_key(mlkem_secret, x25519_secret, info)
{
    const ikm = concat_bytes(mlkem_secret, x25519_secret);
    try {
        const material = await subtle().importKey("raw", ikm, "HKDF", false, ["deriveKey"]);
        return await subtle().deriveKey(
            {name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: info},
            material,
            {name: "AES-GCM", length: 256},
            false,
            ["encrypt", "decrypt"]
        );
    } finally {
        wipe(ikm);
    }
}

/*
 *  Everything public of an exchange, as the info of its HKDF: its SHA-256
 *  (an info has a size limit, and the ML-KEM parts are long)
 */
async function share_info(key_id, x25519_ephemeral, mlkem_ciphertext, recipient_public)
{
    const transcript = concat_bytes(
        text_bytes(`e2e-share:${E2E_VERSION}:${key_id}:`),
        x25519_ephemeral,
        mlkem_ciphertext,
        base64_to_bytes(recipient_public.x25519),
        base64_to_bytes(recipient_public.mlkem768)
    );
    return new Uint8Array(await subtle().digest("SHA-256", transcript));
}

/*
 *  Is the private key (its two parts) the one of the public key? Asked to
 *  the keys themselves: an exchange made for the public key must give the
 *  private key the same secret, in X25519 and in ML-KEM-768.
 */
async function is_key_pair(public_key, x25519_private, mlkem_secret)
{
    let ours = null;
    let theirs = null;
    let mlkem = null;
    let opened = null;
    try {
        const x25519_public = await subtle().importKey(
            "raw", base64_to_bytes(public_key.x25519), {name: "X25519"}, false, []
        );
        const probe = await subtle().generateKey({name: "X25519"}, false, ["deriveBits"]);
        ours = new Uint8Array(await subtle().deriveBits(
            {name: "X25519", public: probe.publicKey}, x25519_private, 256
        ));
        theirs = new Uint8Array(await subtle().deriveBits(
            {name: "X25519", public: x25519_public}, probe.privateKey, 256
        ));
        mlkem = ml_kem768.encapsulate(base64_to_bytes(public_key.mlkem768));
        opened = ml_kem768.decapsulate(mlkem.cipherText, mlkem_secret);
        return same_bytes(ours, theirs) && same_bytes(mlkem.sharedSecret, opened);
    } catch(error) {
        // Bytes that are not a key
        return false;
    } finally {
        wipe(ours);
        wipe(theirs);
        wipe(mlkem && mlkem.sharedSecret);
        wipe(opened);
    }
}

function same_bytes(a, b)
{
    if(!a || !b || a.length !== b.length) {
        return false;
    }
    let diff = 0;
    for(let i = 0; i < a.length; i++) {
        diff |= a[i] ^ b[i];
    }
    return diff === 0;
}

async function wrap_raw_key(raw_key, key_id, passphrase, cost)
{
    const salt = random_bytes(SALT_SIZE);
    const nonce = random_bytes(NONCE_SIZE);
    const wrapping_key = await derive_wrapping_key(passphrase, salt, cost);
    const wrapped = new Uint8Array(await subtle().encrypt(
        {name: "AES-GCM", iv: nonce, additionalData: wrap_aad(key_id)},
        wrapping_key,
        raw_key
    ));
    return {
        e2e: E2E_VERSION,
        kdf: E2E_KDF,
        memory_kib: cost.memory_kib,
        passes: cost.passes,
        lanes: cost.lanes,
        salt: bytes_to_base64(salt),
        key_id: key_id,
        wrapped_key: `${bytes_to_base64(nonce)}:${bytes_to_base64(wrapped)}`,
    };
}

/*
 *  The raw data key of a descriptor. It rejects with "e2e: wrong
 *  passphrase" when the passphrase does not open it.
 */
async function unwrap_raw_key(descriptor, passphrase)
{
    if(!e2e_is_key_descriptor(descriptor)) {
        throw new Error("e2e: not a key descriptor");
    }
    check_passphrase(passphrase);
    check_cost(descriptor);
    subtle();   // before the derivation, that takes its half second

    const parts = descriptor.wrapped_key.split(":");
    let salt;
    let nonce;
    let wrapped;
    try {
        salt = base64_to_bytes(descriptor.salt);
        nonce = base64_to_bytes(parts[0]);
        wrapped = base64_to_bytes(parts[1]);
    } catch(error) {
        // The characters of base64, and not base64
        throw new Error("e2e: not a key descriptor");
    }
    if(nonce.length !== NONCE_SIZE || salt.length !== SALT_SIZE) {
        throw new Error("e2e: not a key descriptor");
    }
    const wrapping_key = await derive_wrapping_key(passphrase, salt, descriptor);
    let raw_key;
    try {
        raw_key = new Uint8Array(await subtle().decrypt(
            {
                name: "AES-GCM",
                iv: nonce,
                additionalData: wrap_aad(descriptor.key_id),
            },
            wrapping_key,
            wrapped
        ));
    } catch(error) {
        // The tag does not verify: another passphrase, or a changed descriptor
        throw new Error("e2e: wrong passphrase");
    }
    if(raw_key.length !== KEY_SIZE || (await key_id_of(raw_key)) !== descriptor.key_id) {
        wipe(raw_key);
        throw new Error("e2e: the key descriptor does not hold the key it names");
    }
    return raw_key;
}




                    /***************************
                     *      Public
                     ***************************/




/***************************************************************************
 *  Is it a value that this code wrote (and that the backend takes in an
 *  `e2e` column)? No key is needed.
 ***************************************************************************/
function e2e_is_value(value)
{
    return parse_value(value) !== null;
}

/***************************************************************************
 *  The key id that a value names, or null when it is not a value
 ***************************************************************************/
function e2e_value_key_id(value)
{
    const parts = parse_value(value);
    return parts? parts.key_id : null;
}

/***************************************************************************
 *  Is it a key descriptor? (its shape: no passphrase is tried)
 ***************************************************************************/
function e2e_is_key_descriptor(descriptor)
{
    if(!descriptor || typeof descriptor !== "object") {
        return false;
    }
    if(descriptor.e2e !== E2E_VERSION || descriptor.kdf !== E2E_KDF) {
        return false;
    }
    if(typeof descriptor.salt !== "string" || typeof descriptor.key_id !== "string" ||
            typeof descriptor.wrapped_key !== "string" ||
            !Number.isInteger(descriptor.memory_kib) ||
            !Number.isInteger(descriptor.passes) || !Number.isInteger(descriptor.lanes)) {
        return false;
    }
    return /^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(descriptor.wrapped_key) &&
        /^[A-Za-z0-9+/=]+$/.test(descriptor.salt) &&
        /^[0-9a-f]{8}$/.test(descriptor.key_id);
}

/***************************************************************************
 *  Make the key of a user: a new random data key, wrapped by the
 *  passphrase.
 *
 *      const {descriptor, key} = await e2e_create_key("correct horse battery staple");
 *
 *  `descriptor`: plain JSON with no secret in clear, to store (the node of
 *  the user). `key`: what e2e_encrypt() and e2e_decrypt() take; keep it in
 *  memory, never in a kw nor in the storage of the browser.
 *  `options`: another cost of Argon2id, {memory_kib, passes}. Default
 *  65536 (64 MiB) and 3; from 19456 to 262144, and from 2 to 10.
 *
 *  It rejects a passphrase of fewer than E2E_MIN_PASSPHRASE_LENGTH (12)
 *  characters: who has the descriptor tries passphrases offline.
 ***************************************************************************/
async function e2e_create_key(passphrase, options)
{
    check_new_passphrase(passphrase);
    const cost = cost_of_new(options, null);

    const raw_key = random_bytes(KEY_SIZE);
    try {
        const key_id = await key_id_of(raw_key);
        const descriptor = await wrap_raw_key(raw_key, key_id, passphrase, cost);
        const key = await make_key(raw_key, key_id);
        return {descriptor: descriptor, key: key};
    } finally {
        wipe(raw_key);
    }
}

/***************************************************************************
 *  Open the key of a descriptor with its passphrase.
 *
 *      const key = await e2e_open_key(descriptor, passphrase);
 *
 *  It rejects with the Error "e2e: wrong passphrase" when it is not the
 *  passphrase of the descriptor.
 ***************************************************************************/
async function e2e_open_key(descriptor, passphrase)
{
    const raw_key = await unwrap_raw_key(descriptor, passphrase);
    try {
        return await make_key(raw_key, descriptor.key_id);
    } finally {
        wipe(raw_key);
    }
}

/***************************************************************************
 *  A new descriptor of the SAME data key, wrapped by another passphrase.
 *  No value is encrypted again: the values name the data key, which does
 *  not change.
 *
 *      const new_descriptor = await e2e_change_passphrase(descriptor, old_one, new_one);
 *
 *  Store the new descriptor in the place of the old one to change the
 *  passphrase. Keep both to have a recovery passphrase. The new passphrase
 *  has E2E_MIN_PASSPHRASE_LENGTH (12) characters at least; the old one is
 *  taken as it is.
 *
 *  IT DOES NOT LOCK OUT WHO KNOWS THE OLD PASSPHRASE. The data key is the
 *  same, and the store and its backups keep the old descriptor: with the two,
 *  every value is read, those written after the change too. For a passphrase
 *  that LEAKED, make a new data key (e2e_create_key()) and encrypt every
 *  value again with it.
 *
 *  The new descriptor has the default cost at least: one made with a lower
 *  cost goes up, and a higher one stays. `options` sets another cost, as in
 *  e2e_create_key().
 ***************************************************************************/
async function e2e_change_passphrase(descriptor, passphrase, new_passphrase, options)
{
    if(!e2e_is_key_descriptor(descriptor)) {
        throw new Error("e2e: not a key descriptor");
    }
    check_new_passphrase(new_passphrase);
    const cost = cost_of_new(options, descriptor);

    const raw_key = await unwrap_raw_key(descriptor, passphrase);
    try {
        return await wrap_raw_key(raw_key, descriptor.key_id, new_passphrase, cost);
    } finally {
        wipe(raw_key);
    }
}

/***************************************************************************
 *  Encrypt a text for an `e2e` column.
 *
 *      const value = await e2e_encrypt(key, "my private note", "notes^n1^secret");
 *
 *  `context`: a string that names where the value lives, usually
 *  "<topic>^<id>^<column>". It is authenticated and not stored: a value
 *  moved by the backend to another place does not decrypt. The same
 *  context must be given to e2e_decrypt(). It is not optional: an empty
 *  one rejects ("e2e: a context is a string that is not empty...").
 *  An empty text gives "" (an `e2e` column with no value).
 ***************************************************************************/
async function e2e_encrypt(key, text, context)
{
    if(!key || !key.crypto_key || typeof key.key_id !== "string") {
        throw new Error("e2e: not a key (e2e_create_key, e2e_open_key)");
    }
    if(typeof text !== "string") {
        throw new Error("e2e: only a string is encrypted (JSON.stringify the rest)");
    }
    check_context(context);
    if(text.length === 0) {
        return "";
    }
    const nonce = random_bytes(NONCE_SIZE);
    let ciphertext;
    try {
        ciphertext = new Uint8Array(await subtle().encrypt(
            {name: "AES-GCM", iv: nonce, additionalData: value_aad(key.key_id, context)},
            key.crypto_key,
            text_bytes(text)
        ));
    } catch(error) {
        // What it holds is not a key of this module
        throw new Error("e2e: not a key (e2e_create_key, e2e_open_key)");
    }
    return `${E2E_PREFIX}${key.key_id}:${bytes_to_base64(nonce)}:${bytes_to_base64(ciphertext)}`;
}

/***************************************************************************
 *  Decrypt a value of an `e2e` column.
 *
 *      const text = await e2e_decrypt(key, node.secret, "notes^n1^secret");
 *
 *  "" gives "". It rejects when the value is not one of this code
 *  ("e2e: not an encrypted value"), was encrypted with another key
 *  ("e2e: the value is of another key"), or does not verify: another
 *  context, or changed bytes ("e2e: the value does not decrypt"). An
 *  empty context rejects, as in e2e_encrypt().
 *
 *  A value that decrypts is a value that this key wrote for this place.
 *  It can be an OLD one: the backend keeps them. And "" is no proof that
 *  the user left it empty: the backend can empty a value. An application
 *  that must know encrypts a text that is never empty (a JSON).
 ***************************************************************************/
async function e2e_decrypt(key, value, context)
{
    if(!key || !key.crypto_key || typeof key.key_id !== "string") {
        throw new Error("e2e: not a key (e2e_create_key, e2e_open_key)");
    }
    check_context(context);
    if(value === "" || value === null || value === undefined) {
        return "";
    }
    const parts = parse_value(value);
    if(!parts) {
        throw new Error("e2e: not an encrypted value");
    }
    if(parts.key_id !== key.key_id) {
        throw new Error("e2e: the value is of another key");
    }
    let plain;
    try {
        plain = await subtle().decrypt(
            {
                name: "AES-GCM",
                iv: base64_to_bytes(parts.nonce),
                additionalData: value_aad(key.key_id, context),
            },
            key.crypto_key,
            base64_to_bytes(parts.ciphertext)
        );
    } catch(error) {
        throw new Error("e2e: the value does not decrypt");
    }
    // ignoreBOM keeps a U+FEFF that starts the text: it is part of it
    return new TextDecoder("utf-8", {ignoreBOM: true}).decode(plain);
}

/***************************************************************************
 *  Is it the public key of a user (e2e_create_identity())?
 ***************************************************************************/
function e2e_is_public_key(public_key)
{
    if(!public_key || typeof public_key !== "object" || public_key.e2e_identity !== E2E_VERSION) {
        return false;
    }
    return base64_of_size(public_key.x25519, X25519_SIZE) !== null &&
        base64_of_size(public_key.mlkem768, MLKEM768_PUBLIC_SIZE) !== null;
}

/***************************************************************************
 *  Make the identity of a user: the key pair the others share with.
 *
 *      const {public_key, private_key, identity} = await e2e_create_identity(key);
 *
 *  `public_key`: plain JSON, not a secret; the application publishes it
 *  (the node of the user), and the others give it to e2e_share_key():
 *      {"e2e_identity": 1, "x25519": "<base64>", "mlkem768": "<base64>"}
 *  `private_key`: a string, the private key encrypted with the key of the
 *  user as any e2e value; store it beside the public key.
 *  `identity`: what e2e_open_shared_key() takes; keep it in memory.
 ***************************************************************************/
async function e2e_create_identity(key)
{
    const pair = await subtle().generateKey({name: "X25519"}, true, ["deriveBits"]);
    const x25519_public = new Uint8Array(await subtle().exportKey("raw", pair.publicKey));
    const x25519_private = new Uint8Array(await subtle().exportKey("pkcs8", pair.privateKey));
    const mlkem = ml_kem768.keygen();

    const public_key = {
        e2e_identity: E2E_VERSION,
        x25519: bytes_to_base64(x25519_public),
        mlkem768: bytes_to_base64(mlkem.publicKey),
    };
    try {
        const private_key = await e2e_encrypt(
            key,
            JSON.stringify({
                x25519: bytes_to_base64(x25519_private),
                mlkem768: bytes_to_base64(mlkem.secretKey),
            }),
            IDENTITY_CONTEXT
        );
        const identity = await e2e_open_identity(key, public_key, private_key);
        return {public_key: public_key, private_key: private_key, identity: identity};
    } finally {
        wipe(x25519_private);
        wipe(mlkem.secretKey);
    }
}

/***************************************************************************
 *  Open the identity of a user, with its key:
 *
 *      const identity = await e2e_open_identity(key, public_key, private_key);
 *
 *  It rejects when `private_key` is not of this key ("e2e: the private
 *  key does not open with this key"), or is not the private part of
 *  `public_key` ("e2e: the private key is not the one of this public
 *  key"): the public key that the backend gives back for a user is
 *  checked against what the user alone can open.
 ***************************************************************************/
async function e2e_open_identity(key, public_key, private_key)
{
    if(!e2e_is_public_key(public_key)) {
        throw new Error("e2e: not a public key");
    }
    let parts;
    try {
        parts = JSON.parse(await e2e_decrypt(key, private_key, IDENTITY_CONTEXT));
    } catch(error) {
        throw new Error("e2e: the private key does not open with this key");
    }
    const mlkem_secret = base64_of_size(parts && parts.mlkem768, MLKEM768_SECRET_SIZE);
    if(!mlkem_secret || typeof parts.x25519 !== "string") {
        throw new Error("e2e: not a private key");
    }
    let x25519_private;
    try {
        x25519_private = await subtle().importKey(
            "pkcs8", base64_to_bytes(parts.x25519), {name: "X25519"}, false, ["deriveBits"]
        );
    } catch(error) {
        wipe(mlkem_secret);
        throw new Error("e2e: not a private key");
    }
    if(!(await is_key_pair(public_key, x25519_private, mlkem_secret))) {
        wipe(mlkem_secret);
        throw new Error("e2e: the private key is not the one of this public key");
    }
    return Object.freeze({
        public_key: Object.freeze({...public_key}),
        x25519_private: x25519_private,
        mlkem_secret: mlkem_secret,
    });
}

/***************************************************************************
 *  The fingerprint of the public key of a user: what two users compare, by
 *  a channel that is not the backend, to know that a public key is the one
 *  of its user.
 *
 *      const fp = await e2e_public_key_fingerprint(public_key_of_bob);
 *      // "3f9a 02c4 7e1b 55d0 9a6c e2f1 0b48 d7a3"
 *
 *  Bob reads his own (of the public key of his identity) to Alice, and
 *  Alice gives it to e2e_share_key(). It rejects with "e2e: not a public
 *  key".
 ***************************************************************************/
async function e2e_public_key_fingerprint(public_key)
{
    if(!e2e_is_public_key(public_key)) {
        throw new Error("e2e: not a public key");
    }
    return fingerprint_of(
        `e2e-identity:${E2E_VERSION}:`,
        base64_to_bytes(public_key.x25519),
        base64_to_bytes(public_key.mlkem768)
    );
}

/***************************************************************************
 *  The fingerprint of a shared key: the users that have it compare it, by
 *  a channel that is not the backend, to know that they all have the SAME
 *  key and that it is the one its maker made. Anybody with the public key
 *  of a user can wrap a key for it, so a wrap that opens is not a wrap of
 *  the right maker.
 *
 *      const fp = await e2e_shared_key_fingerprint(shared);
 *
 *  It says nothing of the key. It rejects with a key that is not a shared
 *  one: the key of a user is never compared, it is of that user alone.
 ***************************************************************************/
async function e2e_shared_key_fingerprint(shared_key)
{
    if(!shared_key || !shared_key.crypto_key || shared_key.shareable !== true) {
        throw new Error("e2e: only a shared key has a fingerprint (e2e_create_shared_key)");
    }
    let raw_key = null;
    try {
        raw_key = new Uint8Array(await subtle().exportKey("raw", shared_key.crypto_key));
        return await fingerprint_of(`e2e-shared-key:${E2E_VERSION}:`, raw_key);
    } catch(error) {
        throw new Error("e2e: only a shared key has a fingerprint (e2e_create_shared_key)");
    } finally {
        wipe(raw_key);
    }
}

/***************************************************************************
 *  Make a shared key: a data key that can be given to other users.
 *
 *      const shared = await e2e_create_shared_key();
 *
 *  It is a key as the one of a user: e2e_encrypt() and e2e_decrypt() take
 *  it. Give it to each reader, yourself included, with e2e_share_key():
 *  the key itself is never stored.
 ***************************************************************************/
async function e2e_create_shared_key()
{
    const raw_key = random_bytes(KEY_SIZE);
    try {
        return await make_key(raw_key, await key_id_of(raw_key), true);
    } finally {
        wipe(raw_key);
    }
}

/***************************************************************************
 *  Wrap a shared key for the public key of a user.
 *
 *      const wrap = await e2e_share_key(shared, public_key_of_bob);
 *
 *  `wrap`: plain JSON with no secret in clear; the application stores it
 *  where the user finds it (a node of the user, or of the shared thing):
 *      {"e2e_share": 1, "key_id": "<8 hex digits>", "x25519": "<base64>",
 *       "mlkem768": "<base64>", "wrapped_key": "<base64 nonce>:<base64 ciphertext>"}
 *  Only the private key of that user opens it. Only a shared key is
 *  wrapped: the key of a user is of that user alone.
 *
 *  `options.fingerprint`: the fingerprint of the public key of that user,
 *  as the user read it (e2e_public_key_fingerprint() of its own public
 *  key), by a channel that is not the backend:
 *
 *      const wrap = await e2e_share_key(shared, public_key_of_bob,
 *          {fingerprint: "3f9a 02c4 7e1b 55d0 9a6c e2f1 0b48 d7a3"});
 *
 *  With it, the key is wrapped only for the public key of that
 *  fingerprint: another one rejects with "e2e: the public key is not the
 *  one of the fingerprint". Without it the key is wrapped for the public
 *  key that the backend gave, whoever has its private part.
 ***************************************************************************/
async function e2e_share_key(shared_key, recipient_public_key, options)
{
    if(!shared_key || !shared_key.crypto_key || shared_key.shareable !== true) {
        throw new Error("e2e: only a shared key is given to another user (e2e_create_shared_key)");
    }
    if(!e2e_is_public_key(recipient_public_key)) {
        throw new Error("e2e: not a public key");
    }
    if(options && options.fingerprint !== undefined && options.fingerprint !== null) {
        const fingerprint = await e2e_public_key_fingerprint(recipient_public_key);
        if(!same_fingerprint(options.fingerprint, fingerprint)) {
            throw new Error("e2e: the public key is not the one of the fingerprint");
        }
    }

    let ephemeral_public;
    let x25519_secret;
    let mlkem;
    let raw_key;
    try {
        const recipient_x25519 = await subtle().importKey(
            "raw", base64_to_bytes(recipient_public_key.x25519), {name: "X25519"}, false, []
        );
        const ephemeral = await subtle().generateKey({name: "X25519"}, true, ["deriveBits"]);
        ephemeral_public = new Uint8Array(await subtle().exportKey("raw", ephemeral.publicKey));
        x25519_secret = new Uint8Array(await subtle().deriveBits(
            {name: "X25519", public: recipient_x25519}, ephemeral.privateKey, 256
        ));
        mlkem = ml_kem768.encapsulate(base64_to_bytes(recipient_public_key.mlkem768));
        raw_key = new Uint8Array(await subtle().exportKey("raw", shared_key.crypto_key));
    } catch(error) {
        // The bytes have the size of a public key, and are not one (a point of low order)
        wipe(x25519_secret);
        wipe(mlkem && mlkem.sharedSecret);
        throw new Error("e2e: the key cannot be wrapped for this public key");
    }

    try {
        const wrapping_key = await derive_share_key(
            mlkem.sharedSecret,
            x25519_secret,
            await share_info(shared_key.key_id, ephemeral_public, mlkem.cipherText, recipient_public_key)
        );
        const nonce = random_bytes(NONCE_SIZE);
        const wrapped = new Uint8Array(await subtle().encrypt(
            {name: "AES-GCM", iv: nonce, additionalData: wrap_aad(shared_key.key_id)},
            wrapping_key,
            raw_key
        ));
        return {
            e2e_share: E2E_VERSION,
            key_id: shared_key.key_id,
            x25519: bytes_to_base64(ephemeral_public),
            mlkem768: bytes_to_base64(mlkem.cipherText),
            wrapped_key: `${bytes_to_base64(nonce)}:${bytes_to_base64(wrapped)}`,
        };
    } finally {
        wipe(raw_key);
        wipe(x25519_secret);
        wipe(mlkem.sharedSecret);
    }
}

/***************************************************************************
 *  Open a shared key that was wrapped for this user.
 *
 *      const shared = await e2e_open_shared_key(wrap, identity);
 *
 *  It rejects with "e2e: the shared key is not for this user" when the
 *  wrap is for another user or its bytes changed.
 ***************************************************************************/
async function e2e_open_shared_key(wrap, identity)
{
    if(!identity || !identity.x25519_private || !identity.mlkem_secret) {
        throw new Error("e2e: not an identity (e2e_create_identity, e2e_open_identity)");
    }
    const ephemeral_public = wrap && base64_of_size(wrap.x25519, X25519_SIZE);
    const mlkem_ciphertext = wrap && base64_of_size(wrap.mlkem768, MLKEM768_CIPHERTEXT_SIZE);
    if(!wrap || wrap.e2e_share !== E2E_VERSION || !ephemeral_public || !mlkem_ciphertext ||
            typeof wrap.key_id !== "string" || !/^[0-9a-f]{8}$/.test(wrap.key_id) ||
            typeof wrap.wrapped_key !== "string" ||
            !/^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(wrap.wrapped_key)) {
        throw new Error("e2e: not a wrap of a shared key");
    }

    let raw_key = null;
    let x25519_secret = null;
    let mlkem_secret = null;
    try {
        const sender = await subtle().importKey(
            "raw", ephemeral_public, {name: "X25519"}, false, []
        );
        x25519_secret = new Uint8Array(await subtle().deriveBits(
            {name: "X25519", public: sender}, identity.x25519_private, 256
        ));
        mlkem_secret = ml_kem768.decapsulate(mlkem_ciphertext, identity.mlkem_secret);
        const wrapping_key = await derive_share_key(
            mlkem_secret,
            x25519_secret,
            await share_info(wrap.key_id, ephemeral_public, mlkem_ciphertext, identity.public_key)
        );
        const parts = wrap.wrapped_key.split(":");
        raw_key = new Uint8Array(await subtle().decrypt(
            {
                name: "AES-GCM",
                iv: base64_to_bytes(parts[0]),
                additionalData: wrap_aad(wrap.key_id),
            },
            wrapping_key,
            base64_to_bytes(parts[1])
        ));
        if(raw_key.length !== KEY_SIZE || (await key_id_of(raw_key)) !== wrap.key_id) {
            throw new Error("not the key it names");
        }
        return await make_key(raw_key, wrap.key_id, true);
    } catch(error) {
        // Another user, or changed bytes: the secrets are others, and the tag does not verify
        throw new Error("e2e: the shared key is not for this user");
    } finally {
        wipe(raw_key);
        wipe(x25519_secret);
        wipe(mlkem_secret);
    }
}

export {
    E2E_MIN_PASSPHRASE_LENGTH,
    e2e_is_public_key,
    e2e_public_key_fingerprint,
    e2e_shared_key_fingerprint,
    e2e_create_identity,
    e2e_open_identity,
    e2e_create_shared_key,
    e2e_share_key,
    e2e_open_shared_key,
    e2e_is_value,
    e2e_value_key_id,
    e2e_is_key_descriptor,
    e2e_create_key,
    e2e_open_key,
    e2e_change_passphrase,
    e2e_encrypt,
    e2e_decrypt,
};
