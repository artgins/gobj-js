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
 *      derived from the passphrase of the user (PBKDF2-HMAC-SHA256), in
 *      a KEY DESCRIPTOR that has no secret in clear and that the
 *      application stores wherever it wants, usually in the node of the
 *      user:
 *
 *          {
 *              "e2e": 1,
 *              "kdf": "PBKDF2-SHA256",
 *              "iterations": 600000,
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

import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

/***************************************************************
 *              Constants
 ***************************************************************/
const E2E_VERSION = 1;
const E2E_PREFIX = "e2e:1:";
const E2E_KDF = "PBKDF2-SHA256";
const E2E_DEFAULT_ITERATIONS = 600000;
const E2E_MIN_ITERATIONS = 100000;
const E2E_MAX_ITERATIONS = 10000000;
const NONCE_SIZE = 12;
const SALT_SIZE = 16;
const KEY_SIZE = 32;
const X25519_SIZE = 32;
const MLKEM768_PUBLIC_SIZE = 1184;
const MLKEM768_SECRET_SIZE = 2400;
const MLKEM768_CIPHERTEXT_SIZE = 1088;
const IDENTITY_CONTEXT = "e2e-identity";

/*  The shape the backend checks (tr_treedb.c, e2e_value_ok()): keep the two
 *  the same.  */
const E2E_VALUE_RE = /^e2e:1:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9+/=]{16}):((?:[A-Za-z0-9+/=]{4}){6,})$/;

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

function check_passphrase(passphrase)
{
    if(typeof passphrase !== "string" || passphrase.length === 0) {
        throw new Error("e2e: a passphrase is a string that is not empty");
    }
}

function check_iterations(iterations)
{
    if(!Number.isInteger(iterations) ||
            iterations < E2E_MIN_ITERATIONS || iterations > E2E_MAX_ITERATIONS) {
        throw new Error(
            `e2e: iterations out of range (${E2E_MIN_ITERATIONS} to ${E2E_MAX_ITERATIONS})`
        );
    }
}

/*
 *  The key that wraps the data key, from the passphrase
 */
async function derive_wrapping_key(passphrase, salt, iterations)
{
    const material = await subtle().importKey(
        "raw", text_bytes(passphrase), "PBKDF2", false, ["deriveKey"]
    );
    return subtle().deriveKey(
        {name: "PBKDF2", hash: "SHA-256", salt: salt, iterations: iterations},
        material,
        {name: "AES-GCM", length: 256},
        false,
        ["encrypt", "decrypt"]
    );
}

function wrap_aad(key_id)
{
    return text_bytes(`e2e-key:${E2E_VERSION}:${key_id}`);
}

function value_aad(key_id, context)
{
    return text_bytes(`e2e:${E2E_VERSION}:${key_id}:${context || ""}`);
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

async function wrap_raw_key(raw_key, key_id, passphrase, iterations)
{
    const salt = random_bytes(SALT_SIZE);
    const nonce = random_bytes(NONCE_SIZE);
    const wrapping_key = await derive_wrapping_key(passphrase, salt, iterations);
    const wrapped = new Uint8Array(await subtle().encrypt(
        {name: "AES-GCM", iv: nonce, additionalData: wrap_aad(key_id)},
        wrapping_key,
        raw_key
    ));
    return {
        e2e: E2E_VERSION,
        kdf: E2E_KDF,
        iterations: iterations,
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
    check_iterations(descriptor.iterations);

    const parts = descriptor.wrapped_key.split(":");
    const wrapping_key = await derive_wrapping_key(
        passphrase, base64_to_bytes(descriptor.salt), descriptor.iterations
    );
    let raw_key;
    try {
        raw_key = new Uint8Array(await subtle().decrypt(
            {
                name: "AES-GCM",
                iv: base64_to_bytes(parts[0]),
                additionalData: wrap_aad(descriptor.key_id),
            },
            wrapping_key,
            base64_to_bytes(parts[1])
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
    return typeof value === "string" && E2E_VALUE_RE.test(value);
}

/***************************************************************************
 *  The key id that a value names, or null when it is not a value
 ***************************************************************************/
function e2e_value_key_id(value)
{
    const match = typeof value === "string"? E2E_VALUE_RE.exec(value) : null;
    return match? match[1] : null;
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
            !Number.isInteger(descriptor.iterations)) {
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
 *      const {descriptor, key} = await e2e_create_key("correct horse battery");
 *
 *  `descriptor`: plain JSON with no secret in clear, to store (the node of
 *  the user). `key`: what e2e_encrypt() and e2e_decrypt() take; keep it in
 *  memory, never in a kw nor in the storage of the browser.
 *  `options.iterations`: of PBKDF2, default 600000.
 ***************************************************************************/
async function e2e_create_key(passphrase, options)
{
    check_passphrase(passphrase);
    const iterations = (options && options.iterations) || E2E_DEFAULT_ITERATIONS;
    check_iterations(iterations);

    const raw_key = random_bytes(KEY_SIZE);
    try {
        const key_id = await key_id_of(raw_key);
        const descriptor = await wrap_raw_key(raw_key, key_id, passphrase, iterations);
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
 *  passphrase. Keep both to have a recovery passphrase.
 ***************************************************************************/
async function e2e_change_passphrase(descriptor, passphrase, new_passphrase, options)
{
    check_passphrase(new_passphrase);
    const iterations = (options && options.iterations) || descriptor.iterations;
    check_iterations(iterations);

    const raw_key = await unwrap_raw_key(descriptor, passphrase);
    try {
        return await wrap_raw_key(raw_key, descriptor.key_id, new_passphrase, iterations);
    } finally {
        wipe(raw_key);
    }
}

/***************************************************************************
 *  Encrypt a text for an `e2e` column.
 *
 *      const value = await e2e_encrypt(key, "my private note", "notes^n1^secret");
 *
 *  `context`: optional, a string that names where the value lives, usually
 *  "<topic>^<id>^<column>". It is authenticated and not stored: a value
 *  moved by the backend to another place does not decrypt. The same
 *  context must be given to e2e_decrypt().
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
    if(text.length === 0) {
        return "";
    }
    const nonce = random_bytes(NONCE_SIZE);
    const ciphertext = new Uint8Array(await subtle().encrypt(
        {name: "AES-GCM", iv: nonce, additionalData: value_aad(key.key_id, context)},
        key.crypto_key,
        text_bytes(text)
    ));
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
 *  context, or changed bytes ("e2e: the value does not decrypt").
 ***************************************************************************/
async function e2e_decrypt(key, value, context)
{
    if(!key || !key.crypto_key || typeof key.key_id !== "string") {
        throw new Error("e2e: not a key (e2e_create_key, e2e_open_key)");
    }
    if(value === "" || value === null || value === undefined) {
        return "";
    }
    const match = typeof value === "string"? E2E_VALUE_RE.exec(value) : null;
    if(!match) {
        throw new Error("e2e: not an encrypted value");
    }
    if(match[1] !== key.key_id) {
        throw new Error("e2e: the value is of another key");
    }
    let plain;
    try {
        plain = await subtle().decrypt(
            {
                name: "AES-GCM",
                iv: base64_to_bytes(match[2]),
                additionalData: value_aad(key.key_id, context),
            },
            key.crypto_key,
            base64_to_bytes(match[3])
        );
    } catch(error) {
        throw new Error("e2e: the value does not decrypt");
    }
    return new TextDecoder().decode(plain);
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
 *  It rejects when `private_key` is not of this key, or is not the
 *  private part of `public_key`.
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
    const x25519_private = await subtle().importKey(
        "pkcs8", base64_to_bytes(parts.x25519), {name: "X25519"}, false, ["deriveBits"]
    );
    return Object.freeze({
        public_key: Object.freeze({...public_key}),
        x25519_private: x25519_private,
        mlkem_secret: mlkem_secret,
    });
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
 ***************************************************************************/
async function e2e_share_key(shared_key, recipient_public_key)
{
    if(!shared_key || !shared_key.crypto_key || shared_key.shareable !== true) {
        throw new Error("e2e: only a shared key is given to another user (e2e_create_shared_key)");
    }
    if(!e2e_is_public_key(recipient_public_key)) {
        throw new Error("e2e: not a public key");
    }

    const recipient_x25519 = await subtle().importKey(
        "raw", base64_to_bytes(recipient_public_key.x25519), {name: "X25519"}, false, []
    );
    const ephemeral = await subtle().generateKey({name: "X25519"}, true, ["deriveBits"]);
    const ephemeral_public = new Uint8Array(await subtle().exportKey("raw", ephemeral.publicKey));
    const x25519_secret = new Uint8Array(await subtle().deriveBits(
        {name: "X25519", public: recipient_x25519}, ephemeral.privateKey, 256
    ));
    const mlkem = ml_kem768.encapsulate(base64_to_bytes(recipient_public_key.mlkem768));
    const raw_key = new Uint8Array(await subtle().exportKey("raw", shared_key.crypto_key));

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
    e2e_is_public_key,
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
