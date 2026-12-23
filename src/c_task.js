/***********************************************************************
 *          c_task.js
 *          Task GClass.
 *
 *          The twin of C_TASK of the C kernel
 *          (kernel/c/root-linux/src/c_task.c): the same attributes, states,
 *          events, trace levels and contract. A task runs a list of jobs,
 *          one after the other:
 *
 *              "jobs": [
 *                  {
 *                      "exec_action":  "<local method of gobj_jobs>",
 *                      "exec_result":  "<local method of gobj_jobs>",
 *                      "exec_timeout": 10000,
 *                      ...             any other key is the job's own data
 *                  },
 *                  ...
 *              ]
 *
 *          The methods are NAMES of local methods of gobj_jobs (the `lmt`
 *          of its gclass), never functions: `jobs` is data, that can be
 *          traced, listed and published, the same in C and in JS. A method
 *          is called as gobj_local_method(gobj_jobs, name, kw, task), and
 *          answers CONTINUE_TASK (0, go on) or STOP_TASK (-1, stop the
 *          task). An answer that is not a number (a method that is not
 *          there answers null) is an ERROR, and stops the task.
 *
 *              - exec_action starts the job: it asks gobj_results for
 *                something. kw is null.
 *              - gobj_results says how the job went with EV_ON_MESSAGE
 *                {result, data}; the task gives that kw to exec_result.
 *              - "exec_timeout", in milliseconds, is the time of the job,
 *                armed when it runs first. Without it, the attr "timeout".
 *                0 is no time: the job waits for its result with no
 *                limit (a job that waits for a person).
 *
 *          The attr "idx_job" is the job that runs, from 0: a method finds
 *          its own job, and the job's own data, with
 *
 *              const jobs = gobj_read_attr(task, "jobs");
 *              const job = jobs[gobj_read_integer_attr(task, "idx_job")];
 *
 *          gobj_jobs and gobj_results are a gobj, or the name of a service.
 *          gobj_results does the jobs; the task subscribes to everything it
 *          publishes, and it becomes the bottom gobj of the task:
 *
 *              EV_ON_OPEN      it is there (again): the task runs the job
 *                              it was at once more, with the time left
 *              EV_ON_CLOSE     it went away: the task waits
 *              EV_ON_MESSAGE   the result of the job
 *              EV_STOPPED      it stopped: a volatile task is destroyed
 *
 *          A task runs its first job at its start when gobj_results is
 *          connected: when its attr "connected" is true, read through the
 *          chain of bottoms, or when no gobj of that chain has one (a
 *          worker in the same process is always there). Otherwise the first
 *          job waits for EV_ON_OPEN. One gobj_results serves ONE task: a
 *          task hears every EV_ON_MESSAGE of it.
 *
 *          "input_data" and "output_data" are of the jobs, to use as they
 *          want: gobj_read_attr(task, "output_data").
 *
 *          The task ends with EV_END_TASK:
 *
 *              {
 *                  "result":       0   every job was done
 *                                  -1  a method stopped the task
 *                                  -2  the task manager: a timeout
 *                  "last_job":     the index of the job where it ended
 *                                  (the number of jobs, when all were done)
 *                  "input_data":   ...
 *                  "output_data":  ...   ("comment" says a timeout)
 *              }
 *
 *          The end does NOT run where it is decided: a timeout is decided
 *          inside the publication of the task's own timer, and a result can
 *          come inside the action of the job. Every end posts EV_FINISH_TASK
 *          to the task and moves to ST_WAIT_STOPPED; the end runs in the
 *          next turn, and what gobj_results says in between is ignored. The
 *          end stops the task BEFORE it publishes EV_END_TASK, and a
 *          volatile task is destroyed on the turn after. A task that its
 *          owner stops publishes no end; one that it starts again drops the
 *          end of the run before (each end names its run), also inside a
 *          result: the new run stays in its first job.
 *
 *          Jobs in parallel are several tasks: one task is one sequence.
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import {
    SDATA,
    SDATA_END,
    data_type_t,
    sdata_flag_t,
    event_flag_t,
    GObj,
    gclass_create,
    gobj_create_pure_child,
    gobj_name,
    gobj_short_name,
    gobj_parent,
    gobj_read_attr,
    gobj_read_bool_attr,
    gobj_read_integer_attr,
    gobj_read_pointer_attr,
    gobj_write_integer_attr,
    gobj_has_bottom_attr,
    gobj_set_bottom_gobj,
    gobj_find_service,
    gobj_subscribe_event,
    gobj_unsubscribe_event,
    gobj_is_pure_child,
    gobj_is_running,
    gobj_is_volatil,
    gobj_is_destroying,
    gobj_change_state,
    gobj_current_state,
    gobj_local_method,
    gobj_post_event,
    gobj_publish_event,
    gobj_stop,
    gobj_destroy,
    gobj_trace_level,
} from "./gobj.js";

import {
    log_error,
    trace_msg,
    trace_json,
} from "./helpers.js";

import {
    set_timeout,
    clear_timeout,
} from "./c_timer.js";

/***************************************************************
 *              Constants
 ***************************************************************/
const GCLASS_NAME = "C_TASK";

const CONTINUE_TASK = 0;
const STOP_TASK = -1;

/***************************************************************
 *              Data
 ***************************************************************/
const attrs_table = [
SDATA(data_type_t.DTP_JSON,     "jobs",         sdata_flag_t.SDF_RD,    null,   "Jobs: [{exec_action, exec_result, exec_timeout, ...}], the methods named as local methods of gobj_jobs"),
SDATA(data_type_t.DTP_JSON,     "input_data",   sdata_flag_t.SDF_RD,    "{}",   "Input Jobs Data. Use as you want. Available in exec_action() and exec_result() action methods."),
SDATA(data_type_t.DTP_JSON,     "output_data",  sdata_flag_t.SDF_RD,    "{}",   "Output Jobs Data. Use as you want. Available in exec_action() and exec_result() action methods."),
SDATA(data_type_t.DTP_POINTER,  "gobj_jobs",    sdata_flag_t.SDF_RD,    null,   "GObj defining the jobs (their local methods): a gobj or the name of a service"),
SDATA(data_type_t.DTP_POINTER,  "gobj_results", sdata_flag_t.SDF_RD,    null,   "GObj executing the jobs: a gobj or the name of a service"),
SDATA(data_type_t.DTP_INTEGER,  "timeout",      sdata_flag_t.SDF_WR,    10000,  "Action Timeout: milliseconds of a job with no exec_timeout"),
SDATA(data_type_t.DTP_INTEGER,  "idx_job",      sdata_flag_t.SDF_RD|sdata_flag_t.SDF_STATS, 0, "The job that runs, from 0: its methods read jobs[idx_job]. EV_END_TASK says where the task ended (last_job)"),
SDATA(data_type_t.DTP_POINTER,  "user_data",    0,                      null,   "user data"),
SDATA(data_type_t.DTP_POINTER,  "user_data2",   0,                      null,   "more user data"),
SDATA(data_type_t.DTP_POINTER,  "subscriber",   0,                      null,   "subscriber of output-events. Not a child gobj."),
SDATA_END()
];

/*---------------------------------------------*
 *      GClass trace levels
 *  HACK strict ascendant value!
 *  required paired correlative strings
 *  in s_user_trace_level
 *---------------------------------------------*/
const TRACE_MESSAGES  = 0x0001;
const TRACE_MESSAGES2 = 0x0002;
const s_user_trace_level = [
    ["messages",        "Trace messages"],
    ["messages2",       "Trace messages with data"],
];

/*
 *  A field named like an attribute is written by the framework on every
 *  write of that attribute.
 */
let PRIVATE_DATA = {
    timer:          null,
    timeout:        0,
    jobs:           null,
    idx_job:        0,
    gobj_jobs:      null,
    gobj_results:   null,
    run:            0,      // each start begins a run; a posted end names its own
    armed_job:      -1      // the job whose exec_timeout runs in this run, -1: none yet
};

let __gclass__ = null;




                    /******************************
                     *      Framework Methods
                     ******************************/




/***************************************************************
 *          Framework Method: Create
 ***************************************************************/
function mt_create(gobj)
{
    let priv = gobj.priv;

    priv.timer = gobj_create_pure_child(gobj_name(gobj), "C_TIMER", {}, gobj);

    /*
     *  SERVICE subscription model
     */
    let subscriber = gobj_read_pointer_attr(gobj, "subscriber");
    if(subscriber) {
        gobj_subscribe_event(gobj, null, {}, subscriber);
    } else if(gobj_is_pure_child(gobj)) {
        subscriber = gobj_parent(gobj);
        gobj_subscribe_event(gobj, null, {}, subscriber);
    }

    priv.gobj_results = resolve_gobj(gobj, "gobj_results");
    priv.gobj_jobs = resolve_gobj(gobj, "gobj_jobs");

    priv.timeout = gobj_read_integer_attr(gobj, "timeout");
    const jobs = gobj_read_attr(gobj, "jobs");
    if(Array.isArray(jobs)) {
        priv.jobs = jobs;
    } else {
        if(jobs !== null) {
            log_error(`${gobj_short_name(gobj)}: jobs must be a list`);
        }
        priv.jobs = [];
    }

    if(priv.gobj_results) {
        gobj_set_bottom_gobj(gobj, priv.gobj_results);
    }
}

/***************************************************************
 *          Framework Method: Start
 ***************************************************************/
function mt_start(gobj)
{
    let priv = gobj.priv;

    if(priv.gobj_results) {
        gobj_subscribe_event(priv.gobj_results, null, {}, gobj);
    }

    gobj_change_state(gobj, "ST_IDLE");     // a task that ended is left in ST_WAIT_STOPPED
    priv.run++;
    set_idx_job(gobj, 0);
    priv.armed_job = -1;
    if(results_connected(gobj)) {
        execute_action(gobj);
    }
    return 0;
}

/***************************************************************
 *          Framework Method: Stop
 ***************************************************************/
function mt_stop(gobj)
{
    let priv = gobj.priv;

    set_idx_job(gobj, 0);
    if(priv.gobj_results && !gobj_is_destroying(priv.gobj_results)) {
        gobj_unsubscribe_event(priv.gobj_results, null, {}, gobj);
    }
    clear_timeout(priv.timer);
    return 0;
}

/***************************************************************
 *          Framework Method: Destroy
 ***************************************************************/
function mt_destroy(gobj)
{
}




                    /***************************
                     *      Local Methods
                     ***************************/




/***************************************************************
 *  gobj_jobs and gobj_results: a gobj, or the name of a service
 ***************************************************************/
function resolve_gobj(gobj, attr)
{
    const value = gobj_read_pointer_attr(gobj, attr);
    if(value instanceof GObj) {
        return value;
    }
    if(typeof value === "string" && value) {
        return gobj_find_service(value, true);  // null, logged, when it is not there
    }
    log_error(`${gobj_short_name(gobj)}: ${attr} must be a gobj or the name of a service`);
    return null;
}

/***************************************************************
 *  The job that runs: the attr, read by the methods, and its field
 ***************************************************************/
function set_idx_job(gobj, idx_job)
{
    gobj_write_integer_attr(gobj, "idx_job", idx_job);
}

/***************************************************************
 *  Is gobj_results there? Its attr "connected", read through the
 *  chain of bottoms; with no such attr in the chain, it always is
 ***************************************************************/
function results_connected(gobj)
{
    if(!gobj_has_bottom_attr(gobj, "connected")) {
        return true;
    }
    return !!gobj_read_bool_attr(gobj, "connected");
}

/***************************************************************
 *  Call a method of the job that runs. It answers a number: < 0 stops.
 ***************************************************************/
function call_method(gobj, key, kw)
{
    let priv = gobj.priv;

    const job = priv.jobs[priv.idx_job];
    const lmethod = job && typeof job === "object" ? job[key] : undefined;
    if(typeof lmethod !== "string" || !lmethod) {
        log_error(`${gobj_short_name(gobj)}: job ${priv.idx_job}: ${key} must be the name of a local method of gobj_jobs`);
        return STOP_TASK;
    }

    let ret;
    try {
        ret = gobj_local_method(priv.gobj_jobs, lmethod, kw, gobj);
    } catch(e) {
        log_error(`${gobj_short_name(gobj)}: job ${priv.idx_job}: method '${lmethod}' threw: ${e}`);
        return STOP_TASK;
    }
    if(typeof ret !== "number") {
        log_error(`${gobj_short_name(gobj)}: job ${priv.idx_job}: method '${lmethod}' answered no number (CONTINUE_TASK or STOP_TASK)`);
        return STOP_TASK;
    }
    return ret < 0 ? STOP_TASK : CONTINUE_TASK;
}

/***************************************************************
 *  Trace a call of a method, as C does
 ***************************************************************/
function trace_call(gobj, what, lmethod, ret)
{
    let priv = gobj.priv;

    const level = gobj_trace_level(gobj);
    if(!(level & (TRACE_MESSAGES|TRACE_MESSAGES2))) {
        return;
    }
    const mark = ret === undefined ? "⏩" : "⏪";
    const status = ret === undefined ? "" : (ret < 0 ? " 🔴 ERROR" : " 🔵 OK");
    const msg = `💎💎Task ${mark} exec ${what} ${gobj_name(gobj)}(${priv.idx_job} '${lmethod}')${status}`;
    if(ret !== undefined && (level & TRACE_MESSAGES2)) {
        trace_json({
            input_data:     gobj_read_attr(gobj, "input_data"),
            output_data:    gobj_read_attr(gobj, "output_data")
        }, msg);
    } else {
        trace_msg(msg);
    }
}

/***************************************************************
 *  The end, done: stopped (and a volatile one its destroy posted)
 *  BEFORE the end is published, so what a subscriber does with the
 *  task there stands
 ***************************************************************/
function stop_task(gobj, result)
{
    let priv = gobj.priv;

    const kw_task = {
        result:         result,
        last_job:       priv.idx_job,
        input_data:     gobj_read_attr(gobj, "input_data"),
        output_data:    gobj_read_attr(gobj, "output_data")
    };

    const level = gobj_trace_level(gobj);
    if(level & (TRACE_MESSAGES|TRACE_MESSAGES2)) {
        const how = result === -2 ? "⏳ ERROR" : (result < 0 ? "🔴 ERROR" : "🔵 OK");
        const msg = `💎💎Task END ⏫⏫ ${how}, gobj ${gobj_name(gobj)}`;
        if(level & TRACE_MESSAGES2) {
            trace_json(kw_task, msg);
        } else {
            trace_msg(msg);
        }
    }

    if(gobj_is_running(gobj)) {
        gobj_stop(gobj);
    }
    if(gobj_is_volatil(gobj)) {
        if(gobj_post_event(gobj, "EV_FINISH_TASK", {result: result, run: priv.run}, gobj) < 0) {
            /*  Error already logged: the task stays, its owner destroys it with its own  */
        }
    }

    gobj_publish_event(gobj, "EV_END_TASK", kw_task);
    return 0;
}

/***************************************************************
 *  Decide the end of the task: it runs in the next turn
 *  (ac_finish_task), never inside the dispatch that decides it
 ***************************************************************/
function end_task(gobj, result)
{
    let priv = gobj.priv;

    if(gobj_post_event(gobj, "EV_FINISH_TASK", {result: result, run: priv.run}, gobj) < 0) {
        /*  Error already logged: an end in place is better than no end at all  */
        return stop_task(gobj, result);
    }
    gobj_change_state(gobj, "ST_WAIT_STOPPED");
    return 0;
}

/***************************************************************
 *  Run the action of the job the task is at
 ***************************************************************/
function execute_action(gobj)
{
    let priv = gobj.priv;

    if(priv.idx_job >= priv.jobs.length) {
        end_task(gobj, 0);
        return 0;
    }
    const job = priv.jobs[priv.idx_job];
    const exec_timeout = job && Number.isInteger(job.exec_timeout) ? job.exec_timeout : priv.timeout;
    const lmethod = job ? job.exec_action : undefined;

    trace_call(gobj, "ACTION", lmethod);

    const idx_job = priv.idx_job;
    const run = priv.run;
    const ret = call_method(gobj, "exec_action", null);

    trace_call(gobj, "ACTION", lmethod, ret);

    if(priv.run !== run || priv.idx_job !== idx_job || gobj_current_state(gobj) !== "ST_IDLE" ||
            !gobj_is_running(gobj)) {
        /*  The result came inside the action (or its owner stopped the
         *  task there): the task went on without this call  */
        return 0;
    }

    if(ret < 0) {
        end_task(gobj, -1);
    } else if(priv.armed_job !== priv.idx_job) {
        /*  A job run again (EV_ON_OPEN) keeps its time: a connection
         *  that breaks sooner would keep the task for ever  */
        priv.armed_job = priv.idx_job;
        set_timeout(priv.timer, exec_timeout);
    }
    return 0;
}




                    /***************************
                     *      Actions
                     ***************************/




/***************************************************************
 *  gobj_results is there (again): the job once more
 ***************************************************************/
function ac_on_open(gobj, event, kw, src)
{
    execute_action(gobj);
    return 0;
}

/***************************************************************
 *  gobj_results went away: the task waits (its time goes on)
 ***************************************************************/
function ac_on_close(gobj, event, kw, src)
{
    return 0;
}

/***************************************************************
 *  The result of the job
 ***************************************************************/
function ac_on_message(gobj, event, kw, src)
{
    let priv = gobj.priv;

    if(priv.idx_job >= priv.jobs.length) {
        /*  A task with no job to run (it waited for EV_ON_OPEN with no
         *  jobs): nothing waits for this result  */
        if(gobj_trace_level(gobj) & (TRACE_MESSAGES|TRACE_MESSAGES2)) {
            trace_msg(`💎💎Task ⏳ ${event} with no job, ignored, gobj ${gobj_name(gobj)}`);
        }
        return 0;
    }

    const job = priv.jobs[priv.idx_job];
    const lmethod = job ? job.exec_result : undefined;

    trace_call(gobj, "RESULT", lmethod);

    const run = priv.run;
    const ret = call_method(gobj, "exec_result", kw);

    trace_call(gobj, "RESULT", lmethod, ret);

    if(!gobj_is_running(gobj) || priv.run !== run) {
        /*  Stopped inside its result (its owner stopped it in what the
         *  result published), and perhaps started again: the run of this
         *  result is over, no next job  */
        return 0;
    }
    if(ret < 0) {
        end_task(gobj, -1);
    } else {
        set_idx_job(gobj, priv.idx_job + 1);
        clear_timeout(priv.timer);
        execute_action(gobj);
    }
    return 0;
}

/***************************************************************
 *  gobj_results stopped: a volatile task is destroyed, as in C
 ***************************************************************/
function ac_stopped(gobj, event, kw, src)
{
    if(gobj_is_volatil(gobj)) {
        gobj_destroy(gobj);
    }
    return 0;
}

/***************************************************************
 *  The time of the job is over. It comes inside the publication
 *  of the task's own timer: the end runs in the next turn
 ***************************************************************/
function ac_timeout(gobj, event, kw, src)
{
    const output_data = gobj_read_attr(gobj, "output_data");
    if(output_data && typeof output_data === "object") {
        output_data.comment = "Task failed by timeout";
    }
    end_task(gobj, -2);     // -2 WARNING about incomplete task
    return 0;
}

/***************************************************************
 *  The end of the task, in its own turn. Its owner may have acted
 *  while it waited: started the task again (this end is of the run
 *  before, and it is dropped), or stopped it (it hears no end; a
 *  volatile task is destroyed all the same)
 ***************************************************************/
function ac_finish_task(gobj, event, kw, src)
{
    let priv = gobj.priv;

    const result = kw && Number.isInteger(kw.result) ? kw.result : -2;
    const run = kw ? kw.run : 0;

    if(run !== priv.run) {
        if(gobj_trace_level(gobj) & (TRACE_MESSAGES|TRACE_MESSAGES2)) {
            trace_msg(`💎💎Task ⏳ end of a run before a restart, ignored, gobj ${gobj_name(gobj)}`);
        }
        return 0;
    }

    if(!gobj_is_running(gobj)) {
        if(gobj_trace_level(gobj) & (TRACE_MESSAGES|TRACE_MESSAGES2)) {
            trace_msg(`💎💎Task ⏳ stopped: by its owner before its end, or its end already published, gobj ${gobj_name(gobj)}`);
        }
        if(gobj_is_volatil(gobj)) {
            gobj_destroy(gobj);
        }
        return 0;
    }

    stop_task(gobj, result);
    return 0;
}

/***************************************************************
 *  The end of the task waits for its turn: what gobj_results says
 *  now is about a job that is over
 ***************************************************************/
function ac_late_event(gobj, event, kw, src)
{
    if(gobj_trace_level(gobj) & (TRACE_MESSAGES|TRACE_MESSAGES2)) {
        trace_msg(`💎💎Task ⏳ ${event} after its end, ignored, gobj ${gobj_name(gobj)}`);
    }
    return 0;
}

/***************************************************************
 *              FSM
 ***************************************************************/
/*---------------------------------------------*
 *          Global methods table
 *---------------------------------------------*/
const gmt = {
    mt_create:  mt_create,
    mt_start:   mt_start,
    mt_stop:    mt_stop,
    mt_destroy: mt_destroy
};

/***************************************************************
 *          Create the GClass
 ***************************************************************/
function create_gclass(gclass_name)
{
    if(__gclass__) {
        log_error(`GClass ALREADY created: ${gclass_name}`);
        return -1;
    }

    /*---------------------------------------------*
     *          States
     *---------------------------------------------*/
    const states = [
        ["ST_IDLE", [
            ["EV_ON_MESSAGE",           ac_on_message,          null],
            ["EV_ON_OPEN",              ac_on_open,             null],
            ["EV_ON_CLOSE",             ac_on_close,            null],
            ["EV_TIMEOUT",              ac_timeout,             null],
            ["EV_STOPPED",              ac_stopped,             null],
            ["EV_FINISH_TASK",          ac_finish_task,         null]   // only the end of a run before a restart
        ]],
        ["ST_WAIT_STOPPED", [
            ["EV_FINISH_TASK",          ac_finish_task,         null],
            ["EV_ON_MESSAGE",           ac_late_event,          null],
            ["EV_ON_OPEN",              ac_late_event,          null],
            ["EV_ON_CLOSE",             ac_late_event,          null],
            ["EV_TIMEOUT",              ac_late_event,          null],
            ["EV_STOPPED",              ac_late_event,          null]
        ]]
    ];

    /*---------------------------------------------*
     *          Events
     *---------------------------------------------*/
    const event_types = [
        ["EV_END_TASK",             event_flag_t.EVF_OUTPUT_EVENT],

        ["EV_ON_MESSAGE",           0],
        ["EV_ON_OPEN",              0],
        ["EV_ON_CLOSE",             0],
        ["EV_TIMEOUT",              0],
        ["EV_STOPPED",              0],
        ["EV_FINISH_TASK",          0]      // private: posted to itself, the end of the task
    ];

    __gclass__ = gclass_create(
        gclass_name,
        event_types,
        states,
        gmt,
        0,  // lmt,
        attrs_table,
        PRIVATE_DATA,
        0,  // authz_table,
        0,  // command_table,
        s_user_trace_level,
        0   // gclass_flag
    );

    if(!__gclass__) {
        return -1;
    }

    return 0;
}

/***************************************************************
 *          Register GClass
 ***************************************************************/
function register_c_task()
{
    return create_gclass(GCLASS_NAME);
}

export { register_c_task, CONTINUE_TASK, STOP_TASK };
