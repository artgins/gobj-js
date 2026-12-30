// @vitest-environment jsdom
/***********************************************************************
 *          refresh_language.test.js
 *
 *      refresh_language() and the counted words: the number travels
 *      beside the key, in `data-i18n-count`, so that a singular stays a
 *      singular in the new language. Up to 7.36.0 t() was called with the
 *      key alone, and it answered the plural.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect } from "vitest";

/*  What i18next answers: the `_one` form for a count of 1, else the key  */
const WORDS = {
    files: "ficheros",
    files_one: "fichero",
    delete: "borrar"
};

function translator(calls)
{
    return (key, opts) => {
        calls.push([key, opts]);
        if(opts && opts.count === 1 && WORDS[`${key}_one`]) {
            return WORDS[`${key}_one`];
        }
        return WORDS[key] || key;
    };
}

/*  The ERRORs that `fn` writes  */
async function errors_of(fn)
{
    const { set_log_callback } = await import("../src/helpers.js");
    const lines = [];
    set_log_callback((level, msg) => {
        if(level === "error") {
            lines.push(String(msg));
        }
    });
    try {
        await fn();
    } finally {
        set_log_callback(null);
    }
    return lines;
}

describe("refresh_language() and the counted words", () => {
    test("the number of a counted word reaches t(), in the text and in the attributes", async () => {
        const { createElement2, refresh_language } = await import("../src/helpers.js");
        const calls = [];
        const el = createElement2(["div", {}, [
            ["span", {class: "ONE", i18n: "files", "data-i18n-count": 1,
                      title: "file", "data-i18n-title": "files",
                      "aria-label": "file", "data-i18n-aria-label": "files"}, "file"],
            ["span", {class: "MANY", i18n: "files", "data-i18n-count": 3}, "files"],
            ["input", {class: "BOX", placeholder: "file",
                       "data-i18n-placeholder": "files", "data-i18n-count": 1}]
        ]]);

        refresh_language(el, translator(calls));

        const one = el.querySelector(".ONE");
        expect(one.textContent).toBe("fichero");
        expect(one.getAttribute("title")).toBe("fichero");
        expect(one.getAttribute("aria-label")).toBe("fichero");
        expect(el.querySelector(".MANY").textContent).toBe("ficheros");
        expect(el.querySelector(".BOX").getAttribute("placeholder")).toBe("fichero");
        expect(calls.map((c) => c[1])).toEqual([
            {count: 1}, {count: 3}, {count: 1}, {count: 1}, {count: 1}
        ]);
    });

    test("a word with no number is translated from its key alone, as before", async () => {
        const { createElement2, refresh_language } = await import("../src/helpers.js");
        const calls = [];
        const el = createElement2(["b", {i18n: "delete"}, "delete"]);
        refresh_language(el, translator(calls));
        expect(el.textContent).toBe("borrar");
        expect(calls).toEqual([["delete", undefined]]);
    });

    test("a number that is not one is an ERROR, and the word keeps its key", async () => {
        const { createElement2, refresh_language } = await import("../src/helpers.js");
        for(const count of ["", "many"]) {
            const el = createElement2(["b", {i18n: "files", "data-i18n-count": count}, "file"]);
            const calls = [];
            const lines = await errors_of(() => refresh_language(el, translator(calls)));
            /*  A new callback gets the last lines too: count its own  */
            expect(lines.filter((l) => l.includes(
                `data-i18n-count is not a number: key 'files', count '${count}'`
            )).length).toBe(1);
            expect(el.textContent).toBe("ficheros");
            expect(calls).toEqual([["files", undefined]]);
        }
    });
});
