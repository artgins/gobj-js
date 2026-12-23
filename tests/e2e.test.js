/***********************************************************************
 *          e2e.test.js
 *
 *      End-to-end encrypted values (src/e2e.js): the key of the end
 *      user, made and used in the client.
 *
 *      THE SHAPE OF A VALUE MUST AGREE WITH THE C SIDE: the backend
 *      refuses in an `e2e` column what e2e_value_ok() (tr_treedb.c) does
 *      not take. The values pinned here are the ones of
 *      tests/c/tr_treedb_e2e/test_tr_treedb_e2e.c.
 ***********************************************************************/
import { describe, test, expect } from "vitest";

import {
    e2e_is_value,
    e2e_value_key_id,
    e2e_is_key_descriptor,
    e2e_create_key,
    e2e_open_key,
    e2e_change_passphrase,
    e2e_encrypt,
    e2e_decrypt,
    e2e_is_public_key,
    e2e_public_key_fingerprint,
    e2e_shared_key_fingerprint,
    E2E_MIN_PASSPHRASE_LENGTH,
    e2e_create_identity,
    e2e_open_identity,
    e2e_create_shared_key,
    e2e_share_key,
    e2e_open_shared_key,
} from "../src/e2e.js";
import { treedb_get_field_desc } from "../src/lib_treedb.js";

/*  The least the module takes: the tests do not wait for 600000  */
const FAST = {iterations: 100000};

/*  A passphrase the module takes for a new key, and the place of a value  */
const PASS = "correct horse battery";
const CTX = "notes^n1^secret";


describe("the shape of a value, as the backend checks it", () => {
    test("the values the C test takes", () => {
        expect(e2e_is_value(
            "e2e:1:a1b2c3d4:AAAAAAAAAAAAAAAA:QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo="
        )).toBe(true);
        expect(e2e_is_value(
            "e2e:1:a1b2c3d4:BBBBBBBBBBBBBBBB:MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3OA=="
        )).toBe(true);
    });

    test("the values the C test refuses", () => {
        expect(e2e_is_value("my plain secret")).toBe(false);
        expect(e2e_is_value("e2e:1:a1b2c3d4:short:QUJD")).toBe(false);
        expect(e2e_is_value(
            "e2e:2:a1b2c3d4:AAAAAAAAAAAAAAAA:QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo="
        )).toBe(false);
        expect(e2e_is_value(7)).toBe(false);
        expect(e2e_is_value("")).toBe(false);
        expect(e2e_is_value(null)).toBe(false);
    });

    test("the key id of a value", () => {
        expect(e2e_value_key_id(
            "e2e:1:a1b2c3d4:AAAAAAAAAAAAAAAA:QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo="
        )).toBe("a1b2c3d4");
        expect(e2e_value_key_id("plain")).toBe(null);
    });
});


describe("the key of a user", () => {
    test("a new key: a descriptor with no secret in clear, and a key that cannot be exported", async () => {
        const {descriptor, key} = await e2e_create_key("correct horse battery", FAST);

        expect(e2e_is_key_descriptor(descriptor)).toBe(true);
        expect(Object.keys(descriptor).sort()).toEqual(
            ["e2e", "iterations", "kdf", "key_id", "salt", "wrapped_key"]
        );
        expect(descriptor.kdf).toBe("PBKDF2-SHA256");
        expect(descriptor.iterations).toBe(100000);
        expect(descriptor.key_id).toMatch(/^[0-9a-f]{8}$/);
        // Plain JSON: it goes in a kw and in a node as it is
        expect(JSON.parse(JSON.stringify(descriptor))).toEqual(descriptor);

        expect(key.key_id).toBe(descriptor.key_id);
        expect(key.crypto_key.extractable).toBe(false);
        await expect(globalThis.crypto.subtle.exportKey("raw", key.crypto_key)).rejects.toThrow();
    });

    test("the default cost is 600000 iterations", async () => {
        const {descriptor} = await e2e_create_key("a passphrase");
        expect(descriptor.iterations).toBe(600000);
    });

    test("the passphrase opens the descriptor, on any device", async () => {
        const {descriptor, key} = await e2e_create_key("correct horse battery", FAST);
        const stored = JSON.parse(JSON.stringify(descriptor));  // as the backend gives it back
        const key2 = await e2e_open_key(stored, "correct horse battery");

        expect(key2.key_id).toBe(key.key_id);
        const value = await e2e_encrypt(key, "written on one device", CTX);
        expect(await e2e_decrypt(key2, value, CTX)).toBe("written on one device");
    });

    test("another passphrase does not open it", async () => {
        const {descriptor} = await e2e_create_key("correct horse battery", FAST);
        await expect(e2e_open_key(descriptor, "wrong horse")).rejects.toThrow("e2e: wrong passphrase");
        await expect(e2e_open_key(descriptor, "")).rejects.toThrow("passphrase");
    });

    test("a changed descriptor does not open", async () => {
        const {descriptor} = await e2e_create_key("correct horse battery", FAST);
        const other = await e2e_create_key("correct horse battery", FAST);

        const changed = {...descriptor, key_id: other.descriptor.key_id};
        await expect(e2e_open_key(changed, "correct horse battery")).rejects.toThrow("e2e: wrong passphrase");
        const swapped = {...descriptor, wrapped_key: other.descriptor.wrapped_key};
        await expect(e2e_open_key(swapped, "correct horse battery")).rejects.toThrow("e2e: wrong passphrase");
    });

    test("what is not a descriptor, and a cost out of range", async () => {
        expect(e2e_is_key_descriptor(null)).toBe(false);
        expect(e2e_is_key_descriptor({})).toBe(false);
        expect(e2e_is_key_descriptor({e2e: 2})).toBe(false);
        await expect(e2e_open_key({}, "x")).rejects.toThrow("e2e: not a key descriptor");
        await expect(e2e_create_key(PASS, {iterations: 1000})).rejects.toThrow("iterations");
        await expect(e2e_create_key("", FAST)).rejects.toThrow("passphrase");
        await expect(e2e_create_key(1234, FAST)).rejects.toThrow("passphrase");

        const {descriptor} = await e2e_create_key(PASS, FAST);
        // A descriptor from the backend cannot ask for a cost that hangs the browser
        await expect(e2e_open_key({...descriptor, iterations: 2000000000}, PASS)).rejects.toThrow("iterations");
    });

    test("a new passphrase is long: who has the descriptor tries passphrases offline", async () => {
        expect(E2E_MIN_PASSPHRASE_LENGTH).toBe(12);
        await expect(e2e_create_key("x", FAST)).rejects.toThrow("e2e: a new passphrase has 12 characters at least");
        await expect(e2e_create_key("eleven char", FAST)).rejects.toThrow("12 characters");
        // Characters, not UTF-16 units: six emoji are six
        await expect(e2e_create_key("\u{1F600}".repeat(6), FAST)).rejects.toThrow("12 characters");
        const {descriptor} = await e2e_create_key("twelve chars", FAST);
        expect(e2e_is_key_descriptor(descriptor)).toBe(true);

        await expect(e2e_change_passphrase(descriptor, "twelve chars", "short")).rejects.toThrow("12 characters");
        // The passphrase of a descriptor that exists is taken as it is: only its tag answers
        await expect(e2e_open_key(descriptor, "x")).rejects.toThrow("e2e: wrong passphrase");
    });

    test("what is not a descriptor answers with an error of the module, never a raw one", async () => {
        const {descriptor} = await e2e_create_key(PASS, FAST);
        await expect(e2e_change_passphrase(null, PASS, PASS)).rejects.toThrow("e2e: not a key descriptor");
        await expect(e2e_change_passphrase({}, PASS, PASS)).rejects.toThrow("e2e: not a key descriptor");
        // The characters of base64, and not base64
        await expect(e2e_open_key({...descriptor, salt: "=a=a"}, PASS)).rejects.toThrow("e2e: not a key descriptor");
        await expect(e2e_open_key({...descriptor, wrapped_key: "a:b"}, PASS)).rejects.toThrow("e2e: not a key descriptor");
        await expect(e2e_open_key({...descriptor, wrapped_key: "AAAA:AAAA"}, PASS))
            .rejects.toThrow("e2e: not a key descriptor");
    });

    test("the same letters are the same passphrase, however a device writes them", async () => {
        const composed = "contrase\u00f1a de caf\u00e9";
        const decomposed = composed.normalize("NFD");
        expect(decomposed).not.toBe(composed);
        const {descriptor, key} = await e2e_create_key(composed, FAST);
        const other = await e2e_open_key(descriptor, decomposed);
        expect(other.key_id).toBe(key.key_id);
        const value = await e2e_encrypt(key, "x", CTX);
        expect(await e2e_decrypt(other, value, CTX)).toBe("x");
        const again = await e2e_create_key(decomposed, FAST);
        expect((await e2e_open_key(again.descriptor, composed)).key_id).toBe(again.key.key_id);
        // The accents apart do not count as characters: 11 letters
        await expect(e2e_create_key("\u00e1\u00e9\u00ed\u00f3\u00fabcdfgh".normalize("NFD"), FAST))
            .rejects.toThrow("12 characters");
    });

    test("a new passphrase wraps the same key: no value is encrypted again", async () => {
        const {descriptor, key} = await e2e_create_key("the old one of them", FAST);
        const value = await e2e_encrypt(key, "kept across the change", "notes^n1^secret");

        const descriptor2 = await e2e_change_passphrase(descriptor, "the old one of them", "the new one of them");
        expect(descriptor2.key_id).toBe(descriptor.key_id);
        expect(descriptor2.salt).not.toBe(descriptor.salt);
        expect(descriptor2.wrapped_key).not.toBe(descriptor.wrapped_key);

        const key2 = await e2e_open_key(descriptor2, "the new one of them");
        expect(await e2e_decrypt(key2, value, "notes^n1^secret")).toBe("kept across the change");
        await expect(e2e_open_key(descriptor2, "the old one of them")).rejects.toThrow("e2e: wrong passphrase");
        await expect(e2e_change_passphrase(descriptor, "not the old one", "another new one"))
            .rejects.toThrow("e2e: wrong passphrase");

        // The old descriptor still opens with the old passphrase: kept, it is a recovery key
        const recovery = await e2e_open_key(descriptor, "the old one of them");
        expect(await e2e_decrypt(recovery, value, "notes^n1^secret")).toBe("kept across the change");
    });

    test("a new passphrase takes the cost of today: a lower one goes up, a higher one stays", async () => {
        const {descriptor} = await e2e_create_key(PASS, FAST);
        expect(descriptor.iterations).toBe(100000);

        const raised = await e2e_change_passphrase(descriptor, PASS, "the new one of them");
        expect(raised.iterations).toBe(600000);
        expect((await e2e_open_key(raised, "the new one of them")).key_id).toBe(descriptor.key_id);

        const higher = await e2e_change_passphrase(raised, "the new one of them", PASS, {iterations: 700000});
        expect(higher.iterations).toBe(700000);
        expect((await e2e_change_passphrase(higher, PASS, "the new one of them")).iterations).toBe(700000);

        // A cost that the caller says is the one it gets
        expect((await e2e_change_passphrase(raised, "the new one of them", PASS, FAST)).iterations).toBe(100000);
    });
});


describe("the values", () => {
    test("a text comes back the same, and the value is what the backend takes", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        const texts = ["my private note", "ñandú € 日本語 😀", "x", "a".repeat(5000), "{\"a\": [1, 2]}"];
        for(const text of texts) {
            const value = await e2e_encrypt(key, text, CTX);
            expect(e2e_is_value(value)).toBe(true);
            expect(e2e_value_key_id(value)).toBe(key.key_id);
            if(text.length > 8) {
                expect(value).not.toContain(text);
            }
            expect(await e2e_decrypt(key, value, CTX)).toBe(text);
        }
    });

    test("a BOM that starts the text is part of it", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        for(const text of ["\uFEFFid;name\n1;x", "\uFEFF", "a\uFEFFb"]) {
            const back = await e2e_decrypt(key, await e2e_encrypt(key, text, CTX), CTX);
            expect(back === text).toBe(true);
        }
    });

    test("a text of megabytes comes back too", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        const text = "0123456789abcdef".repeat(256 * 1024);     // 4 MB
        const value = await e2e_encrypt(key, text, CTX);
        expect(e2e_is_value(value)).toBe(true);
        expect(e2e_value_key_id(value)).toBe(key.key_id);
        expect(await e2e_decrypt(key, value, CTX) === text).toBe(true);
        expect(e2e_is_value(value.slice(0, -4) + "AA*A")).toBe(false);
    });

    test("no value is an empty text, both ways", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        expect(await e2e_encrypt(key, "", CTX)).toBe("");
        expect(await e2e_decrypt(key, "", CTX)).toBe("");
        expect(await e2e_decrypt(key, null, CTX)).toBe("");
        expect(await e2e_decrypt(key, undefined, CTX)).toBe("");
    });

    test("the same text gives another value each time", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        const values = new Set();
        for(let i = 0; i < 50; i++) {
            values.add(await e2e_encrypt(key, "the same text", CTX));
        }
        expect(values.size).toBe(50);
    });

    test("a value moved to another place does not decrypt", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        const value = await e2e_encrypt(key, "of the node n1", "notes^n1^secret");
        expect(await e2e_decrypt(key, value, "notes^n1^secret")).toBe("of the node n1");
        await expect(e2e_decrypt(key, value, "notes^n2^secret")).rejects.toThrow("e2e: the value does not decrypt");
    });

    test("a value has a place: the context is not optional", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        const value = await e2e_encrypt(key, "of the node n1", CTX);
        for(const none of [undefined, null, "", 7, {}]) {
            await expect(e2e_encrypt(key, "a text", none)).rejects.toThrow("e2e: a context is a string that is not empty");
            await expect(e2e_decrypt(key, value, none)).rejects.toThrow("e2e: a context is a string that is not empty");
        }
        // Also for no value: the caller that forgot the context learns it at once
        await expect(e2e_encrypt(key, "")).rejects.toThrow("e2e: a context");
        await expect(e2e_decrypt(key, "")).rejects.toThrow("e2e: a context");
    });

    test("an old value of the same place decrypts: the place is bound, the time is not", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        const old = await e2e_encrypt(key, "the old text", CTX);
        const now = await e2e_encrypt(key, "the new text", CTX);
        expect(await e2e_decrypt(key, now, CTX)).toBe("the new text");
        // What the module does NOT stop: the backend gives back the old one
        expect(await e2e_decrypt(key, old, CTX)).toBe("the old text");
        // So a text that must be the newest carries its own counter
        const v2 = await e2e_encrypt(key, JSON.stringify({n: 2, text: "the new text"}), CTX);
        expect(JSON.parse(await e2e_decrypt(key, v2, CTX)).n).toBe(2);
    });

    test("a changed value does not decrypt", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        const value = await e2e_encrypt(key, "the text of the user", CTX);
        const at = value.length - 6;
        const changed = value.slice(0, at) + (value[at] === "A"? "B" : "A") + value.slice(at + 1);
        expect(e2e_is_value(changed)).toBe(true);
        await expect(e2e_decrypt(key, changed, CTX)).rejects.toThrow("e2e: the value does not decrypt");
    });

    test("the key of another user does not read it", async () => {
        const alice = await e2e_create_key("alice " + PASS, FAST);
        const bob = await e2e_create_key("bob " + PASS, FAST);
        const value = await e2e_encrypt(alice.key, "of alice", CTX);
        await expect(e2e_decrypt(bob.key, value, CTX)).rejects.toThrow("e2e: the value is of another key");

        // Even with the key id of alice written in: the bytes are of another key
        const forged = value.replace(alice.key.key_id, bob.key.key_id);
        await expect(e2e_decrypt(bob.key, forged, CTX)).rejects.toThrow("e2e: the value does not decrypt");
    });

    test("what is not a value, and what is not a key", async () => {
        const {key} = await e2e_create_key(PASS, FAST);
        await expect(e2e_decrypt(key, "a plain text", CTX)).rejects.toThrow("e2e: not an encrypted value");
        await expect(e2e_decrypt(key, 7, CTX)).rejects.toThrow("e2e: not an encrypted value");
        await expect(e2e_encrypt(key, 7, CTX)).rejects.toThrow("only a string");
        await expect(e2e_encrypt(null, "x", CTX)).rejects.toThrow("e2e: not a key");
        await expect(e2e_decrypt({key_id: "x"}, "y", CTX)).rejects.toThrow("e2e: not a key");
        // An object with the fields of a key that is not one: an error of the module, not a TypeError
        await expect(e2e_encrypt({key_id: "a1b2c3d4", crypto_key: {}}, "x", CTX)).rejects.toThrow("e2e: not a key");
    });
});


describe("sharing with another user", () => {
    function passphrase_of(name) {
        return `the passphrase of ${name}`;
    }
    async function user(name) {
        const {descriptor, key} = await e2e_create_key(passphrase_of(name), FAST);
        const {public_key, private_key, identity} = await e2e_create_identity(key);
        return {descriptor, key, public_key, private_key, identity};
    }

    test("an identity: a public key that is plain JSON, and a private key that is an e2e value", async () => {
        const alice = await user("alice");

        expect(e2e_is_public_key(alice.public_key)).toBe(true);
        expect(Object.keys(alice.public_key).sort()).toEqual(["e2e_identity", "mlkem768", "x25519"]);
        expect(JSON.parse(JSON.stringify(alice.public_key))).toEqual(alice.public_key);
        // The private key is stored as any other value of the user
        expect(e2e_is_value(alice.private_key)).toBe(true);
        expect(alice.identity.x25519_private.extractable).toBe(false);

        expect(e2e_is_public_key(null)).toBe(false);
        expect(e2e_is_public_key({e2e_identity: 1, x25519: "AAAA", mlkem768: "AAAA"})).toBe(false);
    });

    test("the identity opens on another device with the key of the user, and with no other", async () => {
        const alice = await user("alice");
        const bob = await user("bob");

        const key2 = await e2e_open_key(alice.descriptor, passphrase_of("alice"));
        const identity2 = await e2e_open_identity(key2, alice.public_key, alice.private_key);
        expect(identity2.public_key).toEqual(alice.public_key);

        await expect(e2e_open_identity(bob.key, alice.public_key, alice.private_key))
            .rejects.toThrow("e2e: the private key does not open with this key");
        await expect(e2e_open_identity(alice.key, {}, alice.private_key))
            .rejects.toThrow("e2e: not a public key");
    });

    test("the identity is a PAIR: the public key of another user is refused", async () => {
        const alice = await user("alice");
        const bob = await user("bob");

        // The backend gives alice the public key of bob as her own
        await expect(e2e_open_identity(alice.key, bob.public_key, alice.private_key))
            .rejects.toThrow("e2e: the private key is not the one of this public key");
        // Each half alone is enough to refuse it
        await expect(e2e_open_identity(
            alice.key, {...alice.public_key, x25519: bob.public_key.x25519}, alice.private_key
        )).rejects.toThrow("e2e: the private key is not the one of this public key");
        await expect(e2e_open_identity(
            alice.key, {...alice.public_key, mlkem768: bob.public_key.mlkem768}, alice.private_key
        )).rejects.toThrow("e2e: the private key is not the one of this public key");

        // A private key that is a value of the user and not a private key
        const not_private = await e2e_encrypt(
            alice.key, JSON.stringify({x25519: "AAAA", mlkem768: "AAAA"}), "e2e-identity"
        );
        await expect(e2e_open_identity(alice.key, alice.public_key, not_private))
            .rejects.toThrow("e2e: not a private key");
    });

    test("the fingerprint of a public key: what two users compare", async () => {
        const alice = await user("alice");
        const bob = await user("bob");

        const fp = await e2e_public_key_fingerprint(bob.public_key);
        expect(fp).toMatch(/^([0-9a-f]{4} ){7}[0-9a-f]{4}$/);
        // The same on any device, from the public key as the backend gives it back
        expect(await e2e_public_key_fingerprint(JSON.parse(JSON.stringify(bob.public_key)))).toBe(fp);
        expect(await e2e_public_key_fingerprint(alice.public_key)).not.toBe(fp);
        await expect(e2e_public_key_fingerprint({})).rejects.toThrow("e2e: not a public key");

        // Alice wraps only for the public key of the fingerprint that bob read to her
        const shared = await e2e_create_shared_key();
        const wrap = await e2e_share_key(shared, bob.public_key, {fingerprint: fp});
        expect((await e2e_open_shared_key(wrap, bob.identity)).key_id).toBe(shared.key_id);
        // As a person writes it: the blanks and the case do not count
        await e2e_share_key(shared, bob.public_key, {fingerprint: fp.replace(/ /g, "").toUpperCase()});

        // The backend gave alice a public key of its own in the place of bob's
        const mallory = await user("mallory");
        await expect(e2e_share_key(shared, mallory.public_key, {fingerprint: fp}))
            .rejects.toThrow("e2e: the public key is not the one of the fingerprint");
        await expect(e2e_share_key(shared, bob.public_key, {fingerprint: "3f9a"}))
            .rejects.toThrow("e2e: the public key is not the one of the fingerprint");
        await expect(e2e_share_key(shared, bob.public_key, {fingerprint: ""}))
            .rejects.toThrow("e2e: the public key is not the one of the fingerprint");
    });

    test("the fingerprint of a shared key: a wrap that opens is not a wrap of its maker", async () => {
        const alice = await user("alice");
        const bob = await user("bob");

        const shared = await e2e_create_shared_key();
        const fp = await e2e_shared_key_fingerprint(shared);
        expect(fp).toMatch(/^([0-9a-f]{4} ){7}[0-9a-f]{4}$/);
        const of_bob = await e2e_open_shared_key(await e2e_share_key(shared, bob.public_key), bob.identity);
        expect(await e2e_shared_key_fingerprint(of_bob)).toBe(fp);

        // Anybody with the public key of bob wraps a key of its own for him: it opens
        const forged = await e2e_create_shared_key();
        const forged_of_bob = await e2e_open_shared_key(
            await e2e_share_key(forged, bob.public_key), bob.identity
        );
        // ...and its fingerprint is not the one that alice reads to bob
        expect(await e2e_shared_key_fingerprint(forged_of_bob)).not.toBe(fp);

        // The key of a user is of that user alone: it has no fingerprint to compare
        await expect(e2e_shared_key_fingerprint(alice.key))
            .rejects.toThrow("e2e: only a shared key has a fingerprint");
        await expect(e2e_shared_key_fingerprint(null))
            .rejects.toThrow("e2e: only a shared key has a fingerprint");
    });

    test("a public key that is not a key: an error of the module", async () => {
        const bob = await user("bob");
        const shared = await e2e_create_shared_key();
        // 32 bytes of zeros have the size of an X25519 public key, and are a point of low order
        const zero = {...bob.public_key, x25519: btoa(String.fromCharCode(...new Uint8Array(32)))};
        expect(e2e_is_public_key(zero)).toBe(true);
        let error = null;
        try {
            await e2e_share_key(shared, zero);
        } catch(e) {
            error = e;
        }
        // A runtime that takes the point wraps; one that refuses it says so with an error of the module
        if(error) {
            expect(error.message).toBe("e2e: the key cannot be wrapped for this public key");
        }
    });

    test("a shared key is opened by each user it was wrapped for, and by nobody else", async () => {
        const alice = await user("alice");
        const bob = await user("bob");
        const carol = await user("carol");

        const shared = await e2e_create_shared_key();
        expect(shared.shareable).toBe(true);
        const value = await e2e_encrypt(shared, "for alice and bob", "rooms^r1^text");

        const wrap_alice = await e2e_share_key(shared, alice.public_key);
        const wrap_bob = await e2e_share_key(shared, bob.public_key);
        // Plain JSON, with no key in it
        expect(JSON.parse(JSON.stringify(wrap_bob))).toEqual(wrap_bob);
        expect(Object.keys(wrap_bob).sort()).toEqual(
            ["e2e_share", "key_id", "mlkem768", "wrapped_key", "x25519"]
        );
        expect(wrap_bob.key_id).toBe(shared.key_id);

        const of_alice = await e2e_open_shared_key(wrap_alice, alice.identity);
        const of_bob = await e2e_open_shared_key(wrap_bob, bob.identity);
        expect(await e2e_decrypt(of_alice, value, "rooms^r1^text")).toBe("for alice and bob");
        expect(await e2e_decrypt(of_bob, value, "rooms^r1^text")).toBe("for alice and bob");

        // Bob writes with the key he got, and alice reads it
        const answer = await e2e_encrypt(of_bob, "from bob", "rooms^r1^text");
        expect(await e2e_decrypt(of_alice, answer, "rooms^r1^text")).toBe("from bob");

        // Carol got no wrap: the wrap of bob is not for her, and her own key reads nothing
        await expect(e2e_open_shared_key(wrap_bob, carol.identity))
            .rejects.toThrow("e2e: the shared key is not for this user");
        await expect(e2e_decrypt(carol.key, value, "rooms^r1^text"))
            .rejects.toThrow("e2e: the value is of another key");
    });

    test("bob gives the shared key to carol", async () => {
        const bob = await user("bob");
        const carol = await user("carol");
        const shared = await e2e_create_shared_key();
        const of_bob = await e2e_open_shared_key(await e2e_share_key(shared, bob.public_key), bob.identity);

        const of_carol = await e2e_open_shared_key(
            await e2e_share_key(of_bob, carol.public_key), carol.identity
        );
        const value = await e2e_encrypt(shared, "passed along", "rooms^r1^text");
        expect(await e2e_decrypt(of_carol, value, "rooms^r1^text")).toBe("passed along");
    });

    test("a changed wrap does not open", async () => {
        const bob = await user("bob");
        const shared = await e2e_create_shared_key();
        const wrap = await e2e_share_key(shared, bob.public_key);

        for(const field of ["x25519", "mlkem768", "wrapped_key"]) {
            const text = wrap[field];
            const at = 10;
            const changed = {
                ...wrap,
                [field]: text.slice(0, at) + (text[at] === "A"? "B" : "A") + text.slice(at + 1),
            };
            await expect(e2e_open_shared_key(changed, bob.identity))
                .rejects.toThrow("e2e: the shared key is not for this user");
        }
        const other = await e2e_create_shared_key();
        await expect(e2e_open_shared_key({...wrap, key_id: other.key_id}, bob.identity))
            .rejects.toThrow("e2e: the shared key is not for this user");
        await expect(e2e_open_shared_key({}, bob.identity))
            .rejects.toThrow("e2e: not a wrap of a shared key");
        await expect(e2e_open_shared_key(wrap, null))
            .rejects.toThrow("e2e: not an identity");
    });

    test("the key of a user is never given to another", async () => {
        const alice = await user("alice");
        const bob = await user("bob");
        expect(alice.key.shareable).toBe(false);
        await expect(e2e_share_key(alice.key, bob.public_key))
            .rejects.toThrow("e2e: only a shared key is given to another user");
        const shared = await e2e_create_shared_key();
        await expect(e2e_share_key(shared, {x25519: "x"}))
            .rejects.toThrow("e2e: not a public key");
    });

    test("each wrap of the same key for the same user is another one", async () => {
        const bob = await user("bob");
        const shared = await e2e_create_shared_key();
        const w1 = await e2e_share_key(shared, bob.public_key);
        const w2 = await e2e_share_key(shared, bob.public_key);
        expect(w1.x25519).not.toBe(w2.x25519);
        expect(w1.mlkem768).not.toBe(w2.mlkem768);
        expect(w1.wrapped_key).not.toBe(w2.wrapped_key);
    });
});


describe("the column flag", () => {
    test("treedb_get_field_desc() says that a column is e2e", () => {
        const desc = treedb_get_field_desc({
            id: "secret",
            header: "Private notes",
            fillspace: 30,
            type: "string",
            flag: ["persistent", "writable", "e2e"],
        });
        expect(desc.is_e2e).toBe(true);
        expect(desc.is_writable).toBe(true);
        expect(desc.type).toBe("string");

        const plain = treedb_get_field_desc({
            id: "title", header: "Title", type: "string", flag: ["persistent", "writable"],
        });
        expect(plain.is_e2e).toBe(false);
    });
});
