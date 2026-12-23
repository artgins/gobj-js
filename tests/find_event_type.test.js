/***********************************************************************
 *          find_event_type.test.js
 *
 *      gobj_find_event_type(): the event type of a name in ANY case of
 *      letters, in the first gclass that declares it with the flag
 *      asked, `null` when nobody does.
 *
 *      C_IEVENT_CLI asks it twice for every frame it receives, so it
 *      reads an index of the names in lower case and does not scan the
 *      gclasses. The answers are pinned here because the index must not
 *      change one: the type returned is the FIRST match in the order the
 *      gclasses were registered, whether it matches as written or in
 *      another case; a name whose lower case has another length (U+0130)
 *      still matches; and a gclass or an event added or taken off after a
 *      question is seen by the next one.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect, beforeAll } from "vitest";
import {
    SDATA_END,
    event_flag_t,
    gclass_create,
    gclass_find_by_name,
    gclass_unregister,
    gclass_add_event_type,
    gobj_start_up,
    gobj_find_event_type,
    set_log_callback,
} from "../src/index.js";

let logged = [];

function event_type_of(gclass_name, event_name)
{
    const gclass = gclass_find_by_name(gclass_name);
    for(const event_type of gclass.dl_events) {
        if(event_type.event_name === event_name) {
            return event_type;
        }
    }
    return null;
}

beforeAll(() => {
    set_log_callback((level, msg) => {
        logged.push(`${level}: ${typeof msg === "string"? msg : JSON.stringify(msg)}`);
    });
    gobj_start_up(null, null, null, null, null, null, null);

    /*  Registered in this order: the scan follows it.  */
    gclass_create(
        "C_FIND_FIRST",
        [
            ["EV_FIND_PLAIN", 0],
            ["ev_find_mixed", 0],
            ["EV_FIND_SHARED", 0],
            ["EV_FIND_İ", 0],
        ],
        [["ST_IDLE", [
            ["EV_FIND_PLAIN", () => 0, null],
            ["ev_find_mixed", () => 0, null],
            ["EV_FIND_SHARED", () => 0, null],
            ["EV_FIND_\u0130", () => 0, null],
        ]]],
        {}, 0, [SDATA_END()], {}, 0, 0, 0, 0
    );
    gclass_create(
        "C_FIND_SECOND",
        [
            ["EV_FIND_MIXED", 0],
            ["EV_FIND_SHARED", event_flag_t.EVF_PUBLIC_EVENT],
            ["EV_FIND_PUBLIC", event_flag_t.EVF_PUBLIC_EVENT],
        ],
        [["ST_IDLE", [
            ["EV_FIND_MIXED", () => 0, null],
            ["EV_FIND_SHARED", () => 0, null],
            ["EV_FIND_PUBLIC", () => 0, null],
        ]]],
        {}, 0, [SDATA_END()], {}, 0, 0, 0, 0
    );
});

describe("gobj_find_event_type", () => {
    test("the name as written, and in any case of letters", () => {
        const plain = event_type_of("C_FIND_FIRST", "EV_FIND_PLAIN");
        expect(plain).not.toBeNull();
        expect(gobj_find_event_type("EV_FIND_PLAIN", 0, false)).toBe(plain);
        expect(gobj_find_event_type("ev_find_plain", 0, false)).toBe(plain);
        expect(gobj_find_event_type("Ev_Find_Plain", 0, false)).toBe(plain);
    });

    test("the FIRST gclass that declares it, as written or not", () => {
        /*  C_FIND_FIRST declares it in lower case and C_FIND_SECOND as
         *  asked: the first of the scan is still the answer.  */
        const first = event_type_of("C_FIND_FIRST", "ev_find_mixed");
        expect(gobj_find_event_type("EV_FIND_MIXED", 0, false)).toBe(first);
        expect(gobj_find_event_type("ev_find_mixed", 0, false)).toBe(first);
    });

    test("only a type that holds the flag asked", () => {
        const not_public = event_type_of("C_FIND_FIRST", "EV_FIND_SHARED");
        const is_public = event_type_of("C_FIND_SECOND", "EV_FIND_SHARED");
        expect(gobj_find_event_type("EV_FIND_SHARED", 0, false)).toBe(not_public);
        expect(gobj_find_event_type(
            "EV_FIND_SHARED", event_flag_t.EVF_PUBLIC_EVENT, false
        )).toBe(is_public);
        expect(gobj_find_event_type(
            "ev_find_shared", event_flag_t.EVF_PUBLIC_EVENT, false
        )).toBe(is_public);
        expect(gobj_find_event_type(
            "EV_FIND_PLAIN", event_flag_t.EVF_PUBLIC_EVENT, false
        )).toBeNull();
    });

    test("a name of another length is not the event", () => {
        expect(gobj_find_event_type("EV_FIND_PLAI", 0, false)).toBeNull();
        expect(gobj_find_event_type("EV_FIND_PLAIN_", 0, false)).toBeNull();
        expect(gobj_find_event_type("", 0, false)).toBeNull();
    });

    test("a name whose lower case has another length still matches", () => {
        /*  U+0130 lowers to TWO characters ("i" and U+0307).  */
        const dotted = event_type_of("C_FIND_FIRST", "EV_FIND_İ");
        expect(gobj_find_event_type("EV_FIND_İ", 0, false)).toBe(dotted);
        expect(gobj_find_event_type("ev_find_i̇", 0, false)).toBe(dotted);
    });

    test("what is added or taken off after a question is seen by the next one", () => {
        const make = (flag) => gclass_create(
            "C_FIND_LATE",
            [["EV_FIND_LATE", flag]],
            [["ST_IDLE", [["EV_FIND_LATE", () => 0, null]]]],
            {}, 0, [SDATA_END()], {}, 0, 0, 0, 0
        );
        expect(gobj_find_event_type("ev_find_late", 0, false)).toBeNull();
        const gclass = make(0);
        const late = event_type_of("C_FIND_LATE", "EV_FIND_LATE");
        expect(gobj_find_event_type("ev_find_late", 0, false)).toBe(late);

        expect(gobj_find_event_type("ev_find_later", 0, false)).toBeNull();
        gclass_add_event_type(gclass, "EV_FIND_LATER", event_flag_t.EVF_PUBLIC_EVENT);
        expect(gobj_find_event_type("ev_find_later", event_flag_t.EVF_PUBLIC_EVENT, false))
            .toBe(event_type_of("C_FIND_LATE", "EV_FIND_LATER"));

        expect(gclass_unregister("C_FIND_LATE")).toBe(0);
        expect(gobj_find_event_type("EV_FIND_LATE", 0, false)).toBeNull();
        expect(gobj_find_event_type("EV_FIND_LATER", 0, false)).toBeNull();
        make(event_flag_t.EVF_PUBLIC_EVENT);
        expect(gobj_find_event_type("EV_FIND_LATE", event_flag_t.EVF_PUBLIC_EVENT, false))
            .toBe(event_type_of("C_FIND_LATE", "EV_FIND_LATE"));
        expect(gclass_unregister("C_FIND_LATE")).toBe(0);
    });

    test("the name of a property of every object is no event", () => {
        for(const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
            expect(gobj_find_event_type(name, 0, false)).toBeNull();
        }
    });

    test("a miss is null, logged only with verbose, the name as given", () => {
        logged = [];
        expect(gobj_find_event_type("EV_FIND_NOBODY", 0, false)).toBeNull();
        expect(logged).toEqual([]);
        expect(gobj_find_event_type("EV_FIND_NOBODY", 0, true)).toBeNull();
        expect(logged.length).toBe(1);
        expect(logged[0]).toContain("EVENT NOT FOUND: EV_FIND_NOBODY");
    });
});
