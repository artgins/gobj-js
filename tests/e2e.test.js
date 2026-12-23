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
    e2e_create_identity,
    e2e_open_identity,
    e2e_create_shared_key,
    e2e_share_key,
    e2e_open_shared_key,
} from "../src/e2e.js";
import { treedb_get_field_desc } from "../src/lib_treedb.js";

/*  The least the module takes: the tests do not wait for 600000  */
const FAST = {iterations: 100000};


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
        const value = await e2e_encrypt(key, "written on one device");
        expect(await e2e_decrypt(key2, value)).toBe("written on one device");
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
        await expect(e2e_create_key("x", {iterations: 1000})).rejects.toThrow("iterations");
        await expect(e2e_create_key("", FAST)).rejects.toThrow("passphrase");
        await expect(e2e_create_key(1234, FAST)).rejects.toThrow("passphrase");

        const {descriptor} = await e2e_create_key("x", FAST);
        // A descriptor from the backend cannot ask for a cost that hangs the browser
        await expect(e2e_open_key({...descriptor, iterations: 2000000000}, "x")).rejects.toThrow("iterations");
    });

    test("a new passphrase wraps the same key: no value is encrypted again", async () => {
        const {descriptor, key} = await e2e_create_key("the old one", FAST);
        const value = await e2e_encrypt(key, "kept across the change", "notes^n1^secret");

        const descriptor2 = await e2e_change_passphrase(descriptor, "the old one", "the new one");
        expect(descriptor2.key_id).toBe(descriptor.key_id);
        expect(descriptor2.salt).not.toBe(descriptor.salt);
        expect(descriptor2.wrapped_key).not.toBe(descriptor.wrapped_key);

        const key2 = await e2e_open_key(descriptor2, "the new one");
        expect(await e2e_decrypt(key2, value, "notes^n1^secret")).toBe("kept across the change");
        await expect(e2e_open_key(descriptor2, "the old one")).rejects.toThrow("e2e: wrong passphrase");
        await expect(e2e_change_passphrase(descriptor, "not the old one", "x")).rejects.toThrow("e2e: wrong passphrase");

        // The old descriptor still opens with the old passphrase: kept, it is a recovery key
        const recovery = await e2e_open_key(descriptor, "the old one");
        expect(await e2e_decrypt(recovery, value, "notes^n1^secret")).toBe("kept across the change");
    });
});


describe("the values", () => {
    test("a text comes back the same, and the value is what the backend takes", async () => {
        const {key} = await e2e_create_key("p", FAST);
        const texts = ["my private note", "ñandú € 日本語 😀", "x", "a".repeat(5000), "{\"a\": [1, 2]}"];
        for(const text of texts) {
            const value = await e2e_encrypt(key, text);
            expect(e2e_is_value(value)).toBe(true);
            expect(e2e_value_key_id(value)).toBe(key.key_id);
            if(text.length > 8) {
                expect(value).not.toContain(text);
            }
            expect(await e2e_decrypt(key, value)).toBe(text);
        }
    });

    test("no value is an empty text, both ways", async () => {
        const {key} = await e2e_create_key("p", FAST);
        expect(await e2e_encrypt(key, "")).toBe("");
        expect(await e2e_decrypt(key, "")).toBe("");
        expect(await e2e_decrypt(key, null)).toBe("");
        expect(await e2e_decrypt(key, undefined)).toBe("");
    });

    test("the same text gives another value each time", async () => {
        const {key} = await e2e_create_key("p", FAST);
        const values = new Set();
        for(let i = 0; i < 50; i++) {
            values.add(await e2e_encrypt(key, "the same text"));
        }
        expect(values.size).toBe(50);
    });

    test("a value moved to another place does not decrypt", async () => {
        const {key} = await e2e_create_key("p", FAST);
        const value = await e2e_encrypt(key, "of the node n1", "notes^n1^secret");
        expect(await e2e_decrypt(key, value, "notes^n1^secret")).toBe("of the node n1");
        await expect(e2e_decrypt(key, value, "notes^n2^secret")).rejects.toThrow("e2e: the value does not decrypt");
        await expect(e2e_decrypt(key, value)).rejects.toThrow("e2e: the value does not decrypt");
    });

    test("a changed value does not decrypt", async () => {
        const {key} = await e2e_create_key("p", FAST);
        const value = await e2e_encrypt(key, "the text of the user");
        const at = value.length - 6;
        const changed = value.slice(0, at) + (value[at] === "A"? "B" : "A") + value.slice(at + 1);
        expect(e2e_is_value(changed)).toBe(true);
        await expect(e2e_decrypt(key, changed)).rejects.toThrow("e2e: the value does not decrypt");
    });

    test("the key of another user does not read it", async () => {
        const alice = await e2e_create_key("alice", FAST);
        const bob = await e2e_create_key("bob", FAST);
        const value = await e2e_encrypt(alice.key, "of alice");
        await expect(e2e_decrypt(bob.key, value)).rejects.toThrow("e2e: the value is of another key");

        // Even with the key id of alice written in: the bytes are of another key
        const forged = value.replace(alice.key.key_id, bob.key.key_id);
        await expect(e2e_decrypt(bob.key, forged)).rejects.toThrow("e2e: the value does not decrypt");
    });

    test("what is not a value, and what is not a key", async () => {
        const {key} = await e2e_create_key("p", FAST);
        await expect(e2e_decrypt(key, "a plain text")).rejects.toThrow("e2e: not an encrypted value");
        await expect(e2e_decrypt(key, 7)).rejects.toThrow("e2e: not an encrypted value");
        await expect(e2e_encrypt(key, 7)).rejects.toThrow("only a string");
        await expect(e2e_encrypt(null, "x")).rejects.toThrow("e2e: not a key");
        await expect(e2e_decrypt({key_id: "x"}, "y")).rejects.toThrow("e2e: not a key");
    });
});


describe("sharing with another user", () => {
    async function user(name) {
        const {descriptor, key} = await e2e_create_key(name, FAST);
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

        const key2 = await e2e_open_key(alice.descriptor, "alice");
        const identity2 = await e2e_open_identity(key2, alice.public_key, alice.private_key);
        expect(identity2.public_key).toEqual(alice.public_key);

        await expect(e2e_open_identity(bob.key, alice.public_key, alice.private_key))
            .rejects.toThrow("e2e: the private key does not open with this key");
        await expect(e2e_open_identity(alice.key, {}, alice.private_key))
            .rejects.toThrow("e2e: not a public key");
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
        const value = await e2e_encrypt(shared, "passed along");
        expect(await e2e_decrypt(of_carol, value)).toBe("passed along");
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
