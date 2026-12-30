/***********************************************************************
 *          publish_filter.test.js
 *
 *      `__filter__` on a subscription decides who gets the event.
 *
 *      It had never decided anything in this runtime:
 *      `kw_match_simple()` answers a BOOLEAN and the guard compared it
 *      with `topublish === 0` — and `false === 0` is FALSE — so a
 *      subscription whose filter did not match was published to anyway.
 *      The machine trace printed 👎 on the line right above the delivery.
 *
 *      What it cost, in the app where it was found: one host subscribed
 *      to the same event once per topic of a treedb, so ONE delete
 *      arrived five times and four of them looked for a row in the wrong
 *      table and logged an error.
 ***********************************************************************/
import { describe, test, expect, beforeAll } from "vitest";
import {
    gobj_play,
    gobj_is_playing,
    gobj_walk_gobj_children_tree,
    gobj_name,
    walk_type_t,
    SDATA,
    SDATA_END,
    data_type_t,
    gclass_create,
    gobj_start_up,
    gobj_create_yuno,
    gobj_create,
    gobj_start,
    gobj_destroy,
    gobj_subscribe_event,
    gobj_unsubscribe_event,
    gobj_publish_event,
    event_flag_t,
} from "../src/index.js";

const arrivals = [];

const yuno_attrs = [
SDATA(data_type_t.DTP_BOOLEAN, "trace_creation",   0, 0, "trace create/delete"),
SDATA(data_type_t.DTP_BOOLEAN, "trace_start_stop", 0, 0, "trace start/stop"),
SDATA_END()
];

function ac_note(gobj, event, kw, src)
{
    arrivals.push(kw ? kw.topic_name : undefined);
    return 0;
}

let yuno = null;

beforeAll(() => {
    gobj_start_up(null, null, null, null, null, null, null);
    gclass_create("C_TEST_YUNO2", [], [["ST_IDLE", []]], {}, null,
        yuno_attrs, {}, null, null, null, 0);
    gclass_create(
        "C_TEST_PUB",
        [["EV_NODE_DELETED", event_flag_t.EVF_OUTPUT_EVENT]],
        [["ST_IDLE", []]],
        {}, null, [SDATA_END()], {}, null, null, null, 0
    );
    gclass_create(
        "C_TEST_SUB",
        [["EV_NODE_DELETED", 0]],
        [["ST_IDLE", [["EV_NODE_DELETED", ac_note, 0]]]],
        {}, null, [SDATA_END()], {}, null, null, null, 0
    );
    yuno = gobj_create_yuno("test_yuno_filter", "C_TEST_YUNO2", {});
});

describe("__filter__ on a subscription", () => {
    test("one subscription per topic: only the matching one is published to", () => {
        arrivals.length = 0;
        const pub = gobj_create("pub", "C_TEST_PUB", {}, yuno);
        const sub = gobj_create("sub", "C_TEST_SUB", {}, yuno);
        gobj_start(pub);
        gobj_start(sub);

        for(const topic of ["snaps", "roles", "users", "accesses"]) {
            gobj_subscribe_event(pub, "EV_NODE_DELETED",
                {__filter__: {treedb_name: "db", topic_name: topic}}, sub);
        }

        gobj_publish_event(pub, "EV_NODE_DELETED",
            {treedb_name: "db", topic_name: "users", node: {id: "x"}});

        expect(arrivals).toEqual(["users"]);

        gobj_destroy(sub);
        gobj_destroy(pub);
    });

    test("a filter that matches nothing publishes to nobody", () => {
        arrivals.length = 0;
        const pub = gobj_create("pub2", "C_TEST_PUB", {}, yuno);
        const sub = gobj_create("sub2", "C_TEST_SUB", {}, yuno);
        gobj_start(pub);
        gobj_start(sub);

        gobj_subscribe_event(pub, "EV_NODE_DELETED",
            {__filter__: {topic_name: "roles"}}, sub);

        gobj_publish_event(pub, "EV_NODE_DELETED", {topic_name: "users"});

        expect(arrivals).toEqual([]);

        gobj_destroy(sub);
        gobj_destroy(pub);
    });

    test("no filter still publishes to everyone", () => {
        arrivals.length = 0;
        const pub = gobj_create("pub3", "C_TEST_PUB", {}, yuno);
        const sub = gobj_create("sub3", "C_TEST_SUB", {}, yuno);
        gobj_start(pub);
        gobj_start(sub);

        gobj_subscribe_event(pub, "EV_NODE_DELETED", {}, sub);
        gobj_publish_event(pub, "EV_NODE_DELETED", {topic_name: "anything"});

        expect(arrivals).toEqual(["anything"]);

        gobj_destroy(sub);
        gobj_destroy(pub);
    });
});

describe("a subscription removed during the publication", () => {
    /*  What each subscriber does when the event arrives, by name  */
    const on_event = new Map();
    const got = [];

    beforeAll(() => {
        gclass_create(
            "C_TEST_SUB_ACTS",
            [["EV_NODE_DELETED", 0]],
            [["ST_IDLE", [["EV_NODE_DELETED", (gobj) => {
                got.push(gobj_name(gobj));
                const fn = on_event.get(gobj_name(gobj));
                if(fn) {
                    fn();
                }
                return 0;
            }, 0]]]],
            {}, null, [SDATA_END()], {}, null, null, null, 0
        );
    });

    test("one not reached yet gets nothing, the rest get theirs", () => {
        got.length = 0;
        on_event.clear();
        const pub = gobj_create("pub_rm1", "C_TEST_PUB", {}, yuno);
        const subs = ["a", "b", "c"].map(
            name => gobj_create(name, "C_TEST_SUB_ACTS", {}, yuno)
        );
        gobj_start(pub);
        for(const sub of subs) {
            gobj_start(sub);
            gobj_subscribe_event(pub, "EV_NODE_DELETED", {}, sub);
        }
        on_event.set("a", () => {
            gobj_unsubscribe_event(pub, "EV_NODE_DELETED", {}, subs[1]);
        });

        gobj_publish_event(pub, "EV_NODE_DELETED", {});
        expect(got).toEqual(["a", "c"]);

        subs.forEach(gobj_destroy);
        gobj_destroy(pub);
    });

    test("one removed and made again gets the next publication, not this one", () => {
        got.length = 0;
        on_event.clear();
        const pub = gobj_create("pub_rm2", "C_TEST_PUB", {}, yuno);
        const subs = ["a", "b"].map(
            name => gobj_create(name, "C_TEST_SUB_ACTS", {}, yuno)
        );
        gobj_start(pub);
        for(const sub of subs) {
            gobj_start(sub);
            gobj_subscribe_event(pub, "EV_NODE_DELETED", {}, sub);
        }
        on_event.set("a", () => {
            gobj_unsubscribe_event(pub, "EV_NODE_DELETED", {}, subs[1]);
            gobj_subscribe_event(pub, "EV_NODE_DELETED", {}, subs[1]);
        });

        gobj_publish_event(pub, "EV_NODE_DELETED", {});
        expect(got).toEqual(["a"]);

        on_event.clear();
        got.length = 0;
        gobj_publish_event(pub, "EV_NODE_DELETED", {});
        expect(got).toEqual(["a", "b"]);

        subs.forEach(gobj_destroy);
        gobj_destroy(pub);
    });

    test("one that removes itself got its event, and the next one gets it too", () => {
        got.length = 0;
        on_event.clear();
        const pub = gobj_create("pub_rm3", "C_TEST_PUB", {}, yuno);
        const subs = ["a", "b"].map(
            name => gobj_create(name, "C_TEST_SUB_ACTS", {}, yuno)
        );
        gobj_start(pub);
        for(const sub of subs) {
            gobj_start(sub);
            gobj_subscribe_event(pub, "EV_NODE_DELETED", {}, sub);
        }
        on_event.set("a", () => {
            gobj_unsubscribe_event(pub, "EV_NODE_DELETED", {}, subs[0]);
        });

        gobj_publish_event(pub, "EV_NODE_DELETED", {});
        gobj_publish_event(pub, "EV_NODE_DELETED", {});
        expect(got).toEqual(["a", "b", "b"]);

        subs.forEach(gobj_destroy);
        gobj_destroy(pub);
    });
});

describe("the hooks that answer with a number in C and a boolean here", () => {
    test("mt_publication_pre_filter answering false does not publish", () => {
        arrivals.length = 0;
        gclass_create(
            "C_TEST_PREFILTER",
            [["EV_NODE_DELETED", event_flag_t.EVF_OUTPUT_EVENT]],
            [["ST_IDLE", []]],
            {mt_publication_pre_filter: () => false},
            null, [SDATA_END()], {}, null, null, null, 0
        );
        const pub = gobj_create("pub4", "C_TEST_PREFILTER", {}, yuno);
        const sub = gobj_create("sub4", "C_TEST_SUB", {}, yuno);
        gobj_start(pub);
        gobj_start(sub);

        gobj_subscribe_event(pub, "EV_NODE_DELETED", {}, sub);
        gobj_publish_event(pub, "EV_NODE_DELETED", {topic_name: "users"});

        expect(arrivals).toEqual([]);

        gobj_destroy(sub);
        gobj_destroy(pub);
    });

    test("mt_play answering false leaves the gobj NOT playing", () => {
        gclass_create(
            "C_TEST_PLAY",
            [], [["ST_IDLE", []]],
            {mt_play: () => false},
            null, [SDATA_END()], {}, null, null, null, 0
        );
        const gobj = gobj_create("player", "C_TEST_PLAY", {}, yuno);
        gobj_start(gobj);
        gobj_play(gobj);

        expect(gobj_is_playing(gobj)).toBe(false);

        gobj_destroy(gobj);
    });
});

describe("a walk callback that answers nothing", () => {
    test("the walk still descends into the children", () => {
        gclass_create("C_TEST_NODE", [], [["ST_IDLE", []]], {}, null,
            [SDATA_END()], {}, null, null, null, 0);

        const root = gobj_create("root", "C_TEST_NODE", {}, yuno);
        const mid = gobj_create("mid", "C_TEST_NODE", {}, root);
        gobj_create("leaf", "C_TEST_NODE", {}, mid);

        /*  the common javascript callback: it does its work and returns
         *  nothing. `undefined` is neither < 0 nor === 0.  */
        const seen = [];
        gobj_walk_gobj_children_tree(root, walk_type_t.WALK_TOP2BOTTOM,
            (child) => { seen.push(gobj_name(child)); }, 0, 0);

        expect(seen).toEqual(["mid", "leaf"]);

        gobj_destroy(root);
    });
});
