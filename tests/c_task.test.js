/***********************************************************************
 *          c_task.test.js
 *
 *      C_TASK (src/c_task.js), the twin of the C_TASK of the C kernel:
 *      a real yuno in node, a worker that publishes the results, and an
 *      owner whose local methods are the methods of the jobs and that
 *      hears EV_END_TASK. The methods find their job with "idx_job", and
 *      read the job's own keys (name, action, result) to know what to do.
 *      The cases of tests/c/c_task in the SDK, and more.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import {describe, test, expect, beforeAll, afterAll, beforeEach} from "vitest";
import {
    SDATA, SDATA_END, data_type_t, event_flag_t,
    gclass_create,
    gobj_start_up, register_c_yuno, register_c_timer,
    gobj_create_yuno, gobj_create, gobj_create_volatil, gobj_create_service,
    gobj_start, gobj_stop, gobj_destroy, gobj_set_bottom_gobj,
    gobj_is_running, gobj_is_destroying, gobj_current_state,
    gobj_publish_event, gobj_read_attr, gobj_read_integer_attr, gobj_write_bool_attr,
    gobj_set_gclass_trace,
    set_log_callback,
    register_c_task, CONTINUE_TASK, STOP_TASK
} from "../src/index.js";

let yuno = null;
let ends = [];      // each EV_END_TASK that the owner heard: {task, kw}
let on_end = null;  // what the owner does in EV_END_TASK
let on_result = null;   // what the owner does inside a result
let calls = [];     // the methods of the jobs, in the order they ran
let errors = [];    // the ERRORs logged
let traces = [];    // the trace lines (msg)
const workers = new Map();  // owner -> its worker

set_log_callback((level, msg) => {
    if(level === "error") {
        errors.push(String(msg));
    } else if(level === "msg") {
        traces.push(String(msg));
    }
});

/*  The worker does the jobs: it only publishes what the test says  */
function register_worker(name, with_connected)
{
    const attrs = with_connected ?
        [SDATA(data_type_t.DTP_BOOLEAN, "connected", 0, false, "Is it there"), SDATA_END()] :
        [SDATA_END()];
    gclass_create(name,
        [
            ["EV_ON_OPEN",      event_flag_t.EVF_OUTPUT_EVENT],
            ["EV_ON_CLOSE",     event_flag_t.EVF_OUTPUT_EVENT],
            ["EV_ON_MESSAGE",   event_flag_t.EVF_OUTPUT_EVENT],
            ["EV_STOPPED",      event_flag_t.EVF_OUTPUT_EVENT]
        ],
        [["ST_IDLE", []]],
        {}, 0, attrs, {}, 0, 0, 0, 0
    );
}

/*  The job that runs, as a method finds it  */
function current_job(task)
{
    return gobj_read_attr(task, "jobs")[gobj_read_integer_attr(task, "idx_job")];
}

/*  The owner hears the end of its tasks; its local methods are the jobs  */
function register_owner()
{
    const ac_end_task = (gobj, event, kw, src) => {
        ends.push({task: src, kw: kw});
        if(on_end) {
            on_end(src, kw);
        }
        return 0;
    };
    const lmt = {
        act: (gobj, lmethod, kw, task) => {
            const job = current_job(task);
            calls.push(`${job.name}:action`);
            if(job.answer_in_action) {
                answer(workers.get(gobj), 0);   // a local service that answers in the call
            }
            return job.action === undefined ? CONTINUE_TASK : job.action;
        },
        res: (gobj, lmethod, kw, task) => {
            const job = current_job(task);
            calls.push(`${job.name}:result:${kw.result}`);
            if(job.keep) {
                gobj_read_attr(task, "output_data")[job.keep] = kw.data.value;
            }
            if(on_result) {
                on_result(task, kw);
            }
            return job.result === undefined ? CONTINUE_TASK : job.result;
        },
        where: (gobj, lmethod, kw, task) => {
            calls.push(`${lmethod}:${gobj_read_integer_attr(task, "idx_job")}:${current_job(task).name}`);
            return CONTINUE_TASK;
        },
        throws: () => {
            throw new Error("boom");
        },
        no_number: () => {
            return undefined;
        }
    };
    gclass_create("C_TEST_OWNER",
        [["EV_END_TASK", 0]],
        [["ST_IDLE", [["EV_END_TASK", ac_end_task, null]]]],
        {}, lmt, [SDATA_END()], {}, 0, 0, 0, 0
    );
}

const turn = (ms = 0) => new Promise((r) => setTimeout(r, ms));

let n = 0;
function make(worker_gclass = "C_TEST_WORKER")
{
    n++;
    const owner = gobj_create(`owner${n}`, "C_TEST_OWNER", {}, yuno);
    const worker = gobj_create(`worker${n}`, worker_gclass, {}, yuno);
    workers.set(owner, worker);
    gobj_start(owner);
    gobj_start(worker);
    return {owner, worker};
}

function task_of(m, jobs, extra, volatil)
{
    const kw = Object.assign({
        jobs: jobs,
        gobj_jobs: m.owner,
        gobj_results: m.worker,
        subscriber: m.owner
    }, extra || {});
    return (volatil ? gobj_create_volatil : gobj_create)(`task${n}`, "C_TASK", kw, m.owner);
}

/*  A job whose methods say its name; opts: action, result, timeout, keep  */
function job(name, opts)
{
    const o = opts || {};
    let j = {exec_action: "act", exec_result: "res", name: name};
    for(const k of ["action", "result", "keep", "answer_in_action"]) {
        if(o[k] !== undefined) {
            j[k] = o[k];
        }
    }
    if(o.timeout !== undefined) {
        j.exec_timeout = o.timeout;
    }
    return j;
}

const answer = (worker, result, data) =>
    gobj_publish_event(worker, "EV_ON_MESSAGE", {result: result, data: data || {}});

beforeAll(() => {
    gobj_start_up(null, null, null, null, null, null, null);
    register_c_yuno();
    register_c_timer();
    register_c_task();
    register_worker("C_TEST_WORKER", false);
    register_worker("C_TEST_LINK", true);
    register_owner();
    yuno = gobj_create_yuno("test", "C_YUNO", {yuno_name: "t", yuno_role: "t", yuno_version: "1"});
    gobj_start(yuno);
});

afterAll(() => {
    gobj_stop(yuno);
});

beforeEach(() => {
    ends = [];
    calls = [];
    errors = [];
    traces = [];
    on_end = null;
    on_result = null;
});

describe("C_TASK runs its jobs one after the other", () => {
    test("every job done: EV_END_TASK with result 0, in the next turn", async () => {
        const m = make();
        const task = task_of(m, [job("a"), job("b")], {input_data: {x: 1}});
        gobj_start(task);
        expect(calls).toEqual(["a:action"]);
        answer(m.worker, 0);
        expect(calls).toEqual(["a:action", "a:result:0", "b:action"]);
        answer(m.worker, 0);
        expect(calls).toEqual(["a:action", "a:result:0", "b:action", "b:result:0"]);
        /*  The end is decided, not done: it runs in its own turn  */
        expect(ends).toEqual([]);
        expect(gobj_current_state(task)).toBe("ST_WAIT_STOPPED");
        await turn();
        expect(ends.length).toBe(1);
        expect(ends[0].task).toBe(task);
        expect(ends[0].kw.result).toBe(0);
        expect(ends[0].kw.last_job).toBe(2);    // every job was done
        expect(ends[0].kw.input_data).toEqual({x: 1});
        expect(gobj_is_running(task)).toBe(false);
        expect(errors).toEqual([]);
    });

    test("a task with no jobs ends with 0", async () => {
        const m = make();
        gobj_start(task_of(m, []));
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
    });

    test("a result that says stop ends the task with -1, and no next job", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a", {result: STOP_TASK}), job("b")]));
        answer(m.worker, -1);
        await turn();
        expect(calls).toEqual(["a:action", "a:result:-1"]);
        expect(ends.map((e) => e.kw.result)).toEqual([-1]);
        expect(ends[0].kw.last_job).toBe(0);    // the job where it ended
    });

    test("an action that says stop ends the task with -1", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a"), job("b", {action: STOP_TASK})]));
        answer(m.worker, 0);
        await turn();
        expect(calls).toEqual(["a:action", "a:result:0", "b:action"]);
        expect(ends.map((e) => e.kw.result)).toEqual([-1]);
    });

    test("the methods find their job, and its own keys, with idx_job", async () => {
        const m = make();
        const jobs = [
            {exec_action: "where", exec_result: "where", name: "first"},
            {exec_action: "where", exec_result: "where", name: "second"}
        ];
        const task = task_of(m, jobs);
        gobj_start(task);
        answer(m.worker, 0);
        answer(m.worker, 0);
        await turn();
        expect(calls).toEqual(["where:0:first", "where:0:first", "where:1:second", "where:1:second"]);
        expect(ends[0].kw.last_job).toBe(2);
        expect(gobj_read_integer_attr(task, "idx_job")).toBe(0);    // a stopped task is at its first job
    });

    test("a method by its name in any case of letters", async () => {
        const m = make();
        gobj_start(task_of(m, [{exec_action: "ACT", exec_result: "Res", name: "a"}]));
        answer(m.worker, 0);
        await turn();
        expect(calls).toEqual(["a:action", "a:result:0"]);
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
    });

    test("a method that throws, is not there, answers no number, or is a function: -1, logged", async () => {
        const cases = [
            {exec_action: "throws", exec_result: "res"},
            {exec_action: "no_such_method", exec_result: "res"},
            {exec_action: "no_number", exec_result: "res"},
            {exec_action: () => CONTINUE_TASK, exec_result: "res"}
        ];
        for(const j of cases) {
            ends = [];
            errors = [];
            const m = make();
            gobj_start(task_of(m, [j]));
            await turn();
            expect(ends.map((e) => e.kw.result)).toEqual([-1]);
            expect(errors.length).toBeGreaterThan(0);
        }
    });

    test("a result that comes inside the action: the task goes on from it", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a", {answer_in_action: true}), job("b")]));
        expect(calls).toEqual(["a:action", "a:result:0", "b:action"]);
        answer(m.worker, 0);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
        expect(errors).toEqual([]);
    });
});

describe("C_TASK and the time of a job", () => {
    test("a job with no result ends the task with -2 and a comment", async () => {
        const m = make();
        const task = task_of(m, [job("a", {timeout: 30})]);
        gobj_start(task);
        await turn(15);
        expect(ends).toEqual([]);
        await turn(60);
        expect(ends.map((e) => e.kw.result)).toEqual([-2]);
        expect(ends[0].kw.output_data.comment).toBe("Task failed by timeout");
    });

    test("the next job has its own time: the time of the job before is cleared", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a", {timeout: 40}), job("b", {timeout: 500})]));
        await turn(20);
        answer(m.worker, 0);
        await turn(60);     // past the time of "a": "b" still waits
        expect(ends).toEqual([]);
        answer(m.worker, 0);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
    });

    test("a job with exec_timeout 0 has no time: it waits for its result, as in C", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a", {timeout: 0})], {timeout: 20}));
        await turn(60);     // past the "timeout" of the task
        expect(ends).toEqual([]);
        answer(m.worker, 0);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
    });

    test("the attr timeout is the time of a job with no exec_timeout", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a")], {timeout: 20}));
        await turn(60);
        expect(ends.map((e) => e.kw.result)).toEqual([-2]);
    });

    test("what the worker says after the end is decided is ignored", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a", {result: STOP_TASK}), job("b")]));
        answer(m.worker, -1);
        answer(m.worker, 0);       // late: the end waits for its turn
        expect(calls).toEqual(["a:action", "a:result:-1"]);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([-1]);
        expect(errors).toEqual([]);
    });
});

describe("C_TASK and a worker that comes and goes", () => {
    test("a worker that is not there: the first job waits for EV_ON_OPEN", async () => {
        const m = make("C_TEST_LINK");
        gobj_start(task_of(m, [job("a")]));
        expect(calls).toEqual([]);
        gobj_write_bool_attr(m.worker, "connected", true);
        gobj_publish_event(m.worker, "EV_ON_OPEN", {});
        expect(calls).toEqual(["a:action"]);
        answer(m.worker, 0);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
    });

    test("'connected' is read through the chain of bottoms of the worker", async () => {
        const m = make();                   // a worker with no attr "connected"
        const link = gobj_create(`link${n}`, "C_TEST_LINK", {}, yuno);
        gobj_set_bottom_gobj(m.worker, link);
        gobj_start(task_of(m, [job("a")]));
        expect(calls).toEqual([]);          // its bottom says not connected
        gobj_write_bool_attr(link, "connected", true);
        gobj_publish_event(m.worker, "EV_ON_OPEN", {});
        expect(calls).toEqual(["a:action"]);
    });

    test("a worker that opens again: the job runs again, with the time left", async () => {
        const m = make("C_TEST_LINK");
        gobj_write_bool_attr(m.worker, "connected", true);
        gobj_start(task_of(m, [job("a", {timeout: 60})]));
        await turn(30);
        gobj_publish_event(m.worker, "EV_ON_CLOSE", {});
        gobj_publish_event(m.worker, "EV_ON_OPEN", {});
        expect(calls).toEqual(["a:action", "a:action"]);
        /*  The time was armed once: 60 ms from the first run  */
        await turn(50);
        expect(ends.map((e) => e.kw.result)).toEqual([-2]);
    });

    test("a worker that stops: a volatile task is destroyed, with no end", async () => {
        const m = make();
        const task = task_of(m, [job("a")], null, true);
        gobj_start(task);
        gobj_publish_event(m.worker, "EV_STOPPED", {});
        await turn();
        expect(ends).toEqual([]);
        expect(gobj_is_destroying(task)).toBe(true);   // destroyed
    });

    test("gobj_jobs and gobj_results by the name of a service", async () => {
        n++;
        const owner = gobj_create_service(`svc_owner${n}`, "C_TEST_OWNER", {}, yuno);
        const worker = gobj_create_service(`svc_worker${n}`, "C_TEST_WORKER", {}, yuno);
        workers.set(owner, worker);
        gobj_start(owner);
        gobj_start(worker);
        const task = gobj_create(`task${n}`, "C_TASK", {
            jobs:           [job("a")],
            gobj_jobs:      `svc_owner${n}`,
            gobj_results:   `svc_worker${n}`,
            subscriber:     owner
        }, owner);
        gobj_start(task);
        answer(worker, 0);
        await turn();
        expect(calls).toEqual(["a:action", "a:result:0"]);
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
    });
});

describe("C_TASK and its owner", () => {
    test("a task that its owner stops publishes no end", async () => {
        const m = make();
        const task = task_of(m, [job("a")]);
        gobj_start(task);
        gobj_stop(task);
        answer(m.worker, 0);       // nobody hears it: the task left the worker
        await turn();
        expect(calls).toEqual(["a:action"]);
        expect(ends).toEqual([]);
    });

    test("a task stopped after its end is decided publishes no end", async () => {
        const m = make();
        const task = task_of(m, [job("a")]);
        gobj_start(task);
        answer(m.worker, 0);
        gobj_stop(task);
        await turn();
        expect(ends).toEqual([]);
    });

    test("the owner can start the task again in EV_END_TASK", async () => {
        const m = make();
        const task = task_of(m, [job("a")]);
        let again = 1;
        on_end = (t) => {
            if(again-- > 0) {
                gobj_start(t);
            }
        };
        gobj_start(task);
        answer(m.worker, 0);
        await turn();
        expect(ends.length).toBe(1);
        expect(gobj_is_running(task)).toBe(true);
        expect(calls).toEqual(["a:action", "a:result:0", "a:action"]);
        answer(m.worker, 0);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0, 0]);
        expect(gobj_is_running(task)).toBe(false);
    });

    test("a task started again drops the end of the run before", async () => {
        const m = make();
        const task = task_of(m, [job("a")]);
        gobj_start(task);
        answer(m.worker, 0);       // the end of run 1 is posted
        gobj_stop(task);
        gobj_start(task);   // run 2
        await turn();
        expect(ends).toEqual([]);
        expect(gobj_is_running(task)).toBe(true);
        answer(m.worker, 0);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
    });

    test("a task started again inside a result stays in its first job", async () => {
        for(const result of [CONTINUE_TASK, STOP_TASK]) {
            calls = [];
            ends = [];
            const m = make();
            const task = task_of(m, [job("a"), job("b", {result: result})]);
            let again = 1;
            on_result = (t) => {
                if(current_job(t).name === "b" && again-- > 0) {
                    gobj_stop(t);
                    gobj_start(t);
                }
            };
            gobj_start(task);
            answer(m.worker, 0);        // a, run 1
            answer(m.worker, 1);        // b, run 1: the owner starts it again
            await turn();
            expect(calls).toEqual(["a:action", "a:result:0", "b:action", "b:result:1", "a:action"]);
            expect(gobj_read_integer_attr(task, "idx_job")).toBe(0);
            expect(gobj_current_state(task)).toBe("ST_IDLE");
            expect(ends).toEqual([]);
            answer(m.worker, 2);        // a, run 2
            answer(m.worker, 3);        // b, run 2
            await turn();
            expect(calls.slice(5)).toEqual(["a:result:2", "b:action", "b:result:3"]);
            expect(ends.map((e) => e.kw.result)).toEqual([result]);
        }
        expect(errors).toEqual([]);
    });

    test("a volatile task is destroyed after its end", async () => {
        const m = make();
        const task = task_of(m, [job("a")], null, true);
        gobj_start(task);
        answer(m.worker, 0);
        await turn();
        expect(ends.map((e) => e.kw.result)).toEqual([0]);
        await turn();
        expect(gobj_is_destroying(task)).toBe(true);   // destroyed
        expect(errors).toEqual([]);
    });

    test("the jobs keep their data in output_data, and the end gives it", async () => {
        const m = make();
        gobj_start(task_of(m, [job("a", {keep: "seen"})]));
        answer(m.worker, 0, {value: 7});
        await turn();
        expect(ends[0].kw.output_data).toEqual({seen: 7});
    });

    test("each task has its own input_data and output_data", async () => {
        const m1 = make();
        const t1 = task_of(m1, [job("a", {keep: "seen"})]);
        const m2 = make();
        const t2 = task_of(m2, [job("b")]);
        gobj_start(t1);
        gobj_start(t2);
        answer(m1.worker, 0, {value: 1});
        expect(gobj_read_attr(t1, "output_data")).toEqual({seen: 1});
        expect(gobj_read_attr(t2, "output_data")).toEqual({});
        expect(gobj_read_attr(t1, "input_data")).not.toBe(gobj_read_attr(t2, "input_data"));
    });
});

describe("C_TASK traces, as in C", () => {
    test("the gclass levels messages and messages2 trace each method and the end", async () => {
        expect(gobj_set_gclass_trace("C_TASK", "messages2", true)).toBe(0);
        const m = make();
        gobj_start(task_of(m, [job("a")]));
        answer(m.worker, 0);
        await turn();
        gobj_set_gclass_trace("C_TASK", "messages2", false);
        expect(traces.some((t) => t.includes("exec ACTION"))).toBe(true);
        expect(traces.some((t) => t.includes("exec RESULT"))).toBe(true);
        expect(errors).toEqual([]);
    });
});

describe("jobs in parallel are several tasks", () => {
    test("two tasks, each with its worker, go at the same time", async () => {
        const m1 = make();
        const t1 = task_of(m1, [job("a1"), job("a2")]);
        const m2 = make();
        const t2 = task_of(m2, [job("b1")]);
        gobj_start(t1);
        gobj_start(t2);
        expect(calls).toEqual(["a1:action", "b1:action"]);
        answer(m2.worker, 0);
        answer(m1.worker, 0);
        expect(calls).toEqual(["a1:action", "b1:action", "b1:result:0", "a1:result:0", "a2:action"]);
        await turn();
        expect(ends.map((e) => e.task)).toEqual([t2]);
        answer(m1.worker, 0);
        await turn();
        expect(ends.map((e) => e.task)).toEqual([t2, t1]);
        expect(ends.map((e) => e.kw.result)).toEqual([0, 0]);
    });
});
