/***********************************************************************
 *          version_cmp.test.js
 *
 *      version_cmp() mirrors the C version_cmp() of gobj-c: the cases
 *      pinned here are the ones of tests/c/helpers/test_helpers.c
 *      (test_version_cmp), plus the versions a treedb column flagged
 *      `version` holds -- the packages of a deploy center, whose string
 *      sort put 7.32.11-1 before 7.32.4-1.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect } from "vitest";

import { version_cmp } from "../src/helpers.js";
import { treedb_get_field_desc } from "../src/lib_treedb.js";


describe("version_cmp: the right one is NEWER", () => {
    test.each([
        ["1.7.1.0-2",   "1.9.0.0-2"],     // four segments plus a revision
        ["1.5.3.0-2",   "1.5.4.0-2"],
        ["1.5.4.0-2",   "1.6.5.0-2"],
        ["1.6.8.0-2",   "1.7.0.0-2"],
        ["1.7.0.0-2",   "1.7.1.0-2"],
        ["1.8.0.0-2",   "1.8.1.0-2"],
        ["1.8.1.0-2",   "1.9.0.0-2"],
        ["1.9.0.0-1",   "1.9.0.0-2"],     // the revision orders within a release
        ["7.9.11",      "7.10.0"],        // numbers, not strings
        ["7.10.0-1",    "7.11.0-1"],
        ["2.0.0",       "2.1000.0"],      // a segment above any packing base
        ["1.2000.0",    "2.0.0"],         // a big minor is still a minor
        ["1.2.3.4.5.6.7.8", "1.2.3.4.5.6.7.9"],
        ["7.32.4-1",    "7.32.11-1"],     // the packages of a deploy center
        ["2.23.9-7.34.18", "2.24.9-7.34.19"],   // a yuno's version, the SDK after it
        ["2.24.9-7.34.18", "2.24.9-7.34.19"],
        ["",            "1.0.0"],         // an empty version is the oldest
    ])("%s < %s", (older, newer) => {
        expect(version_cmp(newer, older)).toBe(1);
        expect(version_cmp(older, newer)).toBe(-1);
    });
});

describe("version_cmp: equal", () => {
    test.each([
        ["1.9.0.0-2",   "1.9.0.0-2"],
        ["7.11",        "7.11.0"],        // a missing segment counts as zero
        ["7.11.0",      "7.11.0.0.0"],    // trailing zeros do not matter
        ["",            ""],
        ["7..11",       "7.11"],          // empty segments are skipped, as split2()
    ])("%s == %s", (a, b) => {
        expect(version_cmp(a, b)).toBe(0);
        expect(version_cmp(b, a)).toBe(0);
    });

    test("null and undefined are an empty version, and do not throw", () => {
        expect(version_cmp(null, "")).toBe(0);
        expect(version_cmp(undefined, null)).toBe(0);
        expect(version_cmp("1.0.0", null)).toBe(1);
        expect(version_cmp(undefined, "0.0.1")).toBe(-1);
    });

    test("a segment without digits is a zero, as atol() reads it", () => {
        expect(version_cmp("7.x.1", "7.0.1")).toBe(0);
        expect(version_cmp("7.11abc", "7.11")).toBe(0);
    });
});

describe("version_cmp as a sorter", () => {
    test("sorts the packages column the way it should", () => {
        const sorted = [
            "7.33.0-1", "7.32.11-1", "7.32.4-1", "7.32.12-1", "7.32.9-1", "7.32.5-1"
        ].sort(version_cmp);
        expect(sorted).toEqual([
            "7.32.4-1", "7.32.5-1", "7.32.9-1", "7.32.11-1", "7.32.12-1", "7.33.0-1"
        ]);
        /*  What a plain string sort says:  */
        expect("7.32.11-1" < "7.32.4-1").toBe(true);
    });
});

describe("the `version` flag", () => {
    test("a column flagged version answers type version", () => {
        const d = treedb_get_field_desc({
            id: "version",
            header: "Version",
            type: "string",
            flag: ["persistent", "version"]
        });
        expect(d.type).toBe("version");
        expect(d.real_type).toBe("string");
    });
});
