/***********************************************************************
 *          search_path.test.js
 *
 *      gobj_search_path() and gobj_find_gobj() find a gobj as the C ones
 *      do: a segment is "name" or "gclass^name", the first one can be the
 *      gobj where the search begins, and the others are children. Up to
 *      7.36.0 the first segment had to be that gobj, and a segment of a
 *      child with no gclass never matched: its name was compared as an
 *      array.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect, beforeAll } from "vitest";
import {
    SDATA_END,
    gclass_create,
    gobj_start_up,
    gobj_create_yuno,
    gobj_create_service,
    gobj_create_pure_child,
    gobj_find_gobj,
    gobj_search_path,
    set_log_callback,
} from "../src/index.js";

const GCLASS_NAME = "C_PATH_PROBE";
const OTHER_GCLASS = "C_PATH_OTHER";

let yuno;
let main;
let content;

beforeAll(() => {
    set_log_callback(() => {});
    gobj_start_up(null, null, null, null, null, null, null);
    for(const gclass_name of [GCLASS_NAME, OTHER_GCLASS]) {
        gclass_create(gclass_name, [], [["ST_IDLE", []]], {}, 0, [SDATA_END()], {}, 0, 0, 0, 0);
    }
    yuno = gobj_create_yuno("path_yuno", GCLASS_NAME, {});
    main = gobj_create_service("main", GCLASS_NAME, {}, yuno);
    content = gobj_create_pure_child("content", OTHER_GCLASS, {}, main);
});

describe("gobj_search_path", () => {
    test("the gobj where the search begins", () => {
        expect(gobj_search_path(yuno, "path_yuno")).toBe(yuno);
        expect(gobj_search_path(yuno, `${GCLASS_NAME}^path_yuno`)).toBe(yuno);
        expect(gobj_search_path(main, "main")).toBe(main);
    });

    test("a child, with the first segment and without it", () => {
        expect(gobj_search_path(yuno, "path_yuno`main")).toBe(main);
        expect(gobj_search_path(yuno, "main")).toBe(main);
        expect(gobj_search_path(yuno, "main`content")).toBe(content);
        expect(gobj_search_path(yuno,
            `${GCLASS_NAME}^path_yuno\`${GCLASS_NAME}^main\`${OTHER_GCLASS}^content`)).toBe(content);
        expect(gobj_search_path(main, "content")).toBe(content);
    });

    test("an empty segment counts for nothing", () => {
        expect(gobj_search_path(yuno, "`main``content`")).toBe(content);
    });

    test("nothing found", () => {
        expect(gobj_search_path(yuno, "content")).toBe(null);
        expect(gobj_search_path(yuno, `${OTHER_GCLASS}^main`)).toBe(null);
        expect(gobj_search_path(yuno, "path_yuno`main`path_yuno")).toBe(null);
        expect(gobj_search_path(yuno, "main`nobody`content")).toBe(null);
        expect(gobj_search_path(yuno, "")).toBe(null);
        expect(gobj_search_path(yuno, `main\`${OTHER_GCLASS}^`)).toBe(null);   // it has a name
        expect(gobj_search_path(yuno, "main`^content")).toBe(null);
        expect(gobj_search_path(null, "main")).toBe(null);
    });
});

describe("gobj_find_gobj", () => {
    test("it begins at the yuno", () => {
        expect(gobj_find_gobj(null, "path_yuno")).toBe(yuno);
        expect(gobj_find_gobj(null, "__yuno__")).toBe(yuno);
        expect(gobj_find_gobj(null, "main`content")).toBe(content);
    });
});
