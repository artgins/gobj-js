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
 *      Everything here is symmetric with keys of 256 bits, so a quantum
 *      computer does not break it (see DESIGN-encryption-at-rest.md §3
 *      in timeranger2). Sharing a value with ANOTHER user needs a
 *      public key, and is not here.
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
 *      secure context (https, or localhost), or Node 20 or later.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/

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
 *  The key object the callers hold: the id, and a CryptoKey that cannot be
 *  exported
 */
async function make_key(raw_key, key_id)
{
    const crypto_key = await subtle().importKey(
        "raw", raw_key, {name: "AES-GCM"}, false, ["encrypt", "decrypt"]
    );
    return Object.freeze({key_id: key_id, crypto_key: crypto_key});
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

export {
    e2e_is_value,
    e2e_value_key_id,
    e2e_is_key_descriptor,
    e2e_create_key,
    e2e_open_key,
    e2e_change_passphrase,
    e2e_encrypt,
    e2e_decrypt,
};
