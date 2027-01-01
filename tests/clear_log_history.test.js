/***********************************************************************
 *          clear_log_history.test.js
 *
 *      The log keeps its last lines for a sink that comes later, and the
 *      console keeps what was written to it. With a trace on, both have
 *      the kw of the events: the data of the user. clear_log_history()
 *      is what an app with private data calls when its session ends.
 *
 *          Copyright (c) 2027, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import { describe, test, expect, beforeEach, afterEach } from "vitest";

/*  Stubbed before the import: helpers.js takes the console then  */
let cleared = 0;
for(const name of ["error", "warn", "info", "log", "debug", "dir"]) {
    console[name] = () => {};
}
console.clear = () => { cleared++; };

const {
    log_warning,
    trace_json,
    set_log_callback,
    set_console_log_enabled,
    clear_log_history,
} = await import("../src/helpers.js");

/*  What a sink installed now is handed  */
function lines_kept()
{
    const lines = [];
    set_log_callback((level, msg) => { lines.push(JSON.stringify(msg)); });
    set_log_callback(null);
    return lines.join("\n");
}

beforeEach(() => {
    clear_log_history();
    cleared = 0;
});

afterEach(() => {
    set_console_log_enabled(true);
});

describe("clear_log_history", () => {
    test("a sink that comes after it gets nothing of before", () => {
        trace_json({content: "the private text"});
        log_warning("of before");
        expect(lines_kept()).toContain("the private text");
        clear_log_history();
        expect(lines_kept()).toBe("");
        log_warning("of after");
        expect(lines_kept()).toContain("of after");
    });

    test("the console is cleared when a json went to it, and once", () => {
        trace_json({content: "the private text"});
        clear_log_history();
        clear_log_history();
        expect(cleared).toBe(1);
    });

    test("the console keeps the lines of text, which say why a session ended", () => {
        log_warning("the login failed");
        set_console_log_enabled(false);
        trace_json({content: "it did not go to the console"});
        clear_log_history();
        expect(cleared).toBe(0);
    });
});
