/***********************************************************************
 *          ievent_out_of_session.test.js
 *
 *      A command or stats asked of C_IEVENT_CLI while its link is down
 *      is answered AT ONCE with a failure, as the C transport does since
 *      7.30.27:
 *
 *        - gobj_command() / gobj_stats() return a command response with
 *          result -1 and a comment naming the service, and nothing is
 *          sent: up to gobj-js 7.30.0 they returned null, which every
 *          caller reads as "the answer will come", and none came;
 *        - it is one WARNING (a state, not a broken contract; it was an
 *          ERROR), naming the command and never its parameters;
 *        - in session the return is still null (the answer is
 *          asynchronous) and the request goes out.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect, beforeAll, beforeEach } from "vitest";
import {
    gobj_start_up,
    gobj_create_yuno,
    gobj_create_service,
    gobj_start,
    gobj_stop,
    gobj_command,
    gobj_stats,
    gobj_current_state,
    gobj_name,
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
        if(this.onopen) {
            this.onopen();
        }
    }
    fire_close(code, reason, was_clean = true) {
        this.readyState = FakeWebSocket.CLOSED;
        if(this.onclose) {
            this.onclose({code: code, reason: reason, wasClean: was_clean});
        }
    }
}

let logged = [];
let yuno = null;
let seq = 0;

beforeAll(() => {
    globalThis.WebSocket = FakeWebSocket;
    set_log_callback((level, msg) => {
        logged.push(`${level}: ${typeof msg === "string"? msg : JSON.stringify(msg)}`);
    });

    gobj_start_up(null, null, null, null, null, null, null);
    register_c_yuno();
    register_c_timer();
    register_c_ievent_cli();

    yuno = gobj_create_yuno("oos_yuno", "C_YUNO", {yuno_role: "oos_role"});
    gobj_start(yuno);
});

beforeEach(() => {
    logged = [];
});

function make_link()
{
    const name = `oos_link_${++seq}`;
    const ievent = gobj_create_service(name, "C_IEVENT_CLI", {
        remote_yuno_role:    "remote_role",
        remote_yuno_service: "remote_service",
        url:                 "ws://oos.test",
    }, yuno);
    gobj_start(ievent);
    return {ievent, ws: sockets[sockets.length - 1]};
}

function into_session(ievent, ws)
{
    ws.fire_open();
    ws.onmessage({data: JSON.stringify({
        event: "EV_IDENTITY_CARD_ACK",
        kw: {
            result: 0,
            data: {},
            __md_iev__: {
                ievent_gate_stack: [{
                    dst_yuno: "oos_yuno", dst_role: "oos_role", dst_service: "",
                    src_yuno: "remote", src_role: "remote_role", src_service: "remote_service",
                }],
                __msg_type__: "__answer__",
            },
        },
    })});
    expect(gobj_current_state(ievent)).toBe("ST_SESSION");
}

function by_level(level)
{
    return logged.filter(l => l.toLowerCase().startsWith(level));
}

async function settle()
{
    for(let i = 0; i < 4; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

describe("a request while the link is down", () => {
    test("a command before the session is refused at once, nothing sent, one WARNING", () => {
        const {ievent, ws} = make_link();
        const ret = gobj_command(ievent, "list-devices", {}, yuno);
        expect(ret).toMatchObject({result: -1});
        expect(ret.comment).toContain(`service '${gobj_name(ievent)}' not in session`);
        expect(ret.comment.startsWith("oos_role^oos_yuno: ")).toBe(true);
        expect(ws.sent).toEqual([]);
        expect(by_level("error")).toEqual([]);
        expect(by_level("warning").length).toBe(1);
        expect(by_level("warning")[0]).toContain("list-devices");
        gobj_stop(ievent);
    });

    test("stats before the session are refused the same way", () => {
        const {ievent, ws} = make_link();
        const ret = gobj_stats(ievent, "__yuno__", {}, yuno);
        expect(ret).toMatchObject({result: -1});
        expect(ret.comment).toContain("not in session");
        expect(ws.sent).toEqual([]);
        expect(by_level("error")).toEqual([]);
        expect(by_level("warning").length).toBe(1);
        gobj_stop(ievent);
    });

    test("the WARNING names the command, never its parameters", () => {
        const {ievent} = make_link();
        gobj_command(ievent, "set-password user=a password=hunter2", {}, yuno);
        expect(logged.join("\n")).not.toContain("hunter2");
        expect(by_level("warning")[0]).toContain("set-password");
        gobj_stop(ievent);
    });

    test("in session the command goes out and the answer is asynchronous", () => {
        const {ievent, ws} = make_link();
        into_session(ievent, ws);
        const before = ws.sent.length;
        const ret = gobj_command(ievent, "list-devices", {}, yuno);
        expect(ret).toBe(null);
        expect(ws.sent.length).toBe(before + 1);
        expect(ws.sent[before].event).toBe("EV_MT_COMMAND");
        gobj_stop(ievent);
    });

    test("after the server cuts the session, a command is refused again", async () => {
        const {ievent, ws} = make_link();
        into_session(ievent, ws);
        ws.fire_close(1006, "", false);
        await settle();
        expect(gobj_current_state(ievent)).not.toBe("ST_SESSION");
        logged = [];
        const sent = ws.sent.length;
        const ret = gobj_command(ievent, "list-devices", {}, yuno);
        expect(ret).toMatchObject({result: -1});
        expect(ws.sent.length).toBe(sent);
        gobj_stop(ievent);
    });
});
