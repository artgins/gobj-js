/***********************************************************************
 *          ievent_restart.test.js
 *
 *      A stop and a start of C_IEVENT_CLI in the same turn (a frontend
 *      that changes the url of its link: stop, write url, start).
 *
 *      The close of the OLD socket arrives after the new socket exists.
 *      It used to reach ac_on_close as the current one: it unwired the
 *      NEW socket's handlers and nulled priv.websocket, so the new link
 *      stayed open for ever with nobody listening. And the new socket's
 *      open, arriving while the FSM was still in ST_SESSION, was not a
 *      transport event there: it went to mt_inject_event and was sent
 *      to the backend as a message called EV_ON_OPEN.
 *
 *      Now each socket carries its sequence number, a stale one is
 *      ignored, and mt_start() ends the old session itself.
 *
 *      A subscriber of the EV_ON_CLOSE that ends the old session can stop
 *      the link, destroy it, or stop and start it: the start that published
 *      it makes no socket then.
 *
 *      And the subscriptions that are only local: to all the events, and
 *      to the events of the link itself.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect, beforeAll, afterAll, vi } from "vitest";
import {
    SDATA_END,
    event_flag_t,
    gclass_create,
    gobj_start_up,
    gobj_create_yuno,
    gobj_create_service,
    gobj_create_pure_child,
    gobj_start,
    gobj_stop,
    gobj_destroy,
    gobj_subscribe_event,
    gobj_unsubscribe_event,
    gobj_current_state,
    gobj_write_str_attr,
    register_c_yuno,
    register_c_timer,
    register_c_ievent_cli,
    set_log_callback,
} from "../src/index.js";

/*
 *  A WebSocket that does nothing on its own: the test fires its
 *  callbacks, in the order a browser can.
 */
const sockets = [];
class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
        if(url === "ws://bad") {
            throw new SyntaxError("bad url");     // as the browser does for a malformed url
        }
        this.url = url;
        this.readyState = FakeWebSocket.CONNECTING;
        this.sent = [];
        sockets.push(this);
    }
    send(data) {
        this.sent.push(JSON.parse(data));
    }
    close() {
        this.readyState = FakeWebSocket.CLOSING;
    }
    fire_open() {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen && this.onopen();
    }
    fire_close() {
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose && this.onclose({code: 1000, reason: "", wasClean: true});
    }
}

const published = [];
let on_close = null;        // what the listener does in its next EV_ON_CLOSE
let yuno = null;

beforeAll(() => {
    globalThis.WebSocket = FakeWebSocket;
    set_log_callback(() => {});

    gobj_start_up(null, null, null, null, null, null, null);
    register_c_yuno();
    register_c_timer();
    register_c_ievent_cli();

    gclass_create(
        "C_PROBE_LINK_LISTENER",
        [["EV_ON_OPEN", 0], ["EV_ON_CLOSE", 0], ["EV_ON_OPEN_ERROR", 0]],
        [["ST_IDLE", [
            ["EV_ON_OPEN",       (g, ev) => { published.push(ev); return 0; }, null],
            ["EV_ON_CLOSE",      (g, ev) => {
                published.push(ev);
                const fn = on_close;
                on_close = null;
                if(fn) {
                    fn();
                }
                return 0;
            }, null],
            ["EV_ON_OPEN_ERROR", (g, ev) => { published.push(ev); return 0; }, null],
        ]]],
        {}, 0, [SDATA_END()], {}, 0, 0, 0, 0
    );

    yuno = gobj_create_yuno("probe_yuno", "C_YUNO", {yuno_role: "probe_role"});
    gobj_start(yuno);
});

/*  The identity card is the first frame; its ack puts the link in session. */
function into_session(ievent, ws)
{
    ws.fire_open();
    expect(ws.sent[0].event).toBe("EV_IDENTITY_CARD");
    ws.onmessage({data: JSON.stringify({
        event: "EV_IDENTITY_CARD_ACK",
        kw: {
            result: 0,
            data: {},
            __md_iev__: {
                ievent_gate_stack: [{
                    dst_yuno: "probe_yuno", dst_role: "probe_role", dst_service: "",
                    src_yuno: "remote", src_role: "remote_role", src_service: "remote_service",
                }],
                __msg_type__: "__answer__",
            },
        },
    })});
    expect(gobj_current_state(ievent)).toBe("ST_SESSION");
}

describe("C_IEVENT_CLI and the subscriptions that are only local", () => {
    function make_link(name)
    {
        const ievent = gobj_create_service(name, "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://local",
        }, yuno);
        const listener = gobj_create_pure_child(name + "_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(listener);
        return [ievent, listener];
    }

    test("in session they stay, and nothing goes to the server", () => {
        const [ievent, listener] = make_link("link_local1");
        gobj_start(ievent);
        const ws = sockets[sockets.length - 1];
        into_session(ievent, ws);

        expect(gobj_subscribe_event(ievent, null, {}, listener)).toBeTruthy();
        expect(gobj_unsubscribe_event(ievent, null, {}, listener)).toBe(0);
        expect(gobj_subscribe_event(ievent, "EV_ON_CLOSE", {}, listener)).toBeTruthy();
        expect(ws.sent.map(m => m.event)).toEqual(["EV_IDENTITY_CARD"]);

        /*  An event of the remote yuno still goes.  */
        gobj_subscribe_event(ievent, "EV_OF_THE_REMOTE", {}, listener);
        expect(ws.sent.map(m => m.event)).toEqual(["EV_IDENTITY_CARD", "EV_OF_THE_REMOTE"]);

        published.length = 0;
        gobj_stop(ievent);
        ws.fire_close();
        expect(published).toEqual(["EV_ON_CLOSE"]);
    });

    test("made with the link down, they do not go when it opens", () => {
        const [ievent, listener] = make_link("link_local2");
        expect(gobj_subscribe_event(ievent, "EV_ON_OPEN", {}, listener)).toBeTruthy();
        expect(gobj_subscribe_event(ievent, "EV_OF_THE_REMOTE", {}, listener)).toBeTruthy();
        published.length = 0;

        gobj_start(ievent);
        const ws = sockets[sockets.length - 1];
        into_session(ievent, ws);
        expect(published).toEqual(["EV_ON_OPEN"]);
        expect(ws.sent.map(m => m.event)).toEqual(["EV_IDENTITY_CARD", "EV_OF_THE_REMOTE"]);

        expect(gobj_unsubscribe_event(ievent, "EV_ON_OPEN", {}, listener)).toBe(0);
        expect(ws.sent.length).toBe(2);
        gobj_stop(ievent);
        ws.fire_close();
    });
});

describe("C_IEVENT_CLI stopped and started in the same turn", () => {
    test("ends the old session, and the new socket is the one listened to", () => {
        const ievent = gobj_create_service("link", "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://old",
        }, yuno);
        const listener = gobj_create_pure_child("link_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(listener);
        gobj_subscribe_event(ievent, null, {}, listener);

        gobj_start(ievent);
        const ws_old = sockets[sockets.length - 1];
        into_session(ievent, ws_old);
        published.length = 0;

        gobj_stop(ievent);
        gobj_write_str_attr(ievent, "url", "ws://new");
        gobj_start(ievent);
        const ws_new = sockets[sockets.length - 1];
        expect(ws_new).not.toBe(ws_old);
        expect(ws_new.url).toBe("ws://new");

        /*  The old session ended at the start, not at its late close.  */
        expect(published).toEqual(["EV_ON_CLOSE"]);
        expect(gobj_current_state(ievent)).toBe("ST_DISCONNECTED");

        /*  The late close of the old socket changes nothing ...  */
        ws_old.fire_close();
        expect(ws_new.onmessage).not.toBe(null);
        expect(ievent.priv.websocket).toBe(ws_new);

        /*  ... and the new one opens into a fresh session.  */
        into_session(ievent, ws_new);
        expect(ws_new.sent.map(m => m.event)).toEqual(["EV_IDENTITY_CARD"]);
        expect(published).toEqual(["EV_ON_CLOSE", "EV_ON_OPEN"]);
    });

    test("a stop alone still delivers its EV_ON_CLOSE when the socket closes", () => {
        const ievent = gobj_create_service("link2", "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://only",
        }, yuno);
        const listener = gobj_create_pure_child("link2_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(listener);
        gobj_subscribe_event(ievent, null, {}, listener);

        gobj_start(ievent);
        const ws = sockets[sockets.length - 1];
        into_session(ievent, ws);
        published.length = 0;

        gobj_stop(ievent);
        expect(published).toEqual([]);
        ws.fire_close();
        expect(published).toEqual(["EV_ON_CLOSE"]);
        expect(gobj_current_state(ievent)).toBe("ST_DISCONNECTED");
    });

    test("a start whose url fails still makes the old socket stale", () => {
        const ievent = gobj_create_service("link3", "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://good",
        }, yuno);
        const listener = gobj_create_pure_child("link3_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(listener);
        gobj_subscribe_event(ievent, null, {}, listener);

        gobj_start(ievent);
        const ws_old = sockets[sockets.length - 1];
        into_session(ievent, ws_old);
        published.length = 0;

        gobj_stop(ievent);
        gobj_write_str_attr(ievent, "url", "ws://bad");
        gobj_start(ievent);
        expect(published).toEqual(["EV_ON_CLOSE"]);

        /*  Its late close must not be delivered a second time (it was an
         *  EV_ON_OPEN_ERROR and a retry armed against the bad url).  */
        ws_old.fire_close();
        expect(published).toEqual(["EV_ON_CLOSE"]);
        gobj_stop(ievent);
    });

    test("a url the browser refuses still publishes EV_ON_OPEN_ERROR and retries", async () => {
        const ievent = gobj_create_service("link4", "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://bad",
        }, yuno);
        const listener = gobj_create_pure_child("link4_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(listener);
        gobj_subscribe_event(ievent, null, {}, listener);
        published.length = 0;

        const n_sockets = sockets.length;
        gobj_start(ievent);
        expect(sockets.length).toBe(n_sockets);     // the constructor threw
        expect(published).toEqual([]);              // posted, not sent from mt_start

        await new Promise(resolve => setTimeout(resolve, 0));
        expect(published).toEqual(["EV_ON_OPEN_ERROR"]);
        expect(gobj_current_state(ievent)).toBe("ST_DISCONNECTED");

        /*  And the retry is armed (next_retry() moved the backoff).  */
        expect(ievent.priv.retry_ms).toBeGreaterThan(0);
        gobj_stop(ievent);
    });

    test("a stop while still connecting publishes nothing", () => {
        const ievent = gobj_create_service("link5", "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://slow",
        }, yuno);
        const listener = gobj_create_pure_child("link5_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(listener);
        gobj_subscribe_event(ievent, null, {}, listener);
        published.length = 0;

        gobj_start(ievent);
        const ws = sockets[sockets.length - 1];
        gobj_stop(ievent);
        ws.fire_close();
        expect(published).toEqual([]);
        expect(gobj_current_state(ievent)).toBe("ST_DISCONNECTED");
    });

    test("a posted failure of a socket that a later start replaced is ignored", async () => {
        const ievent = gobj_create_service("link6", "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://bad",
        }, yuno);
        const listener = gobj_create_pure_child("link6_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(listener);
        gobj_subscribe_event(ievent, null, {}, listener);
        published.length = 0;

        gobj_start(ievent);                     // posts the failure of ws://bad
        gobj_stop(ievent);
        gobj_write_str_attr(ievent, "url", "ws://good2");
        gobj_start(ievent);                     // a new socket, a new ws_seq
        const ws = sockets[sockets.length - 1];
        expect(ws.url).toBe("ws://good2");

        await new Promise(resolve => setTimeout(resolve, 0));
        expect(published).toEqual([]);          // the stale failure said nothing
        expect(ievent.priv.websocket).toBe(ws);
        gobj_stop(ievent);
    });

    test("the backoff doubles on every failed open, up to its top", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout", "performance"]});
        try {
            const ievent = gobj_create_service("link7", "C_IEVENT_CLI", {
                remote_yuno_role:    "remote_role",
                remote_yuno_service: "remote_service",
                url:                 "ws://bad",
                timeout_retry:       1000,
                timeout_retry_max:   4000,
            }, yuno);
            const listener = gobj_create_pure_child("link7_listener", "C_PROBE_LINK_LISTENER", {}, ievent);
            gobj_start(listener);
            gobj_subscribe_event(ievent, null, {}, listener);
            published.length = 0;

            gobj_start(ievent);
            const seen = [];
            const n_errors = () => published.filter(e => e === "EV_ON_OPEN_ERROR").length;
            for(let i = 0; i < 400 && n_errors() < 5; i++) {
                await vi.advanceTimersByTimeAsync(50);
                const r = ievent.priv.retry_ms;
                if(r && seen[seen.length - 1] !== r) {
                    seen.push(r);
                }
            }
            gobj_stop(ievent);
            expect(n_errors()).toBeGreaterThanOrEqual(5);
            expect(seen).toEqual([1000, 2000, 4000]);     // doubles, then stays at its top
        } finally {
            vi.useRealTimers();
        }
    });

    /*
     *  0 doubled is 0: a timeout_retry of 0 was a reconnect loop with no
     *  wait, hundreds of connections a second against a server that
     *  closes before the ack. The base of the first delay is at least
     *  1000 ms now (800-1200 ms with the jitter), warned once.
     */
    test("a timeout_retry below the floor is raised to it, with one WARNING", async () => {
        const logs = [];
        set_log_callback((level, msg) => {
            logs.push(`${level}: ${String(msg)}`);
        });
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout", "performance"]});
        try {
            for(const [name, base, max] of [["link9", 0, 0], ["link10", -5, 0], ["link11", 10, 10]]) {
                const ievent = gobj_create_service(name, "C_IEVENT_CLI", {
                    remote_yuno_role:    "remote_role",
                    remote_yuno_service: "remote_service",
                    url:                 "ws://bad",
                    timeout_retry:       base,
                    timeout_retry_max:   max,
                }, yuno);
                const listener = gobj_create_pure_child(`${name}_listener`, "C_PROBE_LINK_LISTENER", {}, ievent);
                gobj_start(listener);
                gobj_subscribe_event(ievent, null, {}, listener);
                published.length = 0;

                gobj_start(ievent);
                for(let i = 0; i < 1000; i++) {
                    await vi.advanceTimersByTimeAsync(5);
                }
                gobj_stop(ievent);
                const n_errors = published.filter(e => e === "EV_ON_OPEN_ERROR").length;
                expect(n_errors).toBeGreaterThanOrEqual(5);     // 5 s: about one a second
                expect(n_errors).toBeLessThanOrEqual(7);
                expect(logs.filter(l => l.indexOf(`^${name}: timeout_retry`) >= 0)).toEqual([
                    `warning: C_IEVENT_CLI^${name}: timeout_retry ${base} ms is below 1000 ms: 1000 ms is used`,
                ]);
            }
        } finally {
            vi.useRealTimers();
            set_log_callback(() => {});
        }
    });

    test("a failure that cannot be posted still arms the retry", async () => {
        const { gobj_post_event, gobj_posted_events_size } = await import("../src/index.js");
        const ievent = gobj_create_service("link8", "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://bad",
        }, yuno);
        const sink = gobj_create_pure_child("link8_sink", "C_PROBE_LINK_LISTENER", {}, ievent);
        gobj_start(sink);

        /*  Fill the posted-events queue to its top, so the failure of the
         *  refused url cannot be posted.  */
        while(gobj_post_event(sink, "EV_ON_OPEN", {}, sink) === 0) {
            /* fill */
        }
        const full = gobj_posted_events_size();

        expect(ievent.priv.retry_ms).toBe(0);
        gobj_start(ievent);
        expect(gobj_posted_events_size()).toBe(full);      // nothing more was posted
        expect(ievent.priv.retry_ms).toBeGreaterThan(0);    // and the retry is armed
        gobj_stop(ievent);

        await new Promise(resolve => setTimeout(resolve, 0));   // drain
        published.length = 0;
    });
});

describe("C_IEVENT_CLI: what a subscriber does in the EV_ON_CLOSE", () => {
    const errors = [];

    beforeAll(() => {
        set_log_callback((level, msg) => {
            if(level === "error") {
                errors.push(String(msg));
            }
        });
    });

    afterAll(() => {
        set_log_callback(() => {});
    });

    function make_link_in_session(name)
    {
        const ievent = gobj_create_service(name, "C_IEVENT_CLI", {
            remote_yuno_role:    "remote_role",
            remote_yuno_service: "remote_service",
            url:                 "ws://first",
        }, yuno);
        const listener = gobj_create_service(name + "_listener", "C_PROBE_LINK_LISTENER", {}, yuno);
        gobj_start(listener);
        gobj_subscribe_event(ievent, null, {}, listener);
        gobj_start(ievent);
        const ws = sockets[sockets.length - 1];
        into_session(ievent, ws);
        published.length = 0;
        errors.length = 0;
        return [ievent, ws];
    }

    test("a restart whose EV_ON_CLOSE stops the link makes no socket", () => {
        const [ievent] = make_link_in_session("link_ends1");
        gobj_stop(ievent);
        const n_sockets = sockets.length;
        on_close = () => {
            gobj_stop(ievent);
        };
        gobj_start(ievent);
        expect(published).toEqual(["EV_ON_CLOSE"]);
        expect(sockets.length).toBe(n_sockets);
        expect(ievent.priv.websocket).toBe(null);
        expect(errors).toEqual([]);
    });

    test("a restart whose EV_ON_CLOSE restarts the link makes one socket", () => {
        const [ievent] = make_link_in_session("link_ends2");
        gobj_stop(ievent);
        const n_sockets = sockets.length;
        on_close = () => {
            gobj_stop(ievent);
            gobj_write_str_attr(ievent, "url", "ws://second");
            gobj_start(ievent);
        };
        gobj_start(ievent);
        expect(published).toEqual(["EV_ON_CLOSE"]);
        expect(sockets.length).toBe(n_sockets + 1);
        expect(sockets[n_sockets].url).toBe("ws://second");
        expect(ievent.priv.websocket).toBe(sockets[n_sockets]);
        into_session(ievent, sockets[n_sockets]);
        gobj_stop(ievent);
        expect(errors).toEqual([]);
    });

    test("a restart whose EV_ON_CLOSE destroys the link makes no socket", () => {
        const [ievent] = make_link_in_session("link_ends3");
        gobj_stop(ievent);
        const n_sockets = sockets.length;
        on_close = () => {
            gobj_stop(ievent);
            gobj_destroy(ievent);
        };
        gobj_start(ievent);
        expect(sockets.length).toBe(n_sockets);
        /*  The destroy under its own publication is said, and nothing else.  */
        expect(errors.length).toBe(1);
        expect(errors[0]).toMatch(/Destroying a gobj while its tree is publishing/);
    });

    test("a link restarted in the EV_ON_CLOSE of a cut makes one socket", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout", "performance"]});
        try {
            const [ievent, ws] = make_link_in_session("link_ends4");
            const n_sockets = sockets.length;
            on_close = () => {
                gobj_stop(ievent);
                gobj_start(ievent);
            };
            ws.fire_close();
            expect(sockets.length).toBe(n_sockets + 1);

            /*  And no retry replaces it while it connects.  */
            await vi.advanceTimersByTimeAsync(60*1000);
            expect(sockets.length).toBe(n_sockets + 1);
            expect(ievent.priv.websocket).toBe(sockets[n_sockets]);
            gobj_stop(ievent);
            expect(errors).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });
});
