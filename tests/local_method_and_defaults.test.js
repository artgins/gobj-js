/***********************************************************************
 *          local_method_and_defaults.test.js
 *
 *      Three pieces of the runtime that C_TASK stands on:
 *
 *      - gobj_local_method(): a function of the `lmt` of a gclass, by its
 *        name, as in C (the whole name, in any case of letters). Not there:
 *        an ERROR and null.
 *      - gobj_has_bottom_attr(): the chain of bottoms that the attribute
 *        readers walk.
 *      - A default given as an object or an array is copied for each gobj.
 *        Up to 7.33.0 every gobj of the gclass held the same literal of the
 *        attrs table: what one gobj wrote into it was in all of them.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import {describe, test, expect, beforeAll, beforeEach} from "vitest";
import {
    SDATA, SDATA_END, data_type_t,
    gclass_create,
    gobj_start_up, register_c_yuno,
    gobj_create_yuno, gobj_create, gobj_destroy, gobj_set_bottom_gobj,
    gobj_read_attr, gobj_read_bool_attr,
    gobj_local_method, gobj_has_bottom_attr,
    set_log_callback
} from "../src/index.js";

let yuno = null;
let errors = [];

set_log_callback((level, msg) => {
    if(level === "error") {
        errors.push(String(msg));
    }
});

const formatter = () => "cell";

beforeAll(() => {
    gobj_start_up(null, null, null, null, null, null, null);
    register_c_yuno();

    gclass_create("C_TEST_LMT", [], [["ST_IDLE", []]], {}, {
        do_it: (gobj, lmethod, kw, src) => ({lmethod: lmethod, kw: kw, src: src}),
        do_it_result: () => "the second"
    }, [SDATA_END()], {}, 0, 0, 0, 0);

    gclass_create("C_TEST_DEFAULTS", [], [["ST_IDLE", []]], {}, 0, [
        SDATA(data_type_t.DTP_JSON, "a_json",   0, {list: [1, 2], deep: {x: 1}}, "an object default"),
        SDATA(data_type_t.DTP_DICT, "a_dict",   0, {}, "an empty dict"),
        SDATA(data_type_t.DTP_LIST, "a_list",   0, [{}], "a list of a dict"),
        SDATA(data_type_t.DTP_JSON, "settings", 0, {formatter: formatter}, "a function inside"),
        SDATA_END()
    ], {}, 0, 0, 0, 0);

    gclass_create("C_TEST_TOP", [], [["ST_IDLE", []]], {}, 0, [
        SDATA_END()
    ], {}, 0, 0, 0, 0);
    gclass_create("C_TEST_BOTTOM", [], [["ST_IDLE", []]], {}, 0, [
        SDATA(data_type_t.DTP_BOOLEAN, "connected", 0, true, "Is it there"),
        SDATA_END()
    ], {}, 0, 0, 0, 0);

    yuno = gobj_create_yuno("test", "C_YUNO", {yuno_name: "t", yuno_role: "t", yuno_version: "1"});
});

beforeEach(() => {
    errors = [];
});

describe("gobj_local_method()", () => {
    test("calls the method by its whole name, with gobj, lmethod, kw, src", () => {
        const g = gobj_create("lmt1", "C_TEST_LMT", {}, yuno);
        const kw = {a: 1};
        const r = gobj_local_method(g, "do_it", kw, yuno);
        expect(r.lmethod).toBe("do_it");
        expect(r.kw).toBe(kw);
        expect(r.src).toBe(yuno);
        expect(gobj_local_method(g, "do_it_result", null, yuno)).toBe("the second");
        expect(errors).toEqual([]);
    });

    test("in any case of letters, as in C", () => {
        const g = gobj_create("lmt2", "C_TEST_LMT", {}, yuno);
        expect(gobj_local_method(g, "DO_IT_RESULT", null, yuno)).toBe("the second");
        expect(errors).toEqual([]);
    });

    test("a method that is not there, a prefix of one, or an empty name: an ERROR and null", () => {
        const g = gobj_create("lmt3", "C_TEST_LMT", {}, yuno);
        expect(gobj_local_method(g, "do", null, yuno)).toBe(null);
        expect(gobj_local_method(g, "", null, yuno)).toBe(null);
        expect(errors.length).toBe(2);
    });

    test("a gclass with no lmt, or a gobj destroyed: an ERROR and null", () => {
        const g = gobj_create("lmt4", "C_TEST_TOP", {}, yuno);
        expect(gobj_local_method(g, "do_it", null, yuno)).toBe(null);
        const d = gobj_create("lmt5", "C_TEST_LMT", {}, yuno);
        gobj_destroy(d);
        expect(gobj_local_method(d, "do_it", null, yuno)).toBe(null);
        expect(gobj_local_method(null, "do_it", null, yuno)).toBe(null);
        expect(errors.length).toBe(3);
    });
});

describe("gobj_has_bottom_attr()", () => {
    test("finds the attribute in the gobj or down its chain of bottoms, silently", () => {
        const top = gobj_create("top1", "C_TEST_TOP", {}, yuno);
        expect(gobj_has_bottom_attr(top, "connected")).toBe(false);
        const middle = gobj_create("middle1", "C_TEST_TOP", {}, yuno);
        const bottom = gobj_create("bottom1", "C_TEST_BOTTOM", {}, yuno);
        gobj_set_bottom_gobj(top, middle);
        gobj_set_bottom_gobj(middle, bottom);
        expect(gobj_has_bottom_attr(top, "connected")).toBe(true);
        expect(gobj_has_bottom_attr(bottom, "connected")).toBe(true);
        expect(gobj_read_bool_attr(top, "connected")).toBe(true);    // the same chain
        expect(gobj_has_bottom_attr(top, "no_such_attr")).toBe(false);
        expect(gobj_has_bottom_attr(null, "connected")).toBe(false);
        expect(errors).toEqual([]);
    });
});

describe("a default given as an object or an array", () => {
    test("is a copy for each gobj, at any depth", () => {
        const g1 = gobj_create("d1", "C_TEST_DEFAULTS", {}, yuno);
        const g2 = gobj_create("d2", "C_TEST_DEFAULTS", {}, yuno);
        gobj_read_attr(g1, "a_json").deep.x = 99;
        gobj_read_attr(g1, "a_json").list.push(3);
        gobj_read_attr(g1, "a_dict").k = "v";
        gobj_read_attr(g1, "a_list")[0].k = "v";
        expect(gobj_read_attr(g2, "a_json")).toEqual({list: [1, 2], deep: {x: 1}});
        expect(gobj_read_attr(g2, "a_dict")).toEqual({});
        expect(gobj_read_attr(g2, "a_list")).toEqual([{}]);
        const g3 = gobj_create("d3", "C_TEST_DEFAULTS", {}, yuno);
        expect(gobj_read_attr(g3, "a_json")).toEqual({list: [1, 2], deep: {x: 1}});
    });

    test("keeps a function inside it as it is", () => {
        const g = gobj_create("d4", "C_TEST_DEFAULTS", {}, yuno);
        expect(gobj_read_attr(g, "settings").formatter).toBe(formatter);
    });
});
