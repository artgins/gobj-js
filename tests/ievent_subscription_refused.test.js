/***********************************************************************
 *          ievent_subscription_refused.test.js
 *
 *      A server can refuse a subscription: the link holds too many
 *      (`max_subscriptions`), it is too big, the user has no permission,
 *      or the service has no such public event. A subscription has no
 *      answer, so the views beyond the cap stopped updating and nothing
 *      said it in the page.
 *
 *      Now the server says it with EV_SUBSCRIPTION_REFUSED, to a client
 *      whose identity card says that it takes it:
 *
 *        - the card says `takes_subscription_refusals`;
 *        - the service that subscribed gets the event, with the event,
 *          the service, the cause and the filter of what was refused;
 *        - one that does not declare the event, one that is gone, and
 *          another transport get nothing, and it is not published;
 *        - a burst is ONE warning, and the rest is counted at the close.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect, beforeAll, beforeEach } from "vitest";
import {
    SDATA_END,
    event_flag_t,
    gclass_create,
    gobj_start_up,
    gobj_create_yuno,
    gobj_create_service,
    gobj_create_pure_child,
    gobj_start,
    gobj_subscribe_event,
    gobj_current_state,
    register_c_yuno,
    register_c_timer,
    register_c_ievent_cli,
    set_log_callback,
} from "../src/index.js";

const sockets = [];
class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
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

const REFUSED = "EV_SUBSCRIPTION_REFUSED";
const FEED = "EV_PROBE_FEED";
const C_TOLD = "C_PROBE_TOLD";          // a view that has the event
const C_UNTOLD = "C_PROBE_UNTOLD";      // a view of before
const C_APP = "C_PROBE_APP";            // subscribed to everything of the link

let logged = [];
let told = [];
let published = [];
let yuno = null;

beforeAll(() => {
    globalThis.WebSocket = FakeWebSocket;
    set_log_callback((level, msg) => {
        logged.push(`${level}: ${typeof msg === "string"? msg : JSON.stringify(msg)}`);
    });

    gobj_start_up(null, null, null, null, null, null, null);
    register_c_yuno();
    register_c_timer();
    register_c_ievent_cli();

    gclass_create(
        C_TOLD,
        [[FEED, event_flag_t.EVF_PUBLIC_EVENT], [REFUSED, event_flag_t.EVF_PUBLIC_EVENT]],
        [["ST_IDLE", [
            [FEED, () => 0, null],
            [REFUSED, (gobj, event, kw) => { told.push(kw); return 0; }, null],
        ]]],
        {}, 0, [SDATA_END()], {}, 0, 0, 0, 0
    );
    gclass_create(
        C_UNTOLD,
        [[FEED, event_flag_t.EVF_PUBLIC_EVENT]],
        [["ST_IDLE", [[FEED, () => 0, null]]]],
        {}, 0, [SDATA_END()], {}, 0, 0, 0, 0
    );
    const app_events = ["EV_ON_OPEN", "EV_ON_CLOSE", "EV_ON_OPEN_ERROR"];
    gclass_create(
        C_APP,
        app_events.map(ev => [ev, 0]),
        [["ST_IDLE", app_events.map(ev => [ev, () => { published.push(ev); return 0; }, null])]],
        {}, 0, [SDATA_END()], {}, 0, 0, 0, 0
    );

    yuno = gobj_create_yuno("refused_yuno", "C_YUNO", {yuno_role: "refused_role"});
    gobj_start(yuno);
});

beforeEach(() => {
    logged = [];
    told = [];
    published = [];
});

function routing(dst_service)
{
    return {
        ievent_gate_stack: [{
            dst_yuno: "refused_yuno", dst_role: "refused_role", dst_service: dst_service,
            src_yuno: "remote", src_role: "remote_role", src_service: "remote_service",
        }],
        __msg_type__: "__message__",
    };
}

function make_session(name)
{
    const link = gobj_create_service(name, "C_IEVENT_CLI", {
        remote_yuno_role:    "remote_role",
        remote_yuno_service: "remote_service",
        url:                 `ws://${name}`,
    }, yuno);
    const app = gobj_create_pure_child(`${name}_app`, C_APP, {}, link);
    gobj_start(app);
    gobj_subscribe_event(link, null, {}, app);
    gobj_start(link);

    const ws = sockets[sockets.length - 1];
    ws.fire_open();
    ws.onmessage({data: JSON.stringify({
        event: "EV_IDENTITY_CARD_ACK",
        kw: {result: 0, data: {}, __md_iev__: routing("")},
    })});
    expect(gobj_current_state(link)).toBe("ST_SESSION");
    return {link, ws};
}

function refuse(ws, dst_service, fields = {})
{
    ws.onmessage({data: JSON.stringify({
        event: REFUSED,
        kw: {
            event: FEED,
            service: "remote_service",
            cause: "max_subscriptions",
            filter: {id: "d1"},
            ...fields,
            __md_iev__: routing(dst_service),
        },
    })});
}

const warnings = () => logged.filter(l => /refused a subscription/.test(l));

describe("a subscription the server refuses", () => {
    test("the identity card says that this client takes the refusal", () => {
        const {ws} = make_session("r_card");
        const card = ws.sent.find(m => m.event === "EV_IDENTITY_CARD");
        expect(card.kw.takes_subscription_refusals).toBe(true);
    });

    test("the service that subscribed is told what will not come, and why", () => {
        const {link, ws} = make_session("r_told");
        const view = gobj_create_service("view_told", C_TOLD, {}, yuno);
        gobj_start(view);
        gobj_subscribe_event(link, FEED, {__filter__: {id: "d1"}}, view);

        /*  The server answers to the service named in the frame  */
        const frame = ws.sent.find(m => m.event === FEED);
        const src_service = frame.kw.__md_iev__.ievent_gate_stack[0].src_service;
        expect(src_service).toBe("view_told");
        refuse(ws, src_service);

        expect(told.length).toBe(1);
        expect(told[0].event).toBe(FEED);
        expect(told[0].service).toBe("remote_service");
        expect(told[0].cause).toBe("max_subscriptions");
        expect(told[0].filter).toEqual({id: "d1"});
        expect(warnings().length).toBe(1);
        expect(warnings()[0]).toMatch(/^warning/i);
        expect(warnings()[0]).toMatch(/EV_PROBE_FEED.*max_subscriptions.*view_told/);
        expect(gobj_current_state(link)).toBe("ST_SESSION");
    });

    test("a service without the event, one that is gone and a transport get nothing", () => {
        const {link, ws} = make_session("r_untold");
        gobj_start(gobj_create_service("view_untold", C_UNTOLD, {}, yuno));
        const other = make_session("r_other_link");
        logged = [];
        published = [];

        refuse(ws, "view_untold");
        refuse(ws, "view_gone");
        refuse(ws, "r_other_link");
        refuse(ws, "r_untold");
        refuse(ws, "");

        expect(told.length).toBe(0);
        expect(published).toEqual([]);
        expect(warnings().length).toBe(1);
        expect(logged.filter(l => /^error/i.test(l))).toEqual([]);
        expect(gobj_current_state(link)).toBe("ST_SESSION");
        expect(gobj_current_state(other.link)).toBe("ST_SESSION");
    });

    test("a burst is one warning, and the close says how many were not said", () => {
        const {ws} = make_session("r_burst");
        for(let i = 0; i < 50; i++) {
            refuse(ws, "view_gone");
        }
        expect(warnings().length).toBe(1);
        ws.fire_close();
        expect(logged.filter(l => /subscriptions refused by the server, not said: 49/.test(l)).length).toBe(1);
    });

    test("fields that are no text, and a secret, do not get into the log", () => {
        const {ws} = make_session("r_faults");
        refuse(ws, "view_gone", {event: {a: 1}, service: null, cause: "Bearer abcdefghijklmnopqrstuvwxyz"});
        expect(warnings().length).toBe(1);
        expect(warnings()[0]).not.toMatch(/abcdefghijklmnop/);
        expect(warnings()[0]).not.toMatch(/object Object/);
        expect(logged.filter(l => /^error/i.test(l))).toEqual([]);
    });
});
