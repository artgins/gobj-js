/*********************************************************************************
 *  Objects with a simple Finite State Machine.
 *
 *      Licence: MIT (http://www.opensource.org/licenses/mit-license)
 *      Copyright (c) 2014,2024 Niyamaka.
 *      Copyright (c) 2025-2026, ArtGins.
 *********************************************************************************/
/* jshint bitwise: false */

import {
    kw_flag_t,
    is_string,
    is_object,
    is_array,
    is_number,
    log_error,
    log_warning,
    empty_string,
    empty_json,
    json_deep_copy,
    json_object_update,
    json_object_get,
    json_object_del,
    json_object_set,
    json_object_set_new,
    index_in_list,
    json_array_size,
    strcasecmp,
    kw_get_dict,
    kw_get_bool,
    kw_match_simple,
    kw_get_int,
    json_array_append,
    kw_get_dict_value,
    trace_json,
    trace_json_masked,
    mask_secrets_inline,
    json_array_remove,
    kw_get_str,
    kw_has_key,
    kw_pop,
    kw_get_pointer,
    json_object_size,
    log_debug,
    json_array_append_new,
    parseBoolean,
    is_gobj,
    json_size,
    json_is_identical,
    get_function_name,
} from "./helpers.js";

import {sprintf} from "./sprintf.js";
import {build_command_response} from "./command_parser.js";
import {build_stats_response} from "./stats_parser.js";

/**************************************************************************
 *        Constants
 **************************************************************************/
let YUNETA_VERSION = "7.0.0a";

/**************************************************************************
 *        Private data
 **************************************************************************/
let __jn_global_settings__ =  null;
let __global_load_persistent_attrs_fn__ = null;
let __global_save_persistent_attrs_fn__ = null;
let __global_remove_persistent_attrs_fn__ = null;
let __global_list_persistent_attrs_fn__ = null;
let __global_command_parser_fn__ = null;
let __global_stats_parser_fn__ = null;

/*
 *  System (gobj) output events
 */
let dl_global_event_types = [];

let _gclass_register = Object.create(null);
let _event_type_index = null;   // event types by their name in lower case (event_type_index)
let __jn_services__ = Object.create(null);    // no prototype: a service named "constructor" is a name like any other

let __yuno__ = null;
let __default_service__ = null;
let __inside__ = 0;

/*
 *  Code running on a gobj: an action of it (gobj_send_event), a publication
 *  of it delivering to its subscribers (gobj_publish_event), one of its
 *  framework methods (mt_start, mt_stop, mt_play, mt_pause); or a call that
 *  only watches whether a gobj survives what it calls (the walks of
 *  gobj_start_tree() / gobj_stop_tree()). Chained innermost first, the same
 *  frames as the C kernel's (gobj.c, 7.26.10).
 *
 *  gobj_destroy() asks them first who is running, and then marks those of
 *  what it destroys: a gobj destroyed under code that is still running on it
 *  -- a publication of its tree, an outer action of it -- is an ERROR, as it
 *  is in C (check_destroy_under_running_code()). That code goes on when the
 *  inner dispatch returns, on a gobj that is gone.
 */
const frame_kind_t = Object.freeze({
    FRAME_ACTION:       0,  // event: the event of the action
    FRAME_PUBLICATION:  1,  // event: the event published
    FRAME_METHOD:       2,  // event: the name of the framework method
    FRAME_WATCH:        3,  // event: what is called; no gclass code of its own
});
let __dispatch_top__ = null;    // innermost dispatch in progress

/*
 *  The mark of a subscription already removed. A publication in progress
 *  walks a copy of the list, and it must not deliver to one that an earlier
 *  subscriber removed. A symbol: no dump and no walk of the keys shows it.
 */
const SUBS_REMOVED = Symbol("subs_removed");

/**************************************************************************
 *              SData - Structured Data
 **************************************************************************/
const data_type_t = Object.freeze({
    DTP_STRING:  1,
    DTP_BOOLEAN: 2,
    DTP_INTEGER: 3,
    DTP_REAL:    4,
    DTP_LIST:    5,
    DTP_DICT:    6,
    DTP_JSON:    7,
    DTP_POINTER: 8
});

// Macros as functions
const DTP_IS_STRING  = (type) => type === data_type_t.DTP_STRING;
const DTP_IS_BOOLEAN = (type) => type === data_type_t.DTP_BOOLEAN;
const DTP_IS_INTEGER = (type) => type === data_type_t.DTP_INTEGER;
const DTP_IS_REAL    = (type) => type === data_type_t.DTP_REAL;
const DTP_IS_LIST    = (type) => type === data_type_t.DTP_LIST;
const DTP_IS_DICT    = (type) => type === data_type_t.DTP_DICT;
const DTP_IS_JSON    = (type) => type === data_type_t.DTP_JSON;
const DTP_IS_POINTER = (type) => type === data_type_t.DTP_POINTER;
const DTP_IS_SCHEMA  = (type) => type === DTP_SCHEMA;
const DTP_SCHEMA     = data_type_t.DTP_POINTER;
const DTP_IS_NUMBER  = (type) => DTP_IS_INTEGER(type) || DTP_IS_REAL(type) || DTP_IS_BOOLEAN(type);

const sdata_flag_t = Object.freeze({
    SDF_NOTACCESS:  0x00000001,
    SDF_RD:         0x00000002,
    SDF_WR:         0x00000004,
    SDF_REQUIRED:   0x00000008,
    SDF_PERSIST:    0x00000010,
    SDF_VOLATIL:    0x00000020,
    SDF_RESOURCE:   0x00000040,
    SDF_PKEY:       0x00000080,
    SDF_DEPRECATED: 0x00000100,
    SDF_FUTURE2:    0x00000200,
    SDF_WILD_CMD:   0x00000400,
    SDF_STATS:      0x00000800,
    SDF_FKEY:       0x00001000,
    SDF_RSTATS:     0x00002000,
    SDF_PSTATS:     0x00004000,
    SDF_AUTHZ_R:    0x00008000,
    SDF_AUTHZ_W:    0x00010000,
    SDF_AUTHZ_X:    0x00020000,
    SDF_AUTHZ_P:    0x00040000,
    SDF_AUTHZ_S:    0x00080000,
    SDF_AUTHZ_RS:   0x00100000,
    SDF_SECRET:     0x00200000      // a secret: read and saved as usual, never SHOWN (as in C)
});

const SDF_PUBLIC_ATTR = sdata_flag_t.SDF_RD | sdata_flag_t.SDF_WR | sdata_flag_t.SDF_STATS |
                        sdata_flag_t.SDF_PERSIST | sdata_flag_t.SDF_VOLATIL |
                        sdata_flag_t.SDF_RSTATS | sdata_flag_t.SDF_PSTATS;
const ATTR_WRITABLE   = sdata_flag_t.SDF_WR | sdata_flag_t.SDF_PERSIST;
const ATTR_READABLE   = SDF_PUBLIC_ATTR;

class SDataDesc {
    constructor(type, name, flag = 0, default_value = null, description = "",
                alias = null, header = null, fillspace = 0, json_fn = null, schema = null, authpth = null) {
        this.type         = type;
        this.name         = name;
        this.alias        = alias;
        this.flag         = flag;
        this.default_value= default_value;
        this.header       = header;
        this.fillspace    = fillspace;
        this.description  = description;
        this.json_fn      = json_fn;
        this.schema       = schema;
        this.authpth      = authpth;
    }
}

const SDATA_END   = () => new SDataDesc(0, null);
const SDATA       = (type, name, flag, default_value, description) => new SDataDesc(type, name, flag, default_value, description);
const SDATACM     = (type, name, alias, items, json_fn, description) => new SDataDesc(type, name, 0, null, description, alias, null, 0, json_fn, items, null);
const SDATACM2    = (type, name, flag, alias, items, json_fn, description) => new SDataDesc(type, name, flag, null, description, alias, null, 0, json_fn, items, null);
const SDATAPM     = (type, name, flag, default_value, description) => new SDataDesc(type, name, flag, default_value, description);
const SDATAAUTHZ  = (type, name, flag, alias, items, description) => new SDataDesc(type, name, flag, null, description, alias, null, 0, null, items, null);
const SDATAPM0    = (type, name, flag, authpth, description) => new SDataDesc(type, name, flag, null, description, null, null, 0, null, null, authpth);
const SDATADF     = (type, name, flag, header, fillspace, description) => new SDataDesc(type, name, flag, null, description, null, header, fillspace);

/***************************************************************
 *              Structures
 ***************************************************************/
class GClass {
    constructor(
        gclass_name,
        gmt,
        lmt,
        attrs_table,
        priv,
        authz_table,
        command_table,
        s_user_trace_level,
        gclass_flag
    ) {
        this.gclass_name = gclass_name;
        this.dl_states = [];  // FSM list states and their ev/action/next
        this.dl_events = [];  // FSM list of events (gobj_event_t, event_flag_t)
        this.gmt = gmt;        // Global methods
        this.lmt = lmt;

        this.attrs_table = attrs_table;
        this.priv = priv;
        this.authz_table = authz_table; // acl
        this.command_table = command_table; // if it exits then mt_command is not used.

        this.s_user_trace_level = s_user_trace_level;
        this.gclass_flag = Number(gclass_flag) || 0;

        this.instances = 0;              // instances of this gclass
        this.trace_level = 0;
        this.no_trace_level = 0;
        this.jn_trace_filter = null;
        this.fsm_checked = false;
    }
}

class GObj {
    constructor(gobj_name, gclass, kw, parent, gobj_flag) {
        this.__refs__ = 0;
        this.gclass = gclass;
        this.parent = null;     // assign in _add_child()
        this.dl_children = [];
        this.dl_subscriptions = []; // subscriptions of this gobj to events of others gobj.
        this.dl_subscribings = [];  // subscribed events
        this.current_state = gclass.dl_states[0];
        this.last_state = null;
        this.obflag = 0;
        this.gobj_flag = Number(gobj_flag) || 0;

        // Data allocated
        this.gobj_name = gobj_name;
        this.jn_attrs =  null;
        this.jn_stats = {};
        this.jn_user_data = {};
        this.full_name = null;
        this.short_name = null;
        this.priv = json_deep_copy(gclass.priv);

        this.running = false;       // set by gobj_start/gobj_stop
        this.playing = false;       // set by gobj_play/gobj_pause
        this.disabled = false;      // set by gobj_enable/gobj_disable
        this.bottom_gobj = null;

        this.trace_level = 0;
        this.no_trace_level = 0;
    }
}

/*
 *  gclass_flag_t
 *  Features of the gclass
 *
    // Example usage:

    let flags = gclass_flag_t.gcflag_manual_start | gclass_flag_t.gcflag_singleton;

    if (flags & gclass_flag_t.gcflag_manual_start) {
        console.log("Manual start flag is set");
    }

 */

const gclass_flag_t = Object.freeze({
    gcflag_manual_start:             0x0001,   // gobj_start_tree() doesn't start automatically
    gcflag_no_check_output_events:   0x0002,   // When publishing, don't check events in output_event_list
    gcflag_ignore_unknown_attrs:     0x0004,   // When creating a gobj, ignore non-existing attrs
    gcflag_required_start_to_play:   0x0008,   // Don't play if start wasn't done
    gcflag_singleton:                0x0010,   // Can only have one instance
});

/*
 *  gobj_flag_t
 *  Features of the gobj
 *
    // Example usage:

    let gobj_flag = gobj_flag_t.gobj_flag_yuno | gobj_flag_t.gobj_flag_service;

    // Check if a flag is set

    if (gobj_flag & gobj_flag_t.gobj_flag_service) {
        console.log("Service flag is set");
    }

    // Convert to array of names for debugging

    function print_gobj_flags(flagValue) {
        return Object.keys(gobj_flag_t).filter(key => flagValue & gobj_flag_t[key]);
    }

 */
const gobj_flag_t = Object.freeze({
    gobj_flag_yuno:            0x0001,
    gobj_flag_default_service: 0x0002,
    gobj_flag_service:         0x0004,  // Interface (events, attrs, commands, stats)
    gobj_flag_volatil:         0x0008,
    gobj_flag_pure_child:      0x0010,  // Pure child sends events directly to parent
    gobj_flag_autostart:       0x0020,  // Set by gobj_create_tree0 too
    gobj_flag_autoplay:        0x0040,  // Set by gobj_create_tree0 too
});

/*
 *  obflag_t
 *  Features realtime of the gobj
 */
const obflag_t = Object.freeze({
    obflag_destroying:  0x0001,
    obflag_destroyed:   0x0002,
    obflag_created:     0x0004,
});

const event_flag_t = Object.freeze({
    EVF_NO_WARN_SUBS    : 0x0001,   // Don't warn of "Publish event WITHOUT subscribers"
    EVF_OUTPUT_EVENT    : 0x0002,   // Output Event
    EVF_SYSTEM_EVENT    : 0x0004,   // System Event
    EVF_PUBLIC_EVENT    : 0x0008,   // You should document a public event, it's the API
});

const walk_type_t = Object.freeze({
    /*
     * One must be selected
     */
    WALK_TOP2BOTTOM : 0x0001,
    WALK_BOTTOM2TOP : 0x0002,
    WALK_BYLEVEL    : 0x0004,

    /*
     * One must be selected when WALK_BYLEVEL is selected.
     */
    WALK_FIRST2LAST : 0x0010,
    WALK_LAST2FIRST : 0x0020,
});


/*---------------------------*
 *          FSM
 *---------------------------*/
class Event_Action { // C event_action_t
    constructor(event_name, action, next_state) {
        this.event_name = event_name;
        this.action = action;
        this.next_state = next_state;
    }
}

class State { // C state_t
    constructor(state_name) {
        this.state_name = state_name;
        this.dl_actions = [];
    }
}

class Event_Type { // C event_type_t
    constructor(event_name, event_flag) {
        this.event_name = event_name;
        this.event_flag = Number(event_flag) || 0;
    }
}

/*
 *  Indent a trace line by its nesting depth, the same as the C kernel's
 *  tab() (gobj.c): FOUR spaces per level of `__inside__`, and never zero
 *  — it writes bf[0] before the loop, so even at depth 0 a line starts
 *  one space in. This was `2n - 1` here, one short at every level, so a
 *  trace read side by side with a node's did not line up. (Two spaces
 *  until SDK 7.28.8; four, as everywhere a shape is shown as indentation.)
 */
function tab()
{
    return ' '.repeat(Math.max(1, __inside__ * 4));
}

/*  Machine (automata) trace format, mirroring the C kernel:
 *      0 = legacy   ("🔄 mach(gclass^name), st: STATE, ev: EVENT, ac: …, from(…)"
 *                    + a "🔀🔀 new st(…)" line + a "<- mach(…) ret: N" line —
 *                    THREE lines for one transition)
 *      1 = simpler  ("🔄 EVENT dst STATE from src") — one line per transition,
 *                    no return line and no state-change line.
 *
 *  DEFAULT 1, which is the C kernel's default (`trace_machine_format` in
 *  gobj.c: "0 legacy, 1 simpler, 2 full"). The JS port shipped 0 and so read
 *  three lines a transition where a node read one — the same trace, three
 *  times the wall, and the two sides did not look alike. */
let __trace_machine_format__ = 1;

function gobj_set_trace_machine_format(format)
{
    __trace_machine_format__ = (Number(format) === 1) ? 1 : 0;
}

function gobj_trace_machine_format()
{
    return __trace_machine_format__;
}

/************************************************************
 *
 ************************************************************/
function trace_machine(msg)
{
    if(is_object(msg)) {
        msg = JSON.stringify(msg);
    }
    log_debug(tab() + String(msg));
}


/***************************************************************
 *      Trace levels
 *
 *  The SAME names and the SAME bits as the C kernel (gobj.h's
 *  enum + gobj.c's s_global_trace_level), so a level means one
 *  thing across the two implementations and a habit learned on
 *  one side transfers to the other. The levels that only exist
 *  on a node (fs, liburing, gbuffers) keep their bit anyway:
 *  dropping them would shift every bit above and break exactly
 *  that alignment.
 *
 *  16 higher bits are global, 16 lower bits are per-gclass user
 *  levels (`s_user_trace_level` in gclass_create).
 ***************************************************************/
const trace_level_t = Object.freeze({
    TRACE_MACHINE:          0x00010000,
    TRACE_CREATE_DELETE:    0x00020000,
    TRACE_CREATE_DELETE2:   0x00040000,
    TRACE_SUBSCRIPTIONS:    0x00080000,
    TRACE_START_STOP:       0x00100000,
    TRACE_EV_KW:            0x00200000,
    TRACE_AUTHZS:           0x00400000,
    TRACE_STATES:           0x00800000,
    TRACE_GBUFFERS:         0x01000000,
    TRACE_TIMER:            0x02000000,
    TRACE_FS:               0x04000000,
    TRACE_URING:            0x08000000,
    TRACE_TIMER_PERIODIC:   0x10000000,
    TRACE_URING_TIME:       0x20000000,
    TRACE_COMMANDS:         0x40000000
});

const TRACE_USER_LEVEL    = 0x0000FFFF;
const TRACE_GLOBAL_LEVEL1 = 0x0FFF0000;

/*  Name → bit, in the C table's order. */
const s_global_trace_level = [
    ["machine",         trace_level_t.TRACE_MACHINE,        "Trace machine"],
    ["create_delete",   trace_level_t.TRACE_CREATE_DELETE,  "Trace create/delete of gobjs"],
    ["create_delete2",  trace_level_t.TRACE_CREATE_DELETE2, "Trace create/delete of gobjs level 2: with kw"],
    ["subscriptions",   trace_level_t.TRACE_SUBSCRIPTIONS,  "Trace subscriptions of gobjs"],
    ["start_stop",      trace_level_t.TRACE_START_STOP,     "Trace start/stop of gobjs"],
    ["ev_kw",           trace_level_t.TRACE_EV_KW,          "Trace event keywords"],
    ["authzs",          trace_level_t.TRACE_AUTHZS,         "Trace authorizations"],
    ["states",          trace_level_t.TRACE_STATES,         "Trace change of states"],
    ["gbuffers",        trace_level_t.TRACE_GBUFFERS,       "Trace gbuffers"],
    ["timer",           trace_level_t.TRACE_TIMER,          "Trace timers"],
    ["fs",              trace_level_t.TRACE_FS,             "Trace file system"],
    ["liburing",        trace_level_t.TRACE_URING,          "Trace liburing mixins"],
    ["timer_periodic",  trace_level_t.TRACE_TIMER_PERIODIC, "Trace periodic timers"],
    ["liburing_timer",  trace_level_t.TRACE_URING_TIME,     "Trace liburing timer"],
    ["commands",        trace_level_t.TRACE_COMMANDS,       "Trace commands"]
];

let __global_trace_level__ = 0;
let __global_trace_no_level__ = 0;
let __deep_trace__ = 0;

/*
 *  A gclass's own levels, `s_user_trace_level` in gclass_create: a list of
 *  [name, description], in bit order -- the first is 0x0001, like the C
 *  table of {name, description}.
 */
function level2bit(level, s_user_trace_level)
{
    for(const [name, bit] of s_global_trace_level) {
        if(name === level) {
            return bit;
        }
    }
    if(Array.isArray(s_user_trace_level)) {
        for(let i = 0; i < s_user_trace_level.length && i < 16; i++) {
            if(s_user_trace_level[i] && s_user_trace_level[i][0] === level) {
                return 1 << i;
            }
        }
    }
    return 0;
}

/*  The names of the bits set in `bitmask`, global and the gclass's own.  */
function bit2level(bitmask, s_user_trace_level)
{
    let levels = [];
    for(const [name, bit] of s_global_trace_level) {
        if(bitmask & bit) {
            levels.push(name);
        }
    }
    if(Array.isArray(s_user_trace_level)) {
        for(let i = 0; i < s_user_trace_level.length && i < 16; i++) {
            if(s_user_trace_level[i] && (bitmask & (1 << i))) {
                levels.push(s_user_trace_level[i][0]);
            }
        }
    }
    return levels;
}

/*
 *  A level name, a decimal bitmask as a string, or empty for "all": all the
 *  global levels, or, with a gclass, all of its own (the C kernel's "").
 */
function trace_bitmask(level, who, s_user_trace_level)
{
    if(empty_string(level)) {
        return s_user_trace_level === undefined ? TRACE_GLOBAL_LEVEL1 : TRACE_USER_LEVEL;
    }
    if(/^[0-9]+$/.test(String(level))) {
        const n = Number(level);
        if(n) {
            return n;
        }
    }
    const bit = level2bit(String(level), s_user_trace_level);
    if(!bit) {
        log_error(`${who}: trace level NOT FOUND: ${level}`);
        return 0;
    }
    return bit;
}

/************************************************************
 *  The levels in force for a gobj: global, plus its gclass's,
 *  plus its own — the union, exactly as the C kernel computes
 *  it in gobj_trace_level().
 ************************************************************/
function gobj_trace_level(gobj)
{
    if(__deep_trace__) {
        return 0xFFFFFFFF;
    }
    let bitmask = __global_trace_level__;
    if(gobj) {
        bitmask |= gobj.trace_level || 0;
        if(gobj.gclass) {
            bitmask |= gobj.gclass.trace_level || 0;
        }
    }
    return bitmask;
}

function gobj_trace_no_level(gobj)
{
    let bitmask = __global_trace_no_level__;
    if(gobj) {
        bitmask |= gobj.no_trace_level || 0;
        if(gobj.gclass) {
            bitmask |= gobj.gclass.no_trace_level || 0;
        }
    }
    return bitmask;
}

function __trace_gobj_create_delete__(gobj)
{
    return gobj_trace_level(gobj) & trace_level_t.TRACE_CREATE_DELETE;
}

function __trace_gobj_subscriptions__(gobj)
{
    return gobj_trace_level(gobj) & trace_level_t.TRACE_SUBSCRIPTIONS;
}

function __trace_gobj_start_stop__(gobj)
{
    return gobj_trace_level(gobj) & trace_level_t.TRACE_START_STOP;
}

function __trace_gobj_ev_kw__(gobj)
{
    return gobj_trace_level(gobj) & trace_level_t.TRACE_EV_KW;
}

function __trace_gobj_states__(gobj)
{
    return gobj_trace_level(gobj) & trace_level_t.TRACE_STATES;
}

/************************************************************
 *  Must trace a command? — the C kernel's is_commands_tracing()
 ************************************************************/
function is_commands_tracing(gobj)
{
    if(__deep_trace__ > 1) {
        return true;
    }
    if(!gobj) {
        return false;
    }
    return (gobj_trace_level(gobj) & trace_level_t.TRACE_COMMANDS) ? true : false;
}

/************************************************************
 *  Must trace? — the C kernel's is_machine_tracing(), including
 *  the two event-specific levels: `timer` and `timer_periodic`
 *  light up only for their own event.
 ************************************************************/
function is_machine_tracing(gobj, event)
{
    if(__deep_trace__ > 1) {
        return true;
    }
    if(!gobj) {
        return false;
    }
    const level = gobj_trace_level(gobj);
    const trace =
        (level & trace_level_t.TRACE_MACHINE) ||
        ((level & trace_level_t.TRACE_TIMER_PERIODIC) && event === "EV_TIMEOUT_PERIODIC") ||
        ((level & trace_level_t.TRACE_TIMER) && event === "EV_TIMEOUT");

    return trace ? true : false;
}

/************************************************************
 *  Must NOT trace? Asked of the SOURCE, so a noisy sender can
 *  be silenced without turning the destination off.
 ************************************************************/
function is_machine_not_tracing(gobj, event)
{
    if(__deep_trace__ > 1) {
        return false;
    }
    if(!gobj) {
        return true;
    }
    const level = gobj_trace_no_level(gobj);
    const no_trace =
        (level & trace_level_t.TRACE_MACHINE) ||
        ((level & trace_level_t.TRACE_TIMER_PERIODIC) && event === "EV_TIMEOUT_PERIODIC") ||
        ((level & trace_level_t.TRACE_TIMER) && event === "EV_TIMEOUT");

    return no_trace ? true : false;
}

/************************************************************
 *      The setters — same signatures as the C kernel
 ************************************************************/
function gobj_set_global_trace(level, set)
{
    const bitmask = trace_bitmask(level, "gobj_set_global_trace");
    if(!bitmask) {
        return -1;      /*  Error already logged  */
    }
    if(set) {
        __global_trace_level__ |= bitmask;
    } else {
        __global_trace_level__ &= ~bitmask;
    }
    return 0;
}

function gobj_set_global_no_trace(level, set)
{
    const bitmask = trace_bitmask(level, "gobj_set_global_no_trace");
    if(!bitmask) {
        return -1;      /*  Error already logged  */
    }
    if(set) {
        __global_trace_no_level__ |= bitmask;
    } else {
        __global_trace_no_level__ &= ~bitmask;
    }
    return 0;
}

function gobj_global_trace_level()
{
    return __global_trace_level__;
}

function gobj_global_trace_no_level()
{
    return __global_trace_no_level__;
}

/*  By bitmask, the C kernel's gobj_set_global_trace2(): 0xFFFFFFFF clears all.  */
function gobj_set_global_trace2(bitmask, set)
{
    if(set) {
        __global_trace_level__ = (__global_trace_level__ | bitmask) >>> 0;
    } else {
        __global_trace_level__ = (__global_trace_level__ & ~bitmask) >>> 0;
    }
    return 0;
}

function gobj_set_global_no_trace2(bitmask, set)
{
    if(set) {
        __global_trace_no_level__ = (__global_trace_no_level__ | bitmask) >>> 0;
    } else {
        __global_trace_no_level__ = (__global_trace_no_level__ & ~bitmask) >>> 0;
    }
    return 0;
}

/*
 *  The levels in force, by NAME -- the C kernel's getters, same names.
 *  gobj_get_gclass_trace_level() includes the global levels, as in C;
 *  gobj_get_gclass_trace_level2() is the gclass's own only.
 */
function gobj_get_global_trace_level()
{
    return bit2level(__global_trace_level__, null);
}

function gobj_get_global_trace_no_level()
{
    return bit2level(__global_trace_no_level__, null);
}

function gobj_get_gclass_trace_level(gclass)
{
    const gclass_ = is_string(gclass) ? gclass_find_by_name(gclass) : gclass;
    if(!gclass_) {
        log_error(`gobj_get_gclass_trace_level: gclass NOT FOUND: ${gclass}`);
        return [];
    }
    return bit2level(gclass_.trace_level | __global_trace_level__, gclass_.s_user_trace_level);
}

function gobj_get_gclass_trace_level2(gclass)
{
    const gclass_ = is_string(gclass) ? gclass_find_by_name(gclass) : gclass;
    if(!gclass_) {
        log_error(`gobj_get_gclass_trace_level2: gclass NOT FOUND: ${gclass}`);
        return [];
    }
    return bit2level(gclass_.trace_level, gclass_.s_user_trace_level);
}

function gobj_get_gclass_trace_no_level(gclass)
{
    const gclass_ = is_string(gclass) ? gclass_find_by_name(gclass) : gclass;
    if(!gclass_) {
        log_error(`gobj_get_gclass_trace_no_level: gclass NOT FOUND: ${gclass}`);
        return [];
    }
    return bit2level(gclass_.no_trace_level, gclass_.s_user_trace_level);
}

/*  Everything at once, for a session that is chasing something. */
function gobj_set_deep_trace(value)
{
    __deep_trace__ = Number(value) || 0;
    return 0;
}

/*
 *  Per gclass: `gclass` is the gclass object or its name, so the
 *  caller does not need a handle it may not have.
 */
function gobj_set_gclass_trace(gclass, level, set)
{
    const gclass_ = is_string(gclass) ? gclass_find_by_name(gclass) : gclass;
    if(!gclass_) {
        log_error(`gobj_set_gclass_trace: gclass NOT FOUND: ${gclass}`);
        return -1;
    }
    const bitmask = (level === null) ? 0xFFFFFFFF :
        trace_bitmask(level, "gobj_set_gclass_trace", gclass_.s_user_trace_level || null);
    if(!bitmask) {
        return -1;      /*  Error already logged  */
    }
    if(set) {
        gclass_.trace_level |= bitmask;
    } else {
        gclass_.trace_level &= ~bitmask;
    }
    return 0;
}

function gobj_set_gobj_trace(gobj, level, set)
{
    if(!gobj) {
        log_error(`gobj_set_gobj_trace: gobj NULL`);
        return -1;
    }
    const bitmask = trace_bitmask(level, "gobj_set_gobj_trace", (gobj.gclass && gobj.gclass.s_user_trace_level) || null);
    if(!bitmask) {
        return -1;      /*  Error already logged  */
    }
    if(set) {
        gobj.trace_level |= bitmask;
    } else {
        gobj.trace_level &= ~bitmask;
    }
    return 0;
}

/*
 *  Per gclass, the SILENCING side. What every C main() uses to keep
 *  the timers out of a `machine` trace:
 *
 *      gobj_set_gclass_no_trace("C_TIMER", "machine", true);
 *      gobj_set_global_no_trace("timer_periodic", true);
 *
 *  `machine` traces every event by design, timers included, so without
 *  this a one-second tick buries whatever you were following.
 */
function gobj_set_gclass_no_trace(gclass, level, set)
{
    const gclass_ = is_string(gclass) ? gclass_find_by_name(gclass) : gclass;
    if(!gclass_) {
        log_error(`gobj_set_gclass_no_trace: gclass NOT FOUND: ${gclass}`);
        return -1;
    }
    const bitmask = (level === null) ? 0xFFFFFFFF :
        trace_bitmask(level, "gobj_set_gclass_no_trace", gclass_.s_user_trace_level || null);
    if(!bitmask) {
        return -1;      /*  Error already logged  */
    }
    if(set) {
        gclass_.no_trace_level |= bitmask;
    } else {
        gclass_.no_trace_level &= ~bitmask;
    }
    return 0;
}

function gobj_set_gobj_no_trace(gobj, level, set)
{
    if(!gobj) {
        log_error(`gobj_set_gobj_no_trace: gobj NULL`);
        return -1;
    }
    const bitmask = trace_bitmask(level, "gobj_set_gobj_no_trace", (gobj.gclass && gobj.gclass.s_user_trace_level) || null);
    if(!bitmask) {
        return -1;      /*  Error already logged  */
    }
    if(set) {
        gobj.no_trace_level |= bitmask;
    } else {
        gobj.no_trace_level &= ~bitmask;
    }
    return 0;
}

/*  The catalogue, for a dev panel or a "what can I turn on?" list. */
function gobj_repr_global_trace_levels()
{
    return s_global_trace_level.map(([name, bit, description]) => ({
        name: name, bit: bit, description: description,
        set: (__global_trace_level__ & bit) ? true : false
    }));
}

/*
 *  The gclass's own levels, as the C kernel gives them: [{gclass,
 *  trace_levels: {name: description}}], of one gclass or, with no name, of
 *  every registered one.  One that is not registered gives an empty list.
 */
function gobj_repr_gclass_trace_levels(gclass_name)
{
    let gclasses = [];
    if(!empty_string(gclass_name)) {
        let gclass = gclass_find_by_name(gclass_name);
        if(gclass) {
            gclasses.push(gclass);
        }
    } else {
        gclasses = Object.values(_gclass_register);
    }

    return gclasses.map((gclass) => {
        let trace_levels = {};
        if(Array.isArray(gclass.s_user_trace_level)) {
            for(let i = 0; i < gclass.s_user_trace_level.length && i < 16; i++) {
                if(gclass.s_user_trace_level[i]) {
                    let [name, description] = gclass.s_user_trace_level[i];
                    trace_levels[name] = description || "";
                }
            }
        }
        return {gclass: gclass.gclass_name, trace_levels: trace_levels};
    });
}

/************************************************************
 *      Start up
 ************************************************************/
function gobj_start_up(
    jn_global_settings,
    load_persistent_attrs_fn,
    save_persistent_attrs_fn,
    remove_persistent_attrs_fn,
    list_persistent_attrs_fn,
    global_command_parser_fn,
    global_stats_parser_fn
)
{
    __jn_global_settings__ =  jn_global_settings;
    __global_load_persistent_attrs_fn__ = load_persistent_attrs_fn;
    __global_save_persistent_attrs_fn__ = save_persistent_attrs_fn;
    __global_remove_persistent_attrs_fn__ = remove_persistent_attrs_fn;
    __global_list_persistent_attrs_fn__ = list_persistent_attrs_fn;
    __global_command_parser_fn__ = global_command_parser_fn;
    __global_stats_parser_fn__ = global_stats_parser_fn;

    /*----------------------------------------*
     *          Build Global Events
     *----------------------------------------*/
    const global_events = [
        ["EV_STATE_CHANGED",    event_flag_t.EVF_SYSTEM_EVENT|
                                event_flag_t.EVF_OUTPUT_EVENT|
                                event_flag_t.EVF_NO_WARN_SUBS],
        [0, 0]
    ];

    for (let i = 0; i < global_events.length; i++) {
        let event_name = global_events[i][0];
        let event_flag = global_events[i][1];

        _add_event_type(dl_global_event_types, event_name, event_flag);
    }


    return 0;
}

/************************************************************
 *      Register gclass
 ************************************************************/
function _register_gclass(
    gclass,
    gclass_name
)
{
    if(!gclass || !(gclass instanceof GClass)) {
        log_error(`gclass undefined`);
        return -1;
    }
    if(!gclass_name) {
        log_error(`gclass_name undefined`);
        return -1;
    }

    let gclass_ = _gclass_register[gclass_name];
    if (gclass_) {
        log_error(`gclass ALREADY REGISTERED: ${gclass_name}`);
        return -1;
    }
    _gclass_register[gclass_name] = gclass;
    _event_type_index = null;
    return 0;
}

/***************************************************************************
 *  Build default values
 ***************************************************************************/
function sdata_create(gobj, sdata_desc)
{
    let sdata = {};

    if(!is_array(sdata_desc)) {
        log_error(`sdata_desc MUST be an array`);
        trace_json(sdata_desc);
        return sdata;
    }
    for(let i=0; i < sdata_desc.length; i++) {
        const it = sdata_desc[i];
        if(!it.name) {
            continue;
        }
        set_default(gobj, sdata, it);
    }

    return sdata;
}

/***************************************************************************
 *  The copy of a default given as an object or an array, one per gobj.
 *  The attrs table holds ONE literal for the whole gclass: given as it is,
 *  every gobj of the gclass held the same object, and a write into the
 *  output_data of one task was in the output_data of all of them. C parses
 *  the text of the default for each gobj. Plain objects and arrays are
 *  copied, at any depth; anything else (a function, an instance of a
 *  class, a DOM node) is the same value in every copy.
 ***************************************************************************/
function copy_default_value(value)
{
    if(Array.isArray(value)) {
        return value.map(copy_default_value);
    }
    if(value !== null && typeof value === "object") {
        const proto = Object.getPrototypeOf(value);
        if(proto === Object.prototype || proto === null) {
            let copy = {};
            for(const [k, v] of Object.entries(value)) {
                copy[k] = copy_default_value(v);
            }
            return copy;
        }
    }
    return value;
}

/***************************************************************************
 *  Set array values to sdata, from json or binary
 ***************************************************************************/
function set_default(gobj, sdata, it)
{
    let jn_value;
    let svalue = it.default_value;

    switch(it.type) {
        case data_type_t.DTP_STRING:
            jn_value = String(svalue);
            break;
        case data_type_t.DTP_BOOLEAN:
            jn_value = parseBoolean(svalue);
            break;
        case data_type_t.DTP_INTEGER:
            jn_value = parseInt(svalue);
            if(isNaN(jn_value)) {
                log_error(`${gobj_short_name(gobj)}: attr NaN: ${it.name}`);
            }
            break;
        case data_type_t.DTP_REAL:
            jn_value = Number(svalue);
            if(isNaN(jn_value)) {
                log_error(`${gobj_short_name(gobj)}: attr NaN: ${it.name}`);
            }
            break;
        case data_type_t.DTP_LIST:
            if(is_string(svalue)) {
                try {
                    jn_value = JSON.parse(svalue);
                } catch (error) {
                    log_error(`JSON parse error: ${error.message}`);
                }
            } else {
                jn_value = copy_default_value(svalue);
            }
            if(!is_array(jn_value)) {
                jn_value = [];
            }
            break;
        case data_type_t.DTP_DICT:
            if(is_string(svalue)) {
                try {
                    jn_value = JSON.parse(svalue);
                } catch (error) {
                    log_error(`JSON parse error: ${error.message}`);
                }
            } else {
                jn_value = copy_default_value(svalue);
            }
            if(!is_object(jn_value)) {
                jn_value = {};
            }
            break;
        case data_type_t.DTP_JSON:
            if(svalue === "" || svalue === undefined) {
                jn_value = null;    // an empty default is a json null, as in C
            } else if(is_string(svalue)) {
                try {
                    jn_value = JSON.parse(svalue);
                } catch (error) {
                    log_error(`JSON parse error: ${error.message}`);
                }
            } else {
                jn_value = copy_default_value(svalue);
            }
            break;
        case data_type_t.DTP_POINTER:
            jn_value = svalue;
            break;
    }

    if(jn_value === undefined) {
        log_error(`default_value WRONG, it: ${it.name}, value: ${it.default_value}`);
        jn_value = null;
    }

    sdata[it.name] = jn_value;
    return 0;
}

/***************************************************************************
 *  A value of a type, written as text or given as json, read as the C
 *  command parser reads a parameter (command_parser.c): the same grammar,
 *  the same refusals, so that a C client and a JS client read an attribute
 *  value the same way (json2item()). A refusal says why in a short phrase,
 *  never the value: it may be a secret.
 ***************************************************************************/
const JSON_INTEGER_TEXT = /^-?(0|[1-9][0-9]*)$/;
const JSON_NUMBER_TEXT = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const REFUSED_TEXT = "a text that does not read as one";
const JSON_NUMBER_TOKEN = /-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/y;

/*
 *  Does the C parser refuse a json text that JSON.parse() accepts? jansson
 *  refuses, where JSON.parse() reads on: an escaped NUL ("\u0000", without
 *  JSON_ALLOW_NUL), a lone surrogate, an integer out of int64 ("too big
 *  integer"), a real that overflows (1e309 is Infinity to JSON.parse()),
 *  and a text nested deeper than 2048 levels ("maximum parsing depth
 *  reached"). `s` is a text JSON.parse() accepted: its structure is right.
 */
function is_surrogate_pair(high, low)
{
    return high >= 0xD800 && high <= 0xDBFF && low >= 0xDC00 && low <= 0xDFFF;
}

const JSON_MAX_DEPTH = 2048;   // jansson's JSON_PARSER_MAX_DEPTH: a scalar is a level too

function json_text_refused_by_c(s)
{
    const n = s.length;
    let i = 0;
    let depth = 0;
    const in_object = [];
    let key_next = false;
    while(i < n) {
        const c = s.charCodeAt(i);
        if(c === 0x7B || c === 0x5B) {     // { [
            depth++;
            if(depth > JSON_MAX_DEPTH) {
                return true;
            }
            in_object.push(c === 0x7B);
            key_next = (c === 0x7B);
            i++;
            continue;
        }
        if(c === 0x7D || c === 0x5D) {     // } ]
            depth--;
            in_object.pop();
            key_next = false;
            i++;
            continue;
        }
        if(c === 0x2C) {                   // ,
            key_next = in_object.length > 0 && in_object[in_object.length - 1];
            i++;
            continue;
        }
        if(c === 0x3A) {                   // :
            key_next = false;
            i++;
            continue;
        }
        if(c === 0x74 || c === 0x66 || c === 0x6E) {   // true false null
            if(depth + 1 > JSON_MAX_DEPTH) {
                return true;
            }
            i += (c === 0x66)? 5 : 4;
            continue;
        }
        if(c === 0x22) {
            if(!key_next && depth + 1 > JSON_MAX_DEPTH) {
                return true;
            }
            key_next = false;
            i++;
            while(i < n) {
                const d = s.charCodeAt(i);
                if(d === 0x22) {
                    i++;
                    break;
                }
                if(d === 0x5C && s[i + 1] === "u") {
                    const u = parseInt(s.substring(i + 2, i + 6), 16);
                    if(u === 0) {
                        return true;
                    }
                    if(u >= 0xD800 && u <= 0xDFFF) {
                        const low = (s[i + 6] === "\\" && s[i + 7] === "u")?
                            parseInt(s.substring(i + 8, i + 12), 16) : -1;
                        if(!is_surrogate_pair(u, low)) {
                            return true;
                        }
                        i += 12;
                        continue;
                    }
                    i += 6;
                    continue;
                }
                if(d === 0x5C) {
                    i += 2;
                    continue;
                }
                if(d >= 0xD800 && d <= 0xDFFF) {
                    if(!is_surrogate_pair(d, s.charCodeAt(i + 1))) {
                        return true;    // not encodable in UTF-8
                    }
                    i += 2;
                    continue;
                }
                i++;
            }
            continue;
        }
        if(c === 0x2D || (c >= 0x30 && c <= 0x39)) {
            if(depth + 1 > JSON_MAX_DEPTH) {
                return true;
            }
            JSON_NUMBER_TOKEN.lastIndex = i;
            const m = JSON_NUMBER_TOKEN.exec(s);
            if(!m) {
                return true;    // JSON.parse() accepted it: cannot be
            }
            const token = m[0];
            if(/[.eE]/.test(token)) {
                if(!Number.isFinite(Number(token))) {
                    return true;
                }
            } else {
                const big = BigInt(token);
                if(big < INT64_MIN || big > INT64_MAX) {
                    return true;
                }
            }
            i += token.length;
            continue;
        }
        i++;
    }
    return false;
}

/*
 *  JSON.parse() of a text, as the C parser reads it: undefined when either
 *  refuses it.
 */
function parse_json_text_as_c(s)
{
    let jn;
    try {
        jn = JSON.parse(s);
    } catch (e) {
        return undefined;
    }
    if(json_text_refused_by_c(s)) {
        return undefined;
    }
    return jn;
}

function value_has_shape(type, value)
{
    if(DTP_IS_STRING(type)) {
        return is_string(value);
    }
    if(DTP_IS_DICT(type)) {
        return is_object(value);
    }
    if(DTP_IS_LIST(type)) {
        return is_array(value);
    }
    if(DTP_IS_NUMBER(type)) {
        return typeof value === "number" || typeof value === "boolean";
    }
    return true;
}

/*
 *  Is a JS number within int64? 2^63 is not: it is what JSON.parse() makes
 *  of 9223372036854775807 and of 9223372036854775808 alike (and of the
 *  real 9.223372036854775808e18), and its text is an integer C refuses
 *  ("too big integer"). -2^63 is exact.
 */
function is_int64_number(value)
{
    return value >= -9223372036854775808 && value < 9223372036854775808;
}

function shape_of_value(value)
{
    if(is_array(value)) {
        return "an array";
    }
    if(is_object(value)) {
        return "an object";
    }
    if(is_string(value)) {
        return REFUSED_TEXT;
    }
    if(typeof value === "number") {
        /*  Beyond int64 a json number is a real to C, whatever its digits  */
        return (Number.isInteger(value) && is_int64_number(value))? "an integer" : "a real";
    }
    if(typeof value === "boolean") {
        return "a boolean";
    }
    return "null";
}

/*
 *  A number or a boolean as the EXACT type of a number parameter. A JS
 *  number does not tell 2.0 from 2: an integral number is an integer, as
 *  C reads json_real(2.0).
 */
function number_as_type(type, value)
{
    if(typeof value === "number" && !Number.isFinite(value)) {
        return {value: undefined, refused: "a number out of its range"};
    }
    if(DTP_IS_BOOLEAN(type)) {
        return {value: (typeof value === "boolean")? value : value !== 0, refused: null};
    }
    if(DTP_IS_REAL(type)) {
        return {value: (typeof value === "boolean")? (value? 1 : 0) : value, refused: null};
    }
    if(typeof value === "boolean") {
        return {value: value? 1 : 0, refused: null};
    }
    if(!is_int64_number(value)) {
        return {value: undefined, refused: "a number out of its range"};
    }
    if(!Number.isInteger(value)) {
        return {value: undefined, refused: "a real with decimals"};
    }
    return {value: value, refused: null};
}

/*
 *  The value of a parameter written as text. `from_kw`: an empty text for a
 *  number is no value (a form field left empty); on a command line it is 0.
 */
function text2parameter(type, s, from_kw)
{
    if(!is_string(s)) {
        s = "";
    }
    if(DTP_IS_STRING(type)) {
        return {value: s, refused: null};
    }
    if(DTP_IS_NUMBER(type)) {
        if(s.length === 0) {
            if(from_kw) {
                return {value: undefined, refused: null};
            }
            return {value: DTP_IS_BOOLEAN(type)? false : 0, refused: null};
        }
        if(DTP_IS_BOOLEAN(type)) {
            const lower = s.toLowerCase();
            if(lower === "true" || lower === "yes" || lower === "on") {
                return {value: true, refused: null};
            }
            if(lower === "false" || lower === "no" || lower === "off") {
                return {value: false, refused: null};
            }
        }
        if(!(DTP_IS_REAL(type)? JSON_NUMBER_TEXT : JSON_INTEGER_TEXT).test(s)) {
            return {value: undefined, refused: REFUSED_TEXT};
        }
        if(DTP_IS_REAL(type)) {
            const d = Number(s);
            if(!Number.isFinite(d)) {
                return {value: undefined, refused: "a number out of its range"};
            }
            return {value: d, refused: null};
        }
        const n = BigInt(s);
        if(n < INT64_MIN || n > INT64_MAX) {
            return {value: undefined, refused: "a number out of its range"};
        }
        if(DTP_IS_BOOLEAN(type)) {
            return {value: n !== 0n, refused: null};
        }
        const v = Number(n);    // beyond 2^53 a JS number rounds it, as JSON.parse()
        if(!is_int64_number(v)) {
            return {value: undefined, refused: "a number out of its range"};
        }
        return {value: v, refused: null};
    }
    if(DTP_IS_DICT(type) || DTP_IS_LIST(type)) {
        const jn = parse_json_text_as_c(s);
        if(jn === undefined || !value_has_shape(type, jn)) {
            return {value: undefined, refused: REFUSED_TEXT};
        }
        return {value: jn, refused: null};
    }
    if(DTP_IS_JSON(type)) {
        const jn = parse_json_text_as_c(s);
        if(jn !== undefined) {
            return {value: jn, refused: null};
        }
        const t = s.replace(/^[ \t]+/, "");
        if(t.startsWith("{") || t.startsWith("[") || t.startsWith("\"")) {
            return {value: undefined, refused: REFUSED_TEXT};  // json written wrong, not a text
        }
        return {value: s, refused: null};   // a bare word, a date, a number out of range: text
    }
    return {value: undefined, refused: REFUSED_TEXT};
}

/***************************************************************************
 *  A value of `type` written as TEXT, read as the C parser reads a
 *  parameter on the command line (command_parameter_from_text()): an empty
 *  text is 0 or false. Return {value, refused}: `value` undefined when the
 *  text does not read as one, `refused` saying why.
 ***************************************************************************/
function command_parameter_from_text(type, text)
{
    const r = text2parameter(type, text, false);
    if(r.value === undefined && !r.refused) {
        r.refused = REFUSED_TEXT;
    }
    return r;
}

/***************************************************************************
 *  A value of `type` given as JSON, read as the C parser reads a
 *  parameter given in kw (command_parameter_from_json()): a string as
 *  command_parameter_from_text() reads a text (a string with a NUL inside
 *  refused), a number or a boolean as the EXACT type (an integer to a
 *  DTP_REAL is its real, a boolean to a DTP_INTEGER 1 or 0, 2.7 to a
 *  DTP_INTEGER refused), an object or a list of its shape as it is, any
 *  other shape refused. Return {value, refused}: `value` undefined and
 *  `refused` saying why, or `refused` null when there is NO value (a null,
 *  undefined, or an empty text given to a number).
 ***************************************************************************/
function command_parameter_from_json(type, value)
{
    try {
        return parameter_from_json(type, value);
    } catch(e) {
        return {value: undefined, refused: NO_JSON_TEXT};   // a revoked proxy: even its shape throws
    }
}

function parameter_from_json(type, value)
{
    if(value === undefined || value === null) {
        if(DTP_IS_JSON(type) && value === null) {
            return {value: null, refused: null};
        }
        return {value: undefined, refused: null};
    }
    const nul_inside = is_string(value) && value.indexOf("\u0000") >= 0;
    if(DTP_IS_JSON(type)) {
        if(!is_string(value) || nul_inside) {
            return {value: value, refused: null};
        }
        const r = text2parameter(type, value, true);
        return (r.value === undefined)? {value: value, refused: null} : r;   // a string is a json too
    }
    if(!(DTP_IS_STRING(type) || DTP_IS_DICT(type) || DTP_IS_LIST(type) || DTP_IS_NUMBER(type))) {
        return {value: value, refused: null};
    }
    if(nul_inside) {
        return {value: undefined, refused: "a text with a NUL in it"};
    }
    if(is_string(value) && !DTP_IS_STRING(type)) {
        return text2parameter(type, value, true);
    }
    if(!value_has_shape(type, value)) {
        return {value: undefined, refused: shape_of_value(value)};
    }
    if(DTP_IS_NUMBER(type)) {
        return number_as_type(type, value);
    }
    if(!is_json_value(value)) {
        return {value: undefined, refused: NO_JSON_TEXT};
    }
    return {value: value, refused: null};
}

/***************************************************************************
 *  A value json2item() refuses: the attr, its type and why, and the value
 *  as a log may show it (a SDF_SECRET one never; any other masked, then
 *  capped on a whole character, as in C)
 ***************************************************************************/
const ATTR_VALUE_SHOWN = 64;
const TYPES_READ = [
    data_type_t.DTP_BOOLEAN,
    data_type_t.DTP_INTEGER,
    data_type_t.DTP_REAL,
    data_type_t.DTP_LIST,
    data_type_t.DTP_DICT,
];

/*
 *  Is `value` json, all the way down, and does its text say the same value:
 *  plain objects (or of no prototype, or plain ones of another realm: a vm,
 *  an iframe), arrays, strings, finite numbers, booleans and null, nested
 *  no deeper than C reads a text (JSON_MAX_DEPTH, a scalar is a level too;
 *  a cycle ends there). Walked without recursion: the depth of the
 *  caller's stack does not change the answer. A key of undefined, a function or a symbol is
 *  dropped by JSON.stringify(), as an absent key. Not json: a BigInt, a Map,
 *  a Set, a Date, a typed array, an instance of a class (a gobj, a DOM
 *  node), and what the text would change -- a toJSON(), NaN and Infinity
 *  (null), a function, undefined or a symbol in an array (null). A getter
 *  or a proxy trap that throws makes it not json: it is refused, never
 *  thrown. A Proxy is read through its traps, as JSON.stringify() reads it.
 */
function is_plain_object(v)
{
    const proto = Object.getPrototypeOf(v);
    if(proto === Object.prototype || proto === null) {
        return true;
    }
    if(Object.getPrototypeOf(proto) !== null ||
            !Object.prototype.hasOwnProperty.call(proto, "constructor")) {
        return false;
    }
    const ctor = proto.constructor;
    return typeof ctor === "function" && ctor.name === "Object";   // Object.prototype of another realm
}

/*
 *  A scalar is json as it is; a container is walked by the caller.
 *  Return true, false, or null for a container.
 */
function json_scalar_or_container(v)
{
    switch(typeof v) {
        case "string":
        case "boolean":
            return true;
        case "number":
            return Number.isFinite(v);
        case "object":
            return (v === null)? true : null;
        default:
            return false;
    }
}

function is_json_node(value)
{
    const top = json_scalar_or_container(value);
    if(top !== null) {
        return top;
    }
    const values = [value];
    const levels = [1];
    while(values.length) {
        const v = values.pop();
        const level = levels.pop() + 1;     // the level of its children
        let children;
        if(Array.isArray(v)) {
            if(typeof v.toJSON === "function") {
                return false;
            }
            children = v;
        } else {
            if(!is_plain_object(v) || typeof v.toJSON === "function") {
                return false;
            }
            children = [];
            for(const key of Object.keys(v)) {
                const x = v[key];
                if(x === undefined || typeof x === "function" || typeof x === "symbol") {
                    continue;   // dropped by JSON.stringify(): an absent key
                }
                children.push(x);
            }
        }
        if(children.length > 0 && level > JSON_MAX_DEPTH) {
            return false;
        }
        for(let i = 0; i < children.length; i++) {
            const x = children[i];
            const r = json_scalar_or_container(x);
            if(r === false) {
                return false;
            }
            if(r === null) {
                values.push(x);
                levels.push(level);
            }
        }
    }
    return true;
}

function is_json_value(value)
{
    try {
        return is_json_node(value);
    } catch(e) {
        return false;   // a getter or a trap that throws, a revoked proxy
    }
}

/*
 *  The json text of a value, undefined when it has none: a circular
 *  object (a gobj, a DOM node), a BigInt, a function, an object that is
 *  not a plain one (a Map or a Set is "{}" to JSON.stringify(), a Date a
 *  string: neither is the value). JSON.stringify() throws for the first
 *  two.
 */
const NO_JSON_TEXT = "a value with no json text";

function json_text_of(value)
{
    if(!is_json_value(value)) {
        return undefined;
    }
    try {
        const s = JSON.stringify(value);
        return is_string(s)? s : undefined;
    } catch(e) {
        return undefined;
    }
}

function log_attr_value_refused(gobj, it, value, refused)
{
    const types = {
        [data_type_t.DTP_STRING]:   "a string",
        [data_type_t.DTP_BOOLEAN]:  "a boolean",
        [data_type_t.DTP_INTEGER]:  "an integer",
        [data_type_t.DTP_REAL]:     "a real",
        [data_type_t.DTP_LIST]:     "a json array",
        [data_type_t.DTP_DICT]:     "a json object",
    };
    let shown;
    if(it.flag & sdata_flag_t.SDF_SECRET) {
        shown = "********";
    } else {
        shown = is_string(value)? value : json_text_of(value === undefined? null : value);
        if(shown === undefined) {
            shown = `<${NO_JSON_TEXT}>`;
        }
        const masked = mask_secrets_inline(shown);
        if(masked !== null) {
            shown = masked;
        }
        if(shown.length > ATTR_VALUE_SHOWN) {
            let n = ATTR_VALUE_SHOWN;
            const code = shown.charCodeAt(n);
            if(code >= 0xDC00 && code <= 0xDFFF) {
                n--;    // not half of a pair of surrogates
            }
            shown = shown.substring(0, n);
        }
    }
    log_error(`${gobj_short_name(gobj)}: Attribute value of the wrong type, not written: ` +
        `attr '${it.name}', type ${types[it.type] || "a value of its type"}, ` +
        `got ${refused || "no value (a null, or an empty text)"}, value '${shown}'`);
}

/***************************************************************************
 *  Set array values to sdata, from json or binary
 ***************************************************************************/
function json2item(gobj, sdata, it, jn_value_)
{
    let jn_value2;

    switch(it.type) {
        case data_type_t.DTP_STRING:
            if(jn_value_ === null || jn_value_ === undefined) {
                /*
                 *  C parity: a DTP_STRING attr cannot hold a null
                 *  pointer, the convention is empty string.  Without
                 *  this branch JSON.stringify(null) below produced the
                 *  literal 4-char string "null", which then leaks into
                 *  IEvent payloads (e.g. IDENTITY_CARD's jwt) and
                 *  silently breaks empty-string checks on the wire.
                 */
                jn_value2 = "";
            } else if(is_string(jn_value_)) {
                jn_value2 = String(jn_value_);
            } else {
                jn_value2 = json_text_of(jn_value_);
                if(jn_value2 === undefined) {
                    log_attr_value_refused(gobj, it, jn_value_, NO_JSON_TEXT);
                    return -1;
                }
            }
            break;
        case data_type_t.DTP_BOOLEAN:
        case data_type_t.DTP_INTEGER:
        case data_type_t.DTP_REAL:
        case data_type_t.DTP_LIST:
        case data_type_t.DTP_DICT:
            {
                if(jn_value_ === undefined) {
                    return 0;   // an undefined key is an absent one: on the wire, to C, it is not there
                }
                // A text read by its value, a number as the exact type: the grammar of the C parser
                const r = command_parameter_from_json(it.type, jn_value_);
                if(r.value === undefined) {
                    log_attr_value_refused(gobj, it, jn_value_, r.refused);
                    return -1;
                }
                jn_value2 = r.value;
            }
            break;

        case data_type_t.DTP_JSON:
            /*  ANY json, as in C: null, a scalar, a dict or a list. One
             *  difference with C, kept from the old JS convenience: a string
             *  that ENCODES a dict or a list (the form a config read from a
             *  url or a form arrives in) is decoded. Any other string stays
             *  a string, so "42" or "true" never changes type on a reload. */
            jn_value2 = jn_value_;
            if(is_string(jn_value_)) {
                const t = jn_value_.trim();
                if(t.startsWith("{") || t.startsWith("[")) {
                    try {
                        jn_value2 = JSON.parse(t);
                    } catch (error) {
                        jn_value2 = jn_value_;
                    }
                }
            }
            break;

        case data_type_t.DTP_POINTER:
            jn_value2 = jn_value_;
            break;
    }

    if(jn_value2 === undefined) {
        log_error(`${gobj_short_name(gobj)}: attr undefined: ${it.name}`);
    }

    sdata[it.name] = jn_value2;

    // New, write automatically the defined private data, in JS is possible do it
    if(is_object(gobj.priv) && Object.prototype.hasOwnProperty.call(gobj.priv, it.name)) {
        gobj.priv[it.name] = jn_value2;
    }

    // Avoid call to mt_writing before mt_create or destroyed!
    if((gobj.obflag & obflag_t.obflag_created) && !(gobj.obflag & obflag_t.obflag_destroyed)) {
        // Now mt_writing is only informative, not needed to update priv
        if(gobj.gclass.gmt.mt_writing) {
            gobj.gclass.gmt.mt_writing(gobj, it.name);
        }
    }
    return 0;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_hsdata(gobj)
{
    return gobj.jn_attrs;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_hsdata2(gobj, name, verbose)
{
    if(gobj_has_attr(gobj, name)) {
        return gobj_hsdata(gobj);
    } else if(gobj && gobj.bottom_gobj) {
        return gobj_hsdata2(gobj.bottom_gobj, name, verbose);
    }
    if(verbose) {
        log_error(`GClass Attribute NOT FOUND: ${gobj_short_name(gobj)}, attr ${name}`);
    }
    return null;
}

/***************************************************************************
 *  Return the data description of the attribute `attr`
 *  If `attr` is null returns full attr's table
 ***************************************************************************/
function gclass_attr_desc(gclass, attr, verbose)
{
    if(!gclass || !(gclass instanceof GClass)) {
        if(verbose) {
            log_error(`gclass NULL`);
        }
        return null;
    }

    if(!attr) {
        return gclass.attrs_table;
    }

    for(let i=0; i < gclass.attrs_table.length; i++) {
        const it = gclass.attrs_table[i];
        if (it.name && it.name === attr) {
            return it;
        }
    }

    if(verbose) {
        log_error(`${gclass.gclass_name}: GClass Attribute NOT FOUND: ${attr}`);
    }
    return null;
}

/************************************************************
 *  create and register gclass
 ************************************************************/
function gclass_create(
    gclass_name,
    event_types,
    states,
    gmt,
    lmt,
    attrs_table,
    priv,
    authz_table,
    command_table,
    s_user_trace_level,
    gclass_flag
) {
    if(empty_string(gclass_name)) {
        log_error(`gclass_name EMPTY`);
        return null;
    }
    if (gclass_name.includes('`') ||
        gclass_name.includes('^') ||
        gclass_name.includes('.'))
    {
        log_error(`GClass name CANNOT have '.' or '^' or '\`' char: ${gclass_name}`);
        return null;
    }
    if(gclass_find_by_name(gclass_name)) {
        log_error(`GClass ALREADY exists: ${gclass_name}`);
        return null;
    }
    let gclass = new GClass(
        gclass_name,
        gmt,
        lmt,
        attrs_table,
        priv,
        authz_table,
        command_table,
        s_user_trace_level,
        gclass_flag
    );

    _register_gclass(gclass, gclass_name);

    /*----------------------------------------*
     *          Build States
     *----------------------------------------*/
    const states_size = states.length;
    for (let i = 0; i < states_size; i++) {
        let state_name = states[i][0];      // First element is state name
        let ev_action_list = states[i][1];  // Second element is the array of actions

        if(empty_string(state_name)) {
            continue;
        }
        if(gclass_add_state(gclass, state_name)<0) {
            // Error already logged
            gclass_unregister(gclass);
            return null;
        }

        const ev_action_size = ev_action_list.length;
        for (let j = 0; j < ev_action_size; j++) {
            let event_name = ev_action_list[j][0];
            let action = ev_action_list[j][1];
            let next_state = ev_action_list[j][2];

            if(empty_string(event_name)) {
                continue;
            }
            gclass_add_ev_action(
                gclass,
                state_name,
                event_name,
                action,
                next_state
            );
        }
    }

    /*----------------------------------------*
     *          Build Events
     *----------------------------------------*/
    for (let i = 0; i < event_types.length; i++) {
        let event_name = event_types[i][0];
        let event_type = event_types[i][1];

        if(empty_string(event_name)) {
            continue;
        }
        if(gclass_event_type(gclass, event_name)) {
            log_error(`SMachine: event repeated in input_events: ${event_name}`);
            gclass_unregister(gclass);
            return null;
        }

        gclass_add_event_type(gclass, event_name, event_type);
    }

    /*----------------------------------------*
     *          Check FSM
     *----------------------------------------*/
    if(!gclass.fsm_checked) {
        if(gclass_check_fsm(gclass)<0) {
            gclass_unregister(gclass);
            return null;
        }
        gclass.fsm_checked = true;
    }

    return gclass;
}

/************************************************************
 *
 ************************************************************/
function gclass_unregister(gclass)
{
    let gclass_name;
    if(is_string(gclass)) {
        gclass_name = gclass;
    } else if(gclass instanceof GClass) {
        gclass_name = gclass.gclass_name;
    } else {
        log_error(`Cannot unregister gclass, type unknown`);
        return -1;
    }

    let gclass_ = _gclass_register[gclass_name];
    if(!gclass_) {
        log_error(`Cannot unregister gclass, not found: ${gclass_name}`);
        return -1;
    }
    if(gclass_.instances > 0) {
        log_error(`Cannot unregister gclass, instances in use: ${gclass_name}`);
        return -1;
    }

    delete _gclass_register[gclass_name];
    _event_type_index = null;
    return 0;
}

/***************************************************************************
 *
 ***************************************************************************/
function _find_state(gclass, state_name)
{
    const size = gclass.dl_states.length;
    const dl = gclass.dl_states;

    for(let i=0; i<size; i++) {
        let state = dl[i];
        if(state.state_name && state.state_name === state_name) {
            return state;
        }
    }
    return null;
}

/************************************************************
 *
 ************************************************************/
function _find_event_action(state, event_name)
{
    const size = state.dl_actions.length;
    const dl = state.dl_actions;

    for(let i=0; i<size; i++) {
        let event_action = dl[i];
        if(event_action.event_name && event_action.event_name === event_name) {
            return event_action;
        }
    }
    return null;
}

/************************************************************
 *
 ************************************************************/
function gclass_add_state(gclass, state_name)
{
    if(!(gclass instanceof GClass)) {
        log_error(`Cannot add state, typeof not GClass`);
        return -1;
    }

    if(_find_state(gclass, state_name)) {
        log_error(`state already exists: ${state_name}`);
        return -1;
    }

    gclass.dl_states.push(new State(state_name));

    return 0;
}

/************************************************************
 *
 ************************************************************/
function gclass_add_ev_action(
    gclass,
    state_name,
    event_name,
    action,
    next_state
)
{
    if(!(gclass instanceof GClass)) {
        log_error(`Cannot add state, typeof not GClass`);
        return -1;
    }

    if(empty_string(state_name)) {
        log_error(`state_name EMPTY`);
        return -1;
    }

    let state = _find_state(gclass, state_name);
    if(!state) {
        log_error(`state not found: ${state_name}`);
        return -1;
    }

    if(_find_event_action(state, event_name)) {
        log_error(`event already exists: gclass ${gclass.gclass_name}, state ${state_name}, event ${event_name}`);
        return -1;
    }

    state.dl_actions.push(new Event_Action(event_name, action, next_state));

    return 0;
}

/************************************************************
 *
 ************************************************************/
function _add_event_type(dl, event_name, event_flag)
{
    if(!empty_string(event_name)) {
        dl.push(new Event_Type(event_name, event_flag));
    }
}

/************************************************************
 *
 ************************************************************/
function gclass_add_event_type(gclass, event_name, event_flag)
{
    if(!(gclass instanceof GClass)) {
        log_error(`Cannot add state, typeof not GClass`);
        return -1;
    }

    _event_type_index = null;
    return _add_event_type(gclass.dl_events, event_name, event_flag);
}

/************************************************************
 *
 ************************************************************/
function gclass_event_type(gclass, event_name)
{
    if(!(gclass instanceof GClass)) {
        log_error(`Cannot add state, typeof not GClass`);
        return 0;
    }

    const size = gclass.dl_events.length;
    const dl = gclass.dl_events;

    for(let i=0; i<size; i++) {
        let event_type = dl[i];
        if(event_type.event_name && event_type.event_name === event_name) {
            return event_type;
        }
    }

    return null;
}

/************************************************************
 *
 ************************************************************/
function gclass_check_fsm(gclass)
{
    if(!(gclass instanceof GClass)) {
        log_error(`Cannot add state, typeof not GClass`);
        return -1;
    }

    let ret = 0;

    /*
     *  check states
     */
    if(!json_array_size(gclass.dl_states)) {
        log_error(`GClass without states: ${gclass.gclass_name}`);
        ret += -1;
    }

    /*
     *  check state's event in input_list
     */
    for(let i=0; i<gclass.dl_states.length; i++) {
        let state = gclass.dl_states[i];
        if(empty_string(state.state_name)) {
            continue;
        }
        // gobj_state_t state_name;
        // dl_list_t dl_actions;

        for(let j=0; j<state.dl_actions.length; j++) {
            let event_action = state.dl_actions[j];
            if(empty_string(event_action.event_name)) {
                continue;
            }
            // gobj_event_t event_name;
            // gobj_action_fn action;
            // gobj_state_t next_state;
            let event_type = gclass_event_type(gclass, event_action.event_name);
            if(!event_type) {
                log_error(`SMachine: state's event NOT in input_events: gclass ${gclass.gclass_name}, state ${state.state_name}, event ${event_action.event_name}`);
                ret += -1;
            }

            if(event_action.next_state) {
                let next_state = _find_state(gclass, event_action.next_state);
                if(!next_state) {
                    log_error(`SMachine: next state NOT in state names: gclass ${gclass.gclass_name}, state ${state.state_name}, next_state ${event_action.next_state}`);
                    ret += -1;
                }
            }
        }
    }

    /*
     *  check input_list's event in state
     */
    for(let i=0; i<gclass.dl_events.length; i++) {
        let event_type = gclass.dl_events[i];
        if(empty_string(event_type.event_name)) {
            continue;
        }
        // gobj_event_t event_type.event_name;
        // event_flag_t event_type.event_flag;
        if(!is_number(event_type.event_flag)) {
            log_error(`SMachine: event flag is NOT number: gclass ${gclass.gclass_name}, event ${event_type.event_name}`);
            ret += -1;
        }
        if(!(event_type.event_flag & event_flag_t.EVF_OUTPUT_EVENT)) {
            let found = false;

            for(let j=0; j<gclass.dl_states.length; j++) {
                let state = gclass.dl_states[j];
                if(empty_string(state.state_name)) {
                    continue;
                }
                let event_action = _find_event_action(state, event_type.event_name);
                if(event_action) {
                    found = true;
                }
            }

            if(!found) {
                log_error(`SMachine: input_list's event NOT in state: gclass ${gclass.gclass_name}, event ${event_type.event_name}`);
                ret += -1;
            }
        }
    }

    return ret;
}

/************************************************************
 *      Find gclass
 ************************************************************/
function gclass_find_by_name(gclass_name, verbose)
{
    let gclass = null;
    try {
        gclass = _gclass_register[gclass_name];
    } catch (e) {
    }
    if(!gclass) {
        if(verbose) {
            log_error(`gclass not found: ${gclass_name}`);
        }
        /*
         *  NULL, not undefined: a missing key answers `undefined`, and a
         *  caller writing the obvious `gclass_find_by_name("X") === null`
         *  then gets FALSE for a gclass that is not there. gobj-ui had four
         *  guards written exactly like that -- one of them the "not
         *  registered by the app" message that could therefore never print,
         *  leaving a missing gclass to surface as "can't access property
         *  jn_attrs, e is null" from whoever used what gobj_create refused
         *  to build.
         */
        return null;
    }
    return gclass;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_services()
{
    let jn_register = [];

    for(const key of Object.keys(__jn_services__)) {
        json_array_append_new(jn_register, key);
    }

    return jn_register;
}

/************************************************************
 *
 ************************************************************/
function gobj_default_service()
{
    if(!__default_service__ || (__default_service__.obflag & obflag_t.obflag_destroyed)) {
        return null;
    }
    return __default_service__;
}

/************************************************************
 *        find a service
 ************************************************************/
function gobj_find_service(
    service_name,
    verbose
)
{
    if(!is_string(service_name)) {
        log_error(`gobj_find_service(): service name must be a string: ${service_name}`);
        return null;
    }
    service_name = service_name.toLowerCase();
    let service_gobj = __jn_services__[service_name];
    if(!service_gobj) {
        if(verbose) {
            log_error(`gobj service not found: ${service_name}`);
        }
        /*
         *  Same contract as gclass_find_by_name: ALWAYS null when there is
         *  no service. It used to answer `null` with verbose and `undefined`
         *  without it -- the same absent service giving a different falsy
         *  value depending on a logging flag -- and handing that undefined
         *  to a DTP_POINTER attr logs "attr undefined" on every use.
         */
        return null;
    }
    return service_gobj;
}

/************************************************************
 *        register a service
 ************************************************************/
function _register_service(gobj)
{
    let service_name = gobj_name(gobj);
    service_name = service_name.toLowerCase();
    if(__jn_services__[service_name]) {
        log_error(`service ALREADY REGISTERED: ${service_name}. Will be UPDATED`);
    }
    __jn_services__[service_name] = gobj;
    return 0;
}

/************************************************************
 *        deregister a service
 ************************************************************/
function _deregister_service(gobj)
{
    let service_name = gobj_name(gobj);
    service_name = service_name.toLowerCase();
    if(!__jn_services__[service_name]) {
        log_error(`"service NOT found in register": ${service_name}`);
        return -1;
    }
    delete  __jn_services__[service_name];
    return 0;
}

/************************************************************
 *        add child.
 ************************************************************/
function _add_child(parent, child)
{
    if(child.parent) {
        log_error(`_add_child() ALREADY HAS PARENT: ${child.gobj_name}`);
    }
    parent.dl_children.push(child);
    child.parent = parent;
}

/************************************************************
 *        remove child
 ************************************************************/
function _remove_child(parent, child)
{
    let index = index_in_list(parent.dl_children, child);
    if (index >= 0) {
        json_array_remove(parent.dl_children, index);
        child.parent = null;
    }
}

/************************************************************
 *  Example how change CONFIG of a gclass (temporarily)
 *
        let CONFIG = gobj_get_gclass_config("Ka_scrollview", true);
        let old_dragging = CONFIG.draggable;
        CONFIG.draggable = true;

        let gobj_ka_scrollview = self.yuno.gobj_create(
            "xxx",
            Ka_scrollview,
            {
                ...
            },
            self // this will provoke EV_SHOWED,EV_KEYDOWN
        );

        CONFIG.draggable = old_dragging;

 ************************************************************/
function gobj_get_gclass_config(gclass_name, verbose)
{
    let gclass = gclass_find_by_name(gclass_name, verbose);
    if(gclass && gclass.gmt.mt_get_gclass_config) {
        return gclass.gmt.mt_get_gclass_config.call();
    } else {
        if(verbose) {
            log_error(sprintf(
                "gobj_get_gclass_config: '%s' gclass without mt_get_gclass_config", gclass_name
            ));
        }
        return null;
    }
}

/************************************************************
 *  Only gobj services can load/save persistent attrs.
 *  WARNING: persistent attrs are loaded automatically in the creation of gobjs
 ************************************************************/
function gobj_load_persistent_attrs(
    gobj,
    keys  // str, list or dict.
) {
    if(!gobj_is_service(gobj)) {
        log_error(`${gobj_short_name(gobj)}: Only gobj services can load/save writable-persistent`);
        return -1;
    }
    if(__global_load_persistent_attrs_fn__) {
        return __global_load_persistent_attrs_fn__(gobj, keys);
    }
    return -1;
}

/************************************************************
 *  Only gobj services can load/save persistent attrs.
 ************************************************************/
function gobj_save_persistent_attrs(
    gobj,
    keys  // str, list or dict.
) {
    if(!gobj_is_service(gobj)) {
        log_error(`${gobj_short_name(gobj)}: Only gobj services can load/save writable-persistent`);
        return -1;
    }
    if(__global_save_persistent_attrs_fn__) {
        return __global_save_persistent_attrs_fn__(gobj, keys);
    }
    return -1;
}

/************************************************************
 *  Only gobj services can load/save persistent attrs.
 ************************************************************/
function gobj_remove_persistent_attrs(
    gobj,
    keys  // str, list or dict.
) {

    if(!gobj_is_service(gobj)) {
        log_error(`${gobj_short_name(gobj)}: Only gobj services can load/save writable-persistent`);
        return -1;
    }
    if(!__global_remove_persistent_attrs_fn__) {
        return -1;
    }
    return __global_remove_persistent_attrs_fn__(gobj, keys);
}

/************************************************************
 *
 ************************************************************/
function gobj_list_persistent_attrs(gobj, keys)
{
    if(!__global_list_persistent_attrs_fn__) {
        return null;
    }
    return __global_list_persistent_attrs_fn__(gobj, keys);
}

/************************************************************
 *  Update existing in first level, and all in next levels
 ************************************************************/
function _json_object_update_config(destination, source) {
    if(!source) {
        return destination;
    }
    for (let property in source) {
        if (Object.prototype.hasOwnProperty.call(source, property) && Object.prototype.hasOwnProperty.call(destination, property)) {
            if(is_object(destination[property]) && is_object(source[property])) {
                json_object_update(
                    destination[property],
                    source[property]
                );
            } else {
                destination[property] = source[property];
            }
        }
    }
    return destination;
}

/***************************************************************************
 *  ATTR:
 ***************************************************************************/
function print_attr_not_found(gobj, name)
{
    if(name !== "__json_config_variables__") {
        log_error(`GClass Attribute NOT FOUND: ${gobj_short_name(gobj)}, attr ${name}`);
    }
}

/***************************************************************************
 *  Update sdata fields from a json dict.
 *  Constraint: if flag is -1
 *                  => all fields!
 *              else
 *                  => matched flag
 ***************************************************************************/
function json2sdata(
    hsdata,
    kw,  // not owned
    flag,
    not_found_cb, // Called when the key not exist in hsdata
    gobj)
{
    if(!hsdata || !kw) {
        log_error(`hsdata or kw NULL`);
        return -1;
    }
    let ret = 0;

    for (const [key, jn_value] of Object.entries(kw)) {
        const it = gclass_attr_desc(gobj.gclass, key, false);
        if(!it) {
            if(not_found_cb) {
                not_found_cb(gobj, key);
                ret--;
            }
            continue;
        }
        if(!(flag === -1 || (it.flag & flag))) {
            continue;
        }
        if(it.flag & sdata_flag_t.SDF_DEPRECATED) {
            log_warning(`${gobj_short_name(gobj)}: Deprecated attribute used in gobj creation: ${key}`);
        }
        ret += json2item(gobj, hsdata, it, jn_value);
    }

    return ret;
}

/************************************************************
 *  ATTR:
 *  Get data from json kw parameter,
 *  and put the data in config sdata.
 ************************************************************/
function write_json_parameters(gobj, kw, jn_global)
{
    let hs = gobj_hsdata(gobj);
    let new_kw = kw; // kw_apply_json_config_variables(kw, jn_global_mine);

    let ret = json2sdata(
        hs,
        new_kw,
        -1,
        (gobj.gclass.gclass_flag & gclass_flag_t.gcflag_ignore_unknown_attrs)?0:print_attr_not_found,
        gobj
    );
    if(ret < 0) {
        log_error(`${gobj_short_name(gobj)} json2data() FAILED`);
        trace_json_masked(new_kw);
    }
}

/************************************************************
 *
 ************************************************************/
function gobj_create2(
    gobj_name,
    gclass_name,
    kw,
    parent,
    gobj_flag
) {
    /*--------------------------------*
     *      Check parameters
     *--------------------------------*/
    if(gobj_flag & (gobj_flag_t.gobj_flag_yuno)) {
        if(__yuno__) {
            log_error(`__yuno__ already created`);
            return null;
        }
        gobj_flag |= gobj_flag_t.gobj_flag_service;

    } else {
        if(!parent) {
            log_error(`gobj NEEDS a parent!`);
            return null;
        }

        if(!(typeof parent === 'string' || parent instanceof GObj)) {
            log_error(`BAD TYPE of parent: ${parent}`);
            return null;
        }

        if(is_string(parent)) {
            // find the named gobj
            const parent_name = parent;
            parent = gobj_find_service(parent_name);
            if(!parent) {
                log_warning(`parent service not found: ${parent_name}`);
                return null;
            }
        }
    }

    if(gobj_flag & (gobj_flag_t.gobj_flag_service)) {
        if(gobj_find_service(gobj_name, false)) {
            log_error(`service ALREADY registered: ${gclass_name}^${gobj_name}`);
            return null;
        }
    }

    if(gobj_flag & (gobj_flag_t.gobj_flag_default_service)) {
        if(__default_service__) {
            log_error(`default service ALREADY registered: ${gclass_name}^${gobj_name}`);
            return null;
        }
        gobj_flag |= gobj_flag_t.gobj_flag_service;
    }

    if(empty_string(gclass_name)) {
        log_error(`gclass_name must be a string`);
        return null;
    }
    let gclass = gclass_find_by_name(gclass_name, false);
    if(!gclass) {
        log_error(`GClass not registered: ${gclass_name}^${gobj_name}`);
        return null;
    }
    if(!is_string(gobj_name)) {
        log_error(`gobj_name must be a string: ${gclass_name}`);
        return null;
    }

    if(!empty_string(gobj_name)) {
        /*
         *  Check that the gobj_name: cannot contain `
         */
        if(gobj_name.includes('`')) {
            log_error(`gobj_name cannot contain char \': ${gclass_name}^${gobj_name}`);
            return null;
        }
        /*
         *  Check that the gobj_name: cannot contain ^
         */
        if(gobj_name.includes('^')) {
            log_error(`gobj_name cannot contain char ^: ${gclass_name}^${gobj_name}`);
            return null;
        }
    }

    /*--------------------------------*
     *      Alloc memory
     *      Initialize variables
     *--------------------------------*/
    let gobj = new GObj(gobj_name, gclass, kw, parent, gobj_flag);
    gobj.jn_attrs =  sdata_create(gobj, gclass.attrs_table);

    // Now mt_writing is only informative, not needed to update priv
    for(const [key, value] of Object.entries(gobj.jn_attrs)) {
        if(key in gobj.priv) {
            gobj.priv[key] = value;
        }
    }

    let trace_creation = __trace_gobj_create_delete__(gobj);
    if(trace_creation) {
        trace_machine(sprintf("💙💙⏩ creating: %s^%s",
            gclass.gclass_name, gobj_name
        ));
    }

    /*--------------------------*
     *  Register service
     *--------------------------*/
    if(gobj.gobj_flag & (gobj_flag_t.gobj_flag_service)) {
        _register_service(gobj);
    }
    if(gobj.gobj_flag & (gobj_flag_t.gobj_flag_yuno)) {
        __yuno__ = gobj;
    }
    if(gobj.gobj_flag & (gobj_flag_t.gobj_flag_default_service)) {
        __default_service__ = gobj;
    }

    /*--------------------------------------*
     *      Add to parent
     *--------------------------------------*/
    if(!(gobj.gobj_flag & (gobj_flag_t.gobj_flag_yuno))) {
        _add_child(parent, gobj);
    }

    /*--------------------------------*
     *     Mark as created
     *--------------------------------*/
    gobj.obflag |= obflag_t.obflag_created;
    gobj.gclass.instances++;

    /*--------------------------------*
     *  Write configuration
     *  WARNING collateral damage:
     *      write_json_parameters was before Mark as created!
     *--------------------------------*/
    write_json_parameters(gobj, kw, __jn_global_settings__);

    /*--------------------------------------*
     *  Load writable and persistent attrs
     *  of services and __root__
     *--------------------------------------*/
    if(gobj.gobj_flag & (gobj_flag_t.gobj_flag_service)) {
        if(__global_load_persistent_attrs_fn__) {
            __global_load_persistent_attrs_fn__(gobj, null);
        }
    }

    /*--------------------------------*
     *      Exec mt_create
     *--------------------------------*/
    if(gobj.gclass.gmt.mt_create2) {
        gobj.gclass.gmt.mt_create2(gobj, kw);
    } else if(gobj.gclass.gmt.mt_create) {
        gobj.gclass.gmt.mt_create(gobj);
    }

    /*--------------------------------------*
     *  Inform to parent
     *  when the child is full operative
     *-------------------------------------*/
    if(parent && parent.gclass.gmt.mt_child_added) {
        if(trace_creation) {
            trace_machine(sprintf(
                "👦👦🔵 child_added(%s): %s",
                gobj_full_name(parent),
                gobj_short_name(gobj)
            ));
        }
        parent.gclass.gmt.mt_child_added(parent, gobj);
    }

    if(trace_creation) {
        trace_machine(sprintf("💙💙⏪ created: %s", gobj_full_name(gobj)));
    }

    return gobj;
}

/************************************************************
 *
 ************************************************************/
function gobj_create_yuno(
    gobj_name,
    gclass_name,
    kw
) {
    return gobj_create2(gobj_name, gclass_name, kw, null, gobj_flag_t.gobj_flag_yuno);
}

function gobj_create_service(
    gobj_name,
    gclass_name,
    kw,
    parent
) {
    return gobj_create2(gobj_name, gclass_name, kw, parent, gobj_flag_t.gobj_flag_service);
}

function gobj_create_default_service(
    gobj_name,
    gclass_name,
    kw,
    parent
) {
    return gobj_create2(
        gobj_name,
        gclass_name,
        kw,
        parent,
        gobj_flag_t.gobj_flag_default_service|gobj_flag_t.gobj_flag_autostart
    );
}

function gobj_create_volatil(
    gobj_name,
    gclass_name,
    kw,
    parent
) {
    return gobj_create2(
        gobj_name,
        gclass_name,
        kw,
        parent,
        gobj_flag_t.gobj_flag_volatil
    );
}

function gobj_create_pure_child(
    gobj_name,
    gclass_name,
    kw,
    parent
) {
    return gobj_create2(
        gobj_name,
        gclass_name,
        kw,
        parent,
        gobj_flag_t.gobj_flag_pure_child
    );
}

function gobj_create(
    gobj_name,
    gclass_name,
    kw,
    parent
) {
    return gobj_create2(
        gobj_name,
        gclass_name,
        kw,
        parent,
        0
    );
}

/************************************************************
 *
 ************************************************************/
function gobj_destroy(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return;
    }

    /*--------------------------------*
     *      Check parameters
     *--------------------------------*/
    if(gobj.__refs__ > 0) {
        log_error(`${gobj_short_name(gobj)}: gobj DESTROYING with references: ${gobj.__refs__}`);
    }

    /*--------------------------------------------------------*
     *  The dispatches in progress of this gobj learn it now,
     *  before anything of it is dismantled. The check looks at
     *  the tree as it is, once, from the root of what is
     *  destroyed: a child that goes with its parent is part of
     *  that same destroy.
     *--------------------------------------------------------*/
    if(!(gobj.parent && gobj_is_destroying(gobj.parent))) {
        check_destroy_under_running_code(gobj);
    }
    mark_dispatch_frames_destroyed(gobj);

    /*--------------------------------------------------------*
     *      Pause and Stop
     *
     *  BEFORE raising obflag_destroying, and that order is the
     *  whole point: gobj_pause() and gobj_stop() refuse a gobj
     *  that is already destroying -- rightly so, nobody OUTSIDE
     *  may stop something already being dismantled -- so doing
     *  this after the flag logged "gobj NULL or DESTROYED" and
     *  quietly skipped mt_pause / mt_stop: the gobj was taken
     *  apart without ever releasing its timers, subscriptions
     *  and DOM listeners.  The two errors below are still loud:
     *  destroying a live gobj remains the CALLER's bug, and the
     *  fix there is gobj_stop_tree() before gobj_destroy().
     *  What changed is that the rescue now runs instead of
     *  pretending to.
     *
     *  Quiescing first also means mt_stop() sees exactly what an
     *  orderly stop sees -- it matters for a gclass that stops
     *  its children there, since that path carries the same
     *  destroying guard.
     *--------------------------------------------------------*/
    if(gobj.playing || gobj.running) {
        /*
         *  Its mt_pause() / mt_stop() can destroy it: then that destroy did
         *  all the work, and there is nothing left to do here. As in C.
         */
        const frame = push_dispatch_frame(gobj, "gobj_destroy", frame_kind_t.FRAME_WATCH);
        try {
            if(gobj.playing) {
                log_error(`Destroying a PLAYING gobj: ${gobj_full_name(gobj)}`);
                gobj_pause(gobj);
            }
            if(!frame.destroyed && gobj.running) {
                log_error(`Destroying a RUNNING gobj: ${gobj_full_name(gobj)}`);
                gobj_stop(gobj);
            }
        } finally {
            pop_dispatch_frame(frame);
        }
        if(frame.destroyed) {
            return;
        }
    }

    gobj.obflag |= obflag_t.obflag_destroying;

    /*
     *  AFTER the flag, so it also takes what mt_stop() may have posted
     *  above: from here on gobj_post_event() refuses this gobj.
     */
    purge_posted_events(gobj);

    let trace_creation = __trace_gobj_create_delete__(gobj);
    if(trace_creation) {
        trace_machine(sprintf("💔💔⏩ destroying: %s", gobj_full_name(gobj)));
    }

    /*----------------------------------------------*
     *  Inform to parent now,
     *  when the child is NOT still full operative
     *----------------------------------------------*/
    let parent = gobj_parent(gobj);
    if(parent && parent.gclass.gmt.mt_child_removed) {
        if(trace_creation) {
            trace_machine(sprintf("👦👦🔴 child_removed(%s): %s",
                gobj_full_name(parent),
                gobj_short_name(gobj)
            ));
        }
        parent.gclass.gmt.mt_child_removed(parent, gobj);
    }

    /*--------------------------------*
     *  Deregister if service
     *--------------------------------*/
    if(gobj.gobj_flag & gobj_flag_t.gobj_flag_service) {
        _deregister_service(gobj);
    }
    if(gobj === __default_service__) {
        /*  A page may build its default service again (C never does): a
         *  destroyed one kept the slot, so the next create was refused
         *  and "__default_service__" resolved to the dead gobj. */
        __default_service__ = null;
    }

    /*--------------------------------*
     *      Delete subscriptions
     *--------------------------------*/
    gobj_unsubscribe_list(gobj, gobj.dl_subscriptions, true);
    gobj_unsubscribe_list(gobj, gobj.dl_subscribings, true);

    /*--------------------------------*
     *      Delete from parent
     *--------------------------------*/
    if(parent) {
        _remove_child(parent, gobj);
        if(gobj_is_volatil(gobj)) {
            if(gobj_bottom_gobj(parent) === gobj &&
                !gobj_is_destroying(parent))
            {
                gobj_set_bottom_gobj(parent, null);
            }
        }
    }

    /*--------------------------------*
     *      Delete children
     *--------------------------------*/
    gobj_destroy_children(gobj);

    /*-------------------------------------------------*
     *  Exec mt_destroy
     *  Call this after all children are destroyed.
     *  Then you can delete resources used by children
     *  (example: event_loop in main/threads)
     *-------------------------------------------------*/
    if(gobj.obflag & obflag_t.obflag_created) {
        if(gobj.gclass.gmt.mt_destroy) {
            gobj.gclass.gmt.mt_destroy(gobj);
        }
    }

    /*--------------------------------*
     *      Mark as destroyed
     *--------------------------------*/
    if(trace_creation) {
        trace_machine(sprintf("💔💔⏪ destroyed: %s", gobj_full_name(gobj)));
    }
    gobj.obflag |= obflag_t.obflag_destroyed;

    /*--------------------------------*
     *      Dealloc data
     *--------------------------------*/
    if(gobj.obflag & obflag_t.obflag_created) {
        gobj.gclass.instances--;
    }
}

/************************************************************
 *
 ************************************************************/
function gobj_destroy_children(gobj)
{
    let dl_children = gobj.dl_children.slice();

    for(let i=0; i < dl_children.length; i++) {
        let child = dl_children[i];
        if (!gobj_is_destroying(child)) {
            gobj_destroy(child);
        }
    }
}

/************************************************************
 *  The SDF_REQUIRED attributes with no value, or null when there
 *  is none: what is empty is asked type by type, as in C.
 ************************************************************/
function gobj_check_required_attrs(gobj)
{
    const hs = gobj_hsdata(gobj);
    const missing = [];
    if(!is_array(gobj.gclass.attrs_table)) {
        return null;    // Error already logged by sdata_create()
    }

    for(const it of gobj.gclass.attrs_table) {
        if(!it.name || !(it.flag & sdata_flag_t.SDF_REQUIRED)) {
            continue;
        }
        const value = hs[it.name];
        switch(it.type) {
            case data_type_t.DTP_STRING:
                if(!is_string(value) || empty_string(value)) {
                    missing.push(it.name);
                }
                break;
            case data_type_t.DTP_LIST:
            case data_type_t.DTP_DICT:
            case data_type_t.DTP_JSON:
                if(empty_json(value)) {
                    missing.push(it.name);
                }
                break;
            case data_type_t.DTP_POINTER:
                if(!value) {
                    missing.push(it.name);
                }
                break;
            default:
                break;  // a boolean, an integer, a real: never empty
        }
    }
    return missing.length? missing : null;
}

/************************************************************
 *
 ************************************************************/
function gobj_start(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }
    if(gobj.running) {
        log_error(`${gobj_short_name(gobj)}: GObj ALREADY RUNNING`);
        return -1;
    }
    if(gobj.disabled) {
        log_error(`${gobj_short_name(gobj)}: GObj DISABLED`);
        return -1;
    }

    /*
     *  Check required attributes.
     */
    const required_attrs = gobj_check_required_attrs(gobj);
    if(required_attrs) {
        log_error(`${gobj_short_name(gobj)}: Cannot start without all required attributes: ` +
            JSON.stringify(required_attrs));
        return -1;
    }

    let tracea = __trace_gobj_start_stop__(gobj);
    if(tracea) {
        trace_machine(sprintf("⏺ ⏺ start: %s",
            gobj_full_name(gobj)
        ));
    }

    gobj.running = true;

    let ret = 0;
    if(gobj.gclass.gmt.mt_start) {
        const frame = push_dispatch_frame(gobj, "mt_start", frame_kind_t.FRAME_METHOD);
        try {
            ret = gobj.gclass.gmt.mt_start(gobj);
        } finally {
            pop_dispatch_frame(frame);
        }
    }
    return ret;
}

/***************************************************************************
 *  Start a gobj in a walk of its tree, and say whether that destroyed it.
 *
 *  A gclass may end itself in its own mt_start or mt_stop, and a walk of
 *  the tree must not go down into the children of a gobj that is gone.
 ***************************************************************************/
function start_destroys_it(gobj)
{
    const frame = push_dispatch_frame(gobj, "gobj_start", frame_kind_t.FRAME_WATCH);
    try {
        gobj_start(gobj);
    } finally {
        pop_dispatch_frame(frame);
    }
    return frame.destroyed;
}

/***************************************************************************
 *  Stop a gobj in a walk of its tree, and say whether that destroyed it.
 ***************************************************************************/
function stop_destroys_it(gobj)
{
    const frame = push_dispatch_frame(gobj, "gobj_stop", frame_kind_t.FRAME_WATCH);
    try {
        gobj_stop(gobj);
    } finally {
        pop_dispatch_frame(frame);
    }
    return frame.destroyed;
}

/***************************************************************************
 *  Start all children of the gobj.
 ***************************************************************************/
function cb_start_child(child, user_data, user_data2)
{
    if(child.gclass.gclass_flag & gclass_flag_t.gcflag_manual_start) {
        return 0;
    }
    if(!gobj_is_destroying(child) && !gobj_is_running(child) && !gobj_is_disabled(child)) {
        gobj_start(child);
    }
    return 0;
}
function gobj_start_children(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }

    return gobj_walk_gobj_children(gobj, walk_type_t.WALK_FIRST2LAST, cb_start_child, 0, 0);
}

/***************************************************************************
 *  Start this gobj and all children tree of the gobj.
 ***************************************************************************/
function cb_start_child_tree(child, user_data, user_data2)
{
    if(child.gclass.gclass_flag & gclass_flag_t.gcflag_manual_start) {
        return 1;
    }
    if(gobj_is_disabled(child)) {
        return 1;
    }
    if(!gobj_is_running(child)) {
        if(start_destroys_it(child)) {
            return 1;   // gone: no children of it to walk
        }
    }
    return 0;
}
function gobj_start_tree(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }

    let tracea = __trace_gobj_start_stop__(gobj);
    if(tracea) {
        trace_machine(sprintf("⏺ ⏺ ⏺ ⏺ start_tree: %s",
            gobj_full_name(gobj)
        ));
    }

    if((gobj.gclass.gclass_flag & gclass_flag_t.gcflag_manual_start)) {
        return 0;
    } else if(gobj.disabled) {
        return 0;
    } else {
        if(!gobj.running) {
            if(start_destroys_it(gobj)) {
                return 0;   // gone: no children of it to walk
            }
        }
    }
    return gobj_walk_gobj_children_tree(gobj, walk_type_t.WALK_TOP2BOTTOM, cb_start_child_tree, 0, 0);
}

/************************************************************
 *
 ************************************************************/
function gobj_stop(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }
    if(!gobj.running) {
        log_error(`${gobj_short_name(gobj)}: GObj NOT RUNNING`);
        return -1;
    }
    if(gobj.playing) {
        // It's auto-stopping but display error (magic but warn!).
        log_warning(`${gobj_short_name(gobj)}: GObj stopping without previous pause`);
        const frame = push_dispatch_frame(gobj, "gobj_pause", frame_kind_t.FRAME_WATCH);
        try {
            gobj_pause(gobj);
        } finally {
            pop_dispatch_frame(frame);
        }
        if(frame.destroyed) {
            return 0;   // its pause ended it: nothing left to stop
        }
    }

    let tracea = __trace_gobj_start_stop__(gobj);
    if(tracea) {
        trace_machine(sprintf("⏹ ⏹ stop: %s",
            gobj_full_name(gobj)
        ));
    }

    gobj.running = false;

    let ret = 0;
    if(gobj.gclass.gmt.mt_stop) {
        const frame = push_dispatch_frame(gobj, "mt_stop", frame_kind_t.FRAME_METHOD);
        try {
            ret = gobj.gclass.gmt.mt_stop(gobj);
        } finally {
            pop_dispatch_frame(frame);
        }
    }

    return ret;
}

/***************************************************************************
 *  Stop all children of the gobj.
 ***************************************************************************/
function cb_stop_child(child, user_data, user_data2)
{
    if(gobj_is_running(child)) {
        if(stop_destroys_it(child)) {
            return 1;   // gone: no children of it to walk
        }
    }
    return 0;
}
function gobj_stop_children(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }

    return gobj_walk_gobj_children(gobj, walk_type_t.WALK_FIRST2LAST, cb_stop_child, 0, 0);
}

/***************************************************************************
 *  Stop this gobj and all children tree of the gobj.
 ***************************************************************************/
function gobj_stop_tree(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }

    let tracea = __trace_gobj_start_stop__(gobj);
    if(tracea) {
        trace_machine(sprintf("⏹ ⏹ ⏹ ⏹ stop_tree: %s",
            gobj_full_name(gobj)
        ));
    }

    if(gobj_is_running(gobj)) {
        if(stop_destroys_it(gobj)) {
            return 0;   // gone: no children of it to walk
        }
    }
    return gobj_walk_gobj_children_tree(gobj, walk_type_t.WALK_TOP2BOTTOM, cb_stop_child, 0, 0);
}

/************************************************************
 *
 ************************************************************/
function gobj_play(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error(`gobj NULL or DESTROYED: ${gobj_short_name(gobj)}`);
        return -1;
    }
    if(gobj.playing) {
        log_error(`${gobj_short_name(gobj)}: GObj ALREADY PLAYING`);
        return -1;
    }
    if(gobj.disabled) {
        log_error(`${gobj_short_name(gobj)}: GObj DISABLED`);
        return -1;
    }
    if(!gobj_is_running(gobj)) {
        if(!(gobj.gclass.gclass_flag & gclass_flag_t.gcflag_required_start_to_play)) {
            // Default: It's auto-starting but display error (magic but warn!).
            log_warning(`${gobj_short_name(gobj)}: GObj playing without previous start`);
            if(start_destroys_it(gobj)) {
                return -1;  // its start ended it: nothing left to play
            }
            if(!gobj.running) {
                return -1;  // Error already logged: start refused, or stopped by its own mt_start
            }
        } else {
            log_error(`${gobj_short_name(gobj)}: Cannot play, start not done`);
            return -1;
        }
    }

    let tracea = __trace_gobj_start_stop__(gobj);
    if(tracea) {
        trace_machine(sprintf("⏯ ⏯ play: %s",
            gobj_full_name(gobj)
        ));
    }

    gobj.playing = true;

    let ret = 0;
    if(gobj.gclass.gmt.mt_play) {
        const frame = push_dispatch_frame(gobj, "mt_play", frame_kind_t.FRAME_METHOD);
        try {
            ret = gobj.gclass.gmt.mt_play(gobj);
        } finally {
            pop_dispatch_frame(frame);
        }
        /*  `ret === false` too: the C contract is an int and -1 is the
         *  failure, but a javascript mt_play says it with `false` — and
         *  `false < 0` is FALSE, so the gobj was left PLAYING after a play
         *  that failed.  */
        if((ret < 0 || ret === false) && !frame.destroyed) {
            gobj.playing = false;
        }
    }
    return ret;
}

/************************************************************
 *
 ************************************************************/
function gobj_pause(gobj)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }
    if(!gobj.playing) {
        log_error(`${gobj_short_name(gobj)}: GObj NOT PLAYING`);
        return -1;
    }

    let tracea = __trace_gobj_start_stop__(gobj);
    if(tracea) {
        trace_machine(sprintf("⏸ ⏸ pause: %s",
            gobj_full_name(gobj)
        ));
    }

    gobj.playing = false;

    if(gobj.gclass.gmt.mt_pause) {
        const frame = push_dispatch_frame(gobj, "mt_pause", frame_kind_t.FRAME_METHOD);
        try {
            return gobj.gclass.gmt.mt_pause(gobj);
        } finally {
            pop_dispatch_frame(frame);
        }
    } else {
        return 0;
    }
}

/************************************************************
 *
 ************************************************************/
function gobj_is_running(gobj)
{
    if(gobj_is_destroying(gobj)) {
        return false;
    }
    return gobj.running;
}

/************************************************************
 *
 ************************************************************/
function gobj_is_disabled(gobj)
{
    if(gobj_is_destroying(gobj)) {
        return true;
    }
    return gobj.disabled;
}

/************************************************************
 *
 ************************************************************/
function gobj_is_service(gobj)
{
    if(gobj && (gobj.gobj_flag & (gobj_flag_t.gobj_flag_service))) {
        return true;
    } else {
        return false;
    }
}

/************************************************************
 *
 ************************************************************/
function gobj_is_playing(gobj)
{
    if(gobj_is_destroying(gobj)) {
        return false;
    }
    return gobj.playing;
}

/************************************************************
 *
 ************************************************************/
function gobj_yuno()
{
    if(!__yuno__ || (__yuno__.obflag & obflag_t.obflag_destroyed)) {
        return null;
    }
    return __yuno__;
}

/************************************************************
 *
 ************************************************************/
function gobj_yuno_name()
{
    let yuno = gobj_yuno();
    if(!yuno) {
        return "";
    }
    return gobj_name(yuno);
}

/************************************************************
 *
 ************************************************************/
function gobj_yuno_role()
{
    let yuno = gobj_yuno();
    if(!yuno) {
        return "";
    }
    return gobj_read_str_attr(yuno, "yuno_role");
}

/************************************************************
 *
 ************************************************************/
function gobj_yuno_id()
{
    let yuno = gobj_yuno();
    if(!yuno) {
        return "";
    }
    return gobj_read_str_attr(yuno, "yuno_id");
}

/***************************************************************************
 *  Return name
 ***************************************************************************/
function gobj_name(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj bad type`);
        return null;
    }

    return gobj.gobj_name;
}

/***************************************************************************
 *  Return mach name. Same as gclass name.
 ***************************************************************************/
function gobj_gclass_name(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    return gobj.gclass.gclass_name;
}

/************************************************************
 *      get short name (gclass^name)
 ************************************************************/
function gobj_short_name(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj bad type`);
        return null;
    }

    return gobj.gclass.gclass_name + '^' + gobj_name(gobj);
}

/************************************************************
 *      Get full name
 ************************************************************/
function gobj_full_name(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    let full_name = gobj_short_name(gobj);
    let parent = gobj_parent(gobj);
    while(parent) {
        let prefix = gobj_short_name(parent);
        full_name = prefix + '`' + full_name;
        parent = gobj_parent(parent);
    }
    return full_name;
}

/************************************************************
 *
 ************************************************************/
function gobj_parent(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    return gobj.parent;
}

/************************************************************
 *
 ************************************************************/
function gobj_is_volatil(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    if(gobj.gobj_flag & gobj_flag_t.gobj_flag_volatil) {
        return true;
    }
    return false;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_is_pure_child(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    if(gobj.gobj_flag & gobj_flag_t.gobj_flag_pure_child) {
        return true;
    }
    return false;
}

/************************************************************
 *
 ************************************************************/
function gobj_is_destroying(gobj)
{
    if(!is_gobj(gobj)) {
        return true;
    }

    if(gobj.obflag & (obflag_t.obflag_destroyed|obflag_t.obflag_destroying)) {
        return true;
    }
    return false;
}

/************************************************************
 *
 ************************************************************/
function gobj_bottom_gobj(gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }
    return gobj.bottom_gobj;
}

/************************************************************
 *
 ************************************************************/
function gobj_set_bottom_gobj(gobj, bottom_gobj)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    if(gobj.bottom_gobj && bottom_gobj) {
        /*  As in C: only setting a second one is worth a warning; clearing
         *  it (a volatile bottom being destroyed) is not. */
        log_warning(`${gobj_short_name(gobj)}: bottom_gobj already set`);
    }
    gobj.bottom_gobj = bottom_gobj;
}

/***************************************************************************
 *  Return the data description of the attribute `attr`
 *  If `attr` is null returns full attr's table
 ***************************************************************************/
function gobj_attr_desc(gobj, attr, verbose)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    if(!attr) {
        return gobj.gclass.attrs_table;
    }

    return gclass_attr_desc(gobj.gclass, attr, verbose);
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_walk_gobj_children(
    gobj,
    walk_type,  // walk_type_t
    cb_walking,
    user_data,
    user_data2
) {
    if(gobj_is_destroying(gobj)) {
        log_error(`gobj NULL, destroying, or bad type`);
        return 0;
    }

    return rc_walk_by_list(gobj, new Set(), walk_type, cb_walking, user_data, user_data2);
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_walk_gobj_children_tree(
    gobj,
    walk_type,  // walk_type_t
    cb_walking,
    user_data,
    user_data2
) {
    if(gobj_is_destroying(gobj)) {
        log_error(`gobj NULL, destroying, or bad type`);
        return 0;
    }

    return rc_walk_by_tree(gobj, new Set(), walk_type, cb_walking, user_data, user_data2);
}

/***************************************************************
 *  Walking
 ***************************************************************/
/***************************************************************
 *  What a WALK CALLBACK answered, as the number the contract is
 *  written in: -1 stop the walk, 0 descend into the children,
 *  >0 do not descend.
 *
 *  A javascript callback that simply RETURNS NOTHING is the common
 *  case, and `undefined` is neither `< 0` nor `=== 0`, so the walk
 *  used to read it as "do not descend" and skipped the subtree in
 *  silence. Nothing is 0 here — the neutral answer, the one C gives
 *  when an action has nothing to say.
 *
 *  A boolean is NOT guessed: `true`/`false` could mean either half of
 *  this contract, so it is reported and taken as 0. A walk that
 *  silently loses a subtree is the thing this whole function exists
 *  to stop.
 ***************************************************************/
function walk_ret(ret)
{
    if(typeof ret === "number" && isFinite(ret)) {
        return ret;
    }
    if(ret === undefined || ret === null) {
        return 0;
    }
    log_error(
        `walk callback must return a NUMBER (-1 stop, 0 descend, >0 skip children), ` +
        `got ${typeof ret}: taken as 0`
    );
    return 0;
}

/***************************************************************
 *  Whether a walk steps over this gobj of the list of `owner`.
 *
 *  Each list is walked over a COPY of it, because a callback may destroy
 *  any gobj of the list, the current one included, or move one with
 *  gobj_change_parent(). One it destroyed is stepped over, as the C walk
 *  does; one it moved is no longer in this list, and is handed where the
 *  walk finds it now (7.26.27 handed it here AND there); and a gobj is
 *  never handed twice in one walk (`seen`), wherever it was moved.
 ***************************************************************/
function walk_steps_over(child, owner, seen)
{
    return gobj_is_destroying(child) || child.parent !== owner || seen.has(child);
}

function rc_walk_by_list(
    owner,              // gobj whose children are walked
    seen,               // Set of the gobjs handed in this walk
    walk_type,          // walk_type_t
    cb_walking,         // cb_walking_t
    user_data,
    user_data2
) {
    let iter = [...owner.dl_children];   // see walk_steps_over()

    let child;
    if(walk_type & walk_type_t.WALK_LAST2FIRST) {
        for(let i=iter.length; i>0; i--) {
            child = iter[i-1];
            if(walk_steps_over(child, owner, seen)) {
                continue;
            }
            seen.add(child);
            let ret = walk_ret((cb_walking)(child, user_data, user_data2));
            if(ret < 0) {
                return ret;
            }
        }
    } else {
        for(let i=0; i<iter.length; i++) {
            child = iter[i];
            if(walk_steps_over(child, owner, seen)) {
                continue;
            }
            seen.add(child);
            let ret = walk_ret((cb_walking)(child, user_data, user_data2));
            if(ret < 0) {
                return ret;
            }
        }
    }

    return 0;
}

/***************************************************************
 *  Walking
 *  If cb_walking return negative, the iter will stop.
 *  Valid options:
 *      WALK_BYLEVEL:
 *          WALK_FIRST2LAST
 *          or
 *          WALK_LAST2FIRST
 ***************************************************************/
function rc_walk_by_level(
    owner,              // gobj whose children are walked
    seen,               // Set of the gobjs handed in this walk
    walk_type,          // walk_type_t
    cb_walking,         // cb_walking_t
    user_data,
    user_data2
) {
    let iter = [...owner.dl_children];   // see walk_steps_over()
    if(walk_type & walk_type_t.WALK_LAST2FIRST) {
        iter.reverse();
    }

    /*
     *  First my children
     */
    let handed = [];
    for(const child of iter) {
        if(walk_steps_over(child, owner, seen)) {
            continue;
        }
        seen.add(child);
        handed.push(child);
        let ret = walk_ret((cb_walking)(child, user_data, user_data2));
        if(ret < 0) {
            return ret;
        }
    }

    /*
     *  Now child's children: of those handed here, even if moved since
     */
    for(const child of handed) {
        if(gobj_is_destroying(child)) {
            continue;
        }
        let ret = rc_walk_by_level(child, seen, walk_type, cb_walking, user_data, user_data2);
        if(ret < 0) {
            return ret;
        }
    }

    return 0;
}

/***************************************************************
 *  Walking
 *  If cb_walking return negative, the iter will stop.
 *                return 0, continue
 *                return positive, step current branch (only in WALK_TOP2BOTTOM)
 *  Valid options:
 *      WALK_TOP2BOTTOM
 *      or
 *      WALK_BOTTOM2TOP
 *      or
 *      WALK_BYLEVEL:
 *          WALK_FIRST2LAST
 *          or
 *          WALK_LAST2FIRST
 ***************************************************************/
function rc_walk_by_tree(
    owner,              // gobj whose children are walked
    seen,               // Set of the gobjs handed in this walk
    walk_type,          // walk_type_t
    cb_walking,         // cb_walking_t
    user_data,
    user_data2
) {
    if(walk_type & walk_type_t.WALK_BYLEVEL) {
        return rc_walk_by_level(owner, seen, walk_type, cb_walking, user_data, user_data2);
    }

    let iter = [...owner.dl_children];   // see walk_steps_over()

    let ret;
    let child;
    if(walk_type & walk_type_t.WALK_BOTTOM2TOP) {
        for(let i=iter.length; i>0; i--) {
            child = iter[i-1];
            if(walk_steps_over(child, owner, seen)) {
                continue;
            }

            ret = rc_walk_by_tree(child, seen, walk_type, cb_walking, user_data, user_data2);
            if(ret < 0) {
                return ret;
            }

            if(gobj_is_destroying(child)) {
                continue;   // its children's walk ended it
            }
            seen.add(child);
            ret = walk_ret((cb_walking)(child, user_data, user_data2));
            if(ret < 0) {
                return ret;
            }

        }
    } else {
        for(let i=0; i<iter.length; i++) {
            child = iter[i];
            if(walk_steps_over(child, owner, seen)) {
                continue;
            }

            seen.add(child);
            ret = walk_ret((cb_walking)(child, user_data, user_data2));
            if(ret < 0) {
                return ret;
            } else if(ret === 0 && !gobj_is_destroying(child)) {
                ret = rc_walk_by_tree(child, seen, walk_type, cb_walking, user_data, user_data2);
                if(ret < 0) {
                    return ret;
                }
            } else {
                // positive, or gone: continue next
            }
        }
    }

    return 0;
}

/************************************************************
 *
 ************************************************************/
function its_me(gobj, shortname)
{
    let n = shortname.split("^");
    let gobj_name_ =null;
    let gclass_name_ = null;
    if(n.length === 2) {
        gclass_name_ = n[0];
        gobj_name_ = n[1];
        if(gclass_name_ !== gobj_gclass_name(gobj)) {
            return false;
        }
    } else if(n.length === 1) {
        gobj_name_ = n[0];
    } else {
        return false;
    }
    return gobj_name_ === gobj_name(gobj);
}

/************************************************************
 *
 ************************************************************/
function gobj_find_gobj(gobj, path)
{
    if(empty_string(path)) {
        return null;
    }
    /*
     *  WARNING code repeated
     */
    const path_ = path.toLowerCase();
    if(path_ === "__default_service__") {
        return __default_service__;
    }
    if(path_ === "__yuno__" || path_ === "__root__") {
        return __yuno__;
    }

    return gobj_search_path(__yuno__, path);
}

/***************************************************************************
 *  Match child.
 ***************************************************************************/
function gobj_match_gobj(gobj, jn_filter)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return false;
    }

    let __gclass_name__ = jn_filter.__gclass_name__;
    let __gobj_name__ = jn_filter.__gobj_name__;
    let __prefix_gobj_name__ = jn_filter.__prefix_gobj_name__;
    let __disabled__ = jn_filter.__disabled__;
    let __state__ = jn_filter.__state__;

    /*
     *  Check the system keys of the jn_filter used in find loop
     */
    if(__gclass_name__) {
        if(__gclass_name__ !== gobj_gclass_name(gobj)) {
            return false;
        }
    }
    if(__gobj_name__) {
        if(__gobj_name__ !== gobj_name(gobj)) {
            return false;
        }
    }
    if(__prefix_gobj_name__) {
        let l = __prefix_gobj_name__.length;
        let name = gobj_name(gobj).substring(0, l);
        if(__prefix_gobj_name__ !== name) {
            return false;
        }
    }
    if(__state__) {
        let state = gobj_current_state(gobj);
        if(__state__ !== state) {
            return false;
        }
    }

    let jn_attrs = gobj.jn_attrs;

    for(const key of Object.keys(jn_filter)) {
        if(key === "__gclass_name__" ||
                key === "__gobj_name__" ||
                key === "__prefix_gobj_name__" ||
                key === "__disabled__" ||
                key === "__state__") {
            continue;
        }
        if(gobj_has_attr(gobj, key)) {
            if(jn_attrs[key] !== jn_filter[key]) {
                return false;
            }
        }
    }
    return true;
}

/***************************************************************************
 *  Returns the first matched child.
 ***************************************************************************/
function gobj_find_child(gobj, jn_filter)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return null;
    }

    const dl_children = gobj.dl_children;
    for(let i=0; i < dl_children.length; i++) {
        const child = dl_children[i];
        if(gobj_match_gobj(child, jn_filter)) {
            return child;
        }
    }

    return null;
}

/************************************************************
 *  Return child's list matched with kw attributes
 ************************************************************/
function gobj_match_children(gobj, jn_filter)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return null;
    }

    jn_filter = jn_filter || {};
    let children = [];

    const dl_children = gobj.dl_children;
    for(let i=0; i < dl_children.length; i++) {
        const child = dl_children[i];
        if(gobj_match_gobj(child, jn_filter)) {
            children.push(child);
        }
    }

    return children;
}

/************************************************************
 *  Returns the matched children searching in the tree.
 ************************************************************/
function gobj_match_children_tree(gobj, jn_filter)
{
    jn_filter = jn_filter || {};

    function _walk_child_tree(d, o)
    {
        let dl_children = o.dl_children;
        for (let i=0; i < dl_children.length; i++) {
            let child = dl_children[i];
            if(gobj_match_gobj(child, jn_filter)) {
                d.push(child);
            }
            _walk_child_tree(d, child);
        }
    }

    let list = [];
    _walk_child_tree(list, gobj);
    return list;
}

/***************************************************************************
 *  Return the object searched by path.
 *  The separator of tree's gobj must be '`'
 ***************************************************************************/
function gobj_search_path(gobj, path)
{
    if(!path) {
        return null;
    }
    /*
     *  Get node and compare with this
     */
    let p = path.split("`");
    let shortname = p[0];
    if(!its_me(gobj, shortname)) {
        return null;
    }
    if(p.length===1) {
        // No more nodes
        return gobj;
    }

    /*
     *  Get next node and compare with children
     */
    let n = p[1];
    let nn = n.split("^");
    let filter = {};
    if(nn.length === 1) {
        filter.__gobj_name__ = nn;
    } else {
        filter.__gclass_name__ = nn[0];
        filter.__gobj_name__ = nn[1];
    }

    /*
     *  Search in children
     */
    let child = gobj_find_child(gobj, filter);
    if(!child) {
        return null;
    }
    p.splice(0, 1);
    p = p.join("`");
    return gobj_search_path(child, p);
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_has_attr(gobj, name)
{
    if(empty_string(name)) {
        return false; // WARNING must be a silence function!
    }
    return !!gclass_attr_desc(gobj.gclass, name, false);
}

/***************************************************************************
 *  Has `gobj`, or a gobj of its chain of bottoms, the attribute `name`?
 *  The chain the attribute readers walk (gobj_read_bool_attr() and the
 *  rest): an attribute is read from the first gobj that declares it. As
 *  gobj_has_bottom_attr() of C. Silent, as gobj_has_attr().
 ***************************************************************************/
function gobj_has_bottom_attr(gobj, name)
{
    while(gobj) {
        if(gobj_has_attr(gobj, name)) {
            return true;
        }
        gobj = gobj.bottom_gobj;
    }
    return false;
}

/************************************************************
 *
 ************************************************************/
function gobj_read_attr(gobj, name, src)
{
    let jn_attrs = gobj.jn_attrs;

    // TODO implement inherited attributes
    // TODO if attribute not found then find in bottom gobj
    if(name in jn_attrs) {
        if(Object.prototype.hasOwnProperty.call(jn_attrs, name)) {
            // TODO must be a item2json, to call mt_reading
            let value = jn_attrs[name];
            if(gobj.gclass.gmt.mt_reading) {
                return gobj.gclass.gmt.mt_reading(gobj, name, value);
            }
            return value;
        }
    }
    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return null;
}

/***************************************************************************
 *  ATTR: read
 ***************************************************************************/
function gobj_read_attrs(
    gobj,
    include_flag, // sdata_flag_t
    src
) {
    let jn_attrs = {};

    let sdata_desc = gobj.gclass.attrs_table;

    for(let i=0; i < sdata_desc.length; i++) {
        const it = sdata_desc[i];
        if(!it.name) {
            continue;
        }

        if(include_flag === -1 || (it.flag & include_flag)) {
            let value;
            if(gobj.gclass.gmt.mt_reading &&
               !(gobj.obflag & obflag_t.obflag_destroyed)) {
                value = gobj.gclass.gmt.mt_reading(gobj, it.name);
                if(value === undefined) {
                    value = json_object_get(gobj.jn_attrs, it.name);
                }
            } else {
                value = json_object_get(gobj.jn_attrs, it.name);
            }
            json_object_set(jn_attrs, it.name, value);
        }
    }

    return jn_attrs;
}

/***************************************************************************
 *  ATTR: read bool
 ***************************************************************************/
function gobj_read_bool_attr(gobj, name)
{
    if(name) {
        if(strcasecmp(name, "__disabled__")===0) {
            return gobj_is_disabled(gobj);
        } else if(strcasecmp(name, "__running__")===0) {
            return gobj_is_running(gobj);
        } else if(strcasecmp(name, "__playing__")===0) {
            return gobj_is_playing(gobj);
        } else if(strcasecmp(name, "__service__")===0) {
            return gobj_is_service(gobj);
        }
    }

    let hs = gobj_hsdata2(gobj, name, false);
    if(hs) {
        if(gobj.gclass.gmt.mt_reading) {
            if(!(gobj.obflag & obflag_t.obflag_destroyed)) {
                return gobj.gclass.gmt.mt_reading(gobj, name);
            }
        }
        return json_object_get(hs, name);
    }

    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return 0;
}

/***************************************************************************
 *  ATTR: read
 ***************************************************************************/
function gobj_read_integer_attr(gobj, name)
{
    if(name && strcasecmp(name, "__trace_level__")===0) {
        // TODO return gobj_trace_level(gobj);
    }

    let hs = gobj_hsdata2(gobj, name, false);
    if(hs) {
        if(gobj.gclass.gmt.mt_reading) {
            if(!(gobj.obflag & obflag_t.obflag_destroyed)) {
                return gobj.gclass.gmt.mt_reading(gobj, name);
            }
        }
        return json_object_get(hs, name);
    }

    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return 0;
}

/***************************************************************************
 *  ATTR: read
 ***************************************************************************/
function gobj_read_str_attr(gobj, name)
{
    if(name && strcasecmp(name, "__state__")===0) {
        return gobj_current_state(gobj);
    }

    let hs = gobj_hsdata2(gobj, name, false);
    if(hs) {
        if(gobj.gclass.gmt.mt_reading) {
            if(!(gobj.obflag & obflag_t.obflag_destroyed)) {
                return gobj.gclass.gmt.mt_reading(gobj, name);
            }
        }
        return json_object_get(hs, name);
    }

    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return 0;
}

/***************************************************************************
 *  ATTR: read
 ***************************************************************************/
function gobj_read_pointer_attr(gobj, name)
{
    let hs = gobj_hsdata2(gobj, name, false);
    if(hs) {
        if(gobj.gclass.gmt.mt_reading) {
            if(!(gobj.obflag & obflag_t.obflag_destroyed)) {
                return gobj.gclass.gmt.mt_reading(gobj, name);
            }
        }
        return json_object_get(hs, name);
    }

    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return 0;
}

/************************************************************
 *
 ************************************************************/
function gobj_write_attr(
    gobj,
    path, // If it has ` then segments are gobj and leaf is the attribute (+bottom)
    value,
    src
) {
    // TODO implement inherited attributes
    // TODO if attribute not found then find in bottom gobj

    if(!is_string(path)) {
        log_error(sprintf(
            "gobj_write_attr(%s): path must be a string",
            gobj_short_name(gobj))
        );
        return -1;
    }
    let jn_attrs = gobj.jn_attrs;

    let ss = path.split("`");
    if(ss.length<=1) {
        let key = path;
        if(key in jn_attrs) {
            if(Object.prototype.hasOwnProperty.call(jn_attrs, key)) {
                return write_attr_value(gobj, key, value);
            }
        }
        log_error(sprintf("gobj_write_attr(%s): attr not found '%s'", gobj_short_name(gobj), key));
        return -1;
    }

    let key;
    let len = ss.length;
    for(let i=0; i<len; i++) {
        key = ss[i];
        let child = gobj_find_child(gobj, {"__gobj_name__": key});
        if(child && i<len-1) {
            gobj = child;
            continue;
        }

        // TODO this write in childs, is not well checked!
        let jn_attrs = gobj.jn_attrs;

        if(key in jn_attrs) {
            if(Object.prototype.hasOwnProperty.call(jn_attrs, key)) {
                return write_attr_value(gobj, key, value);
            }
        }
        break;
    }

    log_error(sprintf("gobj_write_attr(%s): attr not found '%s'", gobj_short_name(gobj), key));
    return -1;
}

/***************************************************************************
 *  The value written to the attr `key` of `gobj`, read as its type as the C
 *  kernel reads it (json2item(): it writes priv and calls mt_writing too).
 *  Up to 7.26.21 gobj_write_attr() wrote it raw.
 ***************************************************************************/
function write_attr_value(gobj, key, value)
{
    const it = gobj_attr_desc(gobj, key, false);
    if(!it) {
        log_error(sprintf("gobj_write_attr(%s): attr without description '%s'", gobj_short_name(gobj), key));
        return -1;
    }
    if(value === undefined && TYPES_READ.includes(it.type)) {
        log_attr_value_refused(gobj, it, value, null);  // an explicit write of nothing; in a kw it is an absent key
        return -1;
    }
    return json2item(gobj, gobj.jn_attrs, it, value);
}

/***************************************************************************
 *  The value a typed writer writes, read as ITS type by the grammar of
 *  json2item() (a C writer takes its C type: a string is never read as a
 *  number there). Return {value} or {refused} (logged): the attr keeps its
 *  value. A string writer takes null and undefined as "", any other json
 *  as its text, as a DTP_STRING attr reads them; it refuses only a value
 *  with no json text (circular, a BigInt).
 ***************************************************************************/
function typed_writer_value(gobj, name, type, value)
{
    let r;
    if(DTP_IS_STRING(type)) {
        if(value === null || value === undefined) {
            return {value: ""};
        }
        if(is_string(value)) {
            return {value: value};
        }
        r = {value: json_text_of(value), refused: NO_JSON_TEXT};
    } else {
        r = command_parameter_from_json(type, value);
    }
    if(r.value === undefined) {
        let holder = gobj;
        while(holder && !gobj_has_attr(holder, name)) {
            holder = holder.bottom_gobj;
        }
        const it = holder? gobj_attr_desc(holder, name, false) : null;
        log_attr_value_refused(gobj, {name: name, type: type, flag: it? it.flag : 0}, value, r.refused);
        return {refused: true};
    }
    return {value: r.value};
}

/***************************************************************************
 *  WRITE - high level
 ***************************************************************************/
function sdata_write_default_values(
    gobj,
    include_flag,   // sdata_flag_t
    exclude_flag    // sdata_flag_t
)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }

    let sdata_desc = gobj.gclass.attrs_table;

    for(let i=0; i < sdata_desc.length; i++) {
        const it = sdata_desc[i];
        if(!it.name) {
            continue;
        }

        if(exclude_flag && (it.flag & exclude_flag)) {
            continue;
        }
        if(include_flag === -1 || (it.flag & include_flag)) {
            set_default(gobj, gobj.jn_attrs, it);

            // New, write automatically the defined private data, in JS is possible do it
            // (the value set, not set_default()'s return, which is always 0)
            if(is_object(gobj.priv) && Object.prototype.hasOwnProperty.call(gobj.priv, it.name)) {
                gobj.priv[it.name] = gobj.jn_attrs[it.name];
            }

            // Now mt_writing is only informative, not needed to update priv
            if(gobj.gclass.gmt.mt_writing) {
                gobj.gclass.gmt.mt_writing(gobj, it.name);
            }
        }
    }
    return 0;
}

/***************************************************************************
 *  ATTR: write
 *  Reset volatile attributes
 ***************************************************************************/
function gobj_reset_volatil_attrs(gobj)
{
    return sdata_write_default_values(
        gobj,
        sdata_flag_t.SDF_VOLATIL, // include_flag
        0 // exclude_flag
    );
}

/***************************************************************************
 *  ATTR: write
 ***************************************************************************/
function gobj_write_attrs(
    gobj,
    kw,
    include_flag,  // sdata_flag_t
    src
) {
    let hs = gobj_hsdata(gobj);
    let ret = 0;
    for (const [attr, jn_value] of Object.entries(kw)) {
        let it = gobj_attr_desc(gobj, attr, true);
        if(!it) {
            continue;
        }
        if(!(include_flag === -1 || (it.flag & include_flag))) {
            continue;
        }
        ret += json2item(gobj, hs, it, jn_value);
    }

    return ret;
}

/***************************************************************************
 *  ATTR: write
 ***************************************************************************/
function gobj_write_bool_attr(gobj, name, value)
{
    let hs = gobj_hsdata2(gobj, name, false);
    if(hs) {
        const v = typed_writer_value(gobj, name, data_type_t.DTP_BOOLEAN, value);
        if(v.refused) {
            return -1;  // Error already logged, the attr keeps its value
        }
        hs[name] = v.value;

        // New, write automatically the defined private data, in JS is possible do it
        if(is_object(gobj.priv) && Object.prototype.hasOwnProperty.call(gobj.priv, name)) {
            gobj.priv[name] = hs[name];     // the coerced value, as the attr holds it
        }

        // Avoid call to mt_writing before mt_create or destroyed!
        if((gobj.obflag & obflag_t.obflag_created) && !(gobj.obflag & obflag_t.obflag_destroyed)) {
            // Now mt_writing is only informative, not needed to update priv
            if(gobj.gclass.gmt.mt_writing) {
                gobj.gclass.gmt.mt_writing(gobj, name);
            }
        }
        return 0;
    }

    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return -1;
}

/***************************************************************************
 *  ATTR: write
 ***************************************************************************/
function gobj_write_integer_attr(gobj, name, value)
{
    let hs = gobj_hsdata2(gobj, name, false);
    if(hs) {
        const v = typed_writer_value(gobj, name, data_type_t.DTP_INTEGER, value);
        if(v.refused) {
            return -1;  // Error already logged, the attr keeps its value
        }
        hs[name] = v.value;

        // New, write automatically the defined private data, in JS is possible do it
        if(is_object(gobj.priv) && Object.prototype.hasOwnProperty.call(gobj.priv, name)) {
            gobj.priv[name] = hs[name];     // the coerced value, as the attr holds it
        }

        // Avoid call to mt_writing before mt_create or destroyed!
        if((gobj.obflag & obflag_t.obflag_created) && !(gobj.obflag & obflag_t.obflag_destroyed)) {
            // Now mt_writing is only informative, not needed to update priv
            if(gobj.gclass.gmt.mt_writing) {
                gobj.gclass.gmt.mt_writing(gobj, name);
            }
        }
        return 0;
    }

    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return -1;
}

/***************************************************************************
 *  ATTR: write
 ***************************************************************************/
function gobj_write_str_attr(gobj, name, value)
{
    let hs = gobj_hsdata2(gobj, name, false);
    if(hs) {
        const v = typed_writer_value(gobj, name, data_type_t.DTP_STRING, value);
        if(v.refused) {
            return -1;  // Error already logged, the attr keeps its value
        }
        hs[name] = v.value;

        // New, write automatically the defined private data, in JS is possible do it
        if(is_object(gobj.priv) && Object.prototype.hasOwnProperty.call(gobj.priv, name)) {
            gobj.priv[name] = hs[name];     // the coerced value, as the attr holds it
        }

        // Avoid call to mt_writing before mt_create or destroyed!
        if((gobj.obflag & obflag_t.obflag_created) && !(gobj.obflag & obflag_t.obflag_destroyed)) {
            // Now mt_writing is only informative, not needed to update priv
            if(gobj.gclass.gmt.mt_writing) {
                gobj.gclass.gmt.mt_writing(gobj, name);
            }
        }
        return 0;
    }

    log_error(`${gobj_short_name(gobj)}: GClass Attribute NOT FOUND, attr ${name}`);
    return -1;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_change_state(gobj, state_name)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return null;
    }

    if(gobj.current_state.state_name === state_name) {
        return false;
    }
    let new_state = _find_state(gobj.gclass, state_name);
    if(!new_state) {
        log_error(`${gobj_short_name(gobj)}: state unknown, state ${state_name}`);
        return false;
    }
    gobj.last_state = gobj.current_state;
    gobj.current_state = new_state;

    let tracea = is_machine_tracing(gobj, "EV_STATE_CHANGED");
    let tracea_states = __trace_gobj_states__(gobj) ? true : false;
    if(tracea || tracea_states) {
        if(__trace_machine_format__ === 1) {
            /*  No state line, like the C kernel: in the simpler shape the
             *  transition line already carries the state it ran in, and a
             *  second line per change doubles the trace to say it again. */
        } else {
            trace_machine(sprintf("🔀🔀 mach(%s%s^%s), new st(%s), prev st(%s)",
                (!gobj.running)?"!!":"",
                gobj_gclass_name(gobj), gobj_name(gobj),
                gobj_current_state(gobj),
                gobj.last_state.state_name
            ));
        }
    }

    // TODO let kw_st = {};
    // kw_st["previous_state"] = gobj.last_state.state_name;
    // kw_st["current_state"] = gobj.current_state.state_name;
    //
    // if(gobj.gclass.gmt.mt_state_changed) {
    //     gobj.gclass.gmt.mt_state_changed(gobj, "EV_STATE_CHANGED", kw_st);
    // } else {
    //     gobj_publish_event(gobj, "EV_STATE_CHANGED", kw_st);
    // }

    return true;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_current_state(gobj)
{
    /*
     *  Aligned with the C kernel's gobj_current_state(): only NULL-guard
     *  and return the state name. A gobj being destroyed still has a
     *  valid current_state, and reporting it is harmless — callers test
     *  it against a state string. (Do NOT log on obflag_destroying here:
     *  destroy tears down subscriptions, which calls mt_subscription_*
     *  whose first line reads this; a log there is a false positive.)
     */
    if(!is_gobj(gobj)) {
        log_error("hgobj NULL");
        return "";
    }

    return gobj.current_state.state_name;
}

/************************************************************
 *        Change parent
 ************************************************************/
function gobj_change_parent(gobj, parent)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }
    if(!(parent instanceof GObj)) {
        log_error(`${gobj_short_name(gobj)}: gobj_change_parent() BAD TYPE of parent`);
        return -1;
    }
    if(gobj_is_destroying(parent)) {
        log_error(`${gobj_short_name(gobj)}: gobj_change_parent() parent NULL or DESTROYED`);
        return -1;
    }
    for(let p = parent; p; p = p.parent) {
        if(p === gobj) {
            log_error(`${gobj_short_name(gobj)}: gobj_change_parent() a gobj cannot be its own ancestor: ` +
                `${gobj_short_name(parent)}`);
            return -1;
        }
    }

    /*--------------------------------------*
     *      Remove from current parent
     *--------------------------------------*/
    if(gobj.parent && gobj.parent.gclass.gmt.mt_child_removed) {
        gobj.parent.gclass.gmt.mt_child_removed(gobj.parent, gobj);
    }
    if (gobj.parent) {
        _remove_child(gobj.parent, gobj);
        gobj.parent = null;
    }

    /*--------------------------------------*
     *      Add to new parent
     *--------------------------------------*/
    _add_child(parent, gobj);

    /*--------------------------------------*
     *  Inform to parent
     *-------------------------------------*/
    if(parent.gclass.gmt.mt_child_added) {
        let trace_creation = __trace_gobj_create_delete__(gobj);
        if(trace_creation) {
            log_debug(sprintf("👦👦🔵 child_added(%s): %s", gobj_full_name(parent), gobj_short_name(gobj)));
        }
        parent.gclass.gmt.mt_child_added(parent, gobj);
    }

    return 0;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_event_type( // silent function
    gobj,
    event,
    include_system_events
)
{
    if(!is_gobj(gobj)) {
        log_error(`gobj NULL of bad type`);
        return null;
    }

    let event_type = gclass_event_type(gobj.gclass, event);
    if(event_type) {
        return event_type;
    }

    if(include_system_events) {
        /*
         *  Check global (gobj) output events
         */
        const size = dl_global_event_types.length;
        const dl = dl_global_event_types;

        for(let i=0; i<size; i++) {
            let event_type = dl[i];
            if(event_type.event_name && event_type.event_name === event) {
                return event_type;
            }
        }
    }

    return null;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_has_event(gobj, event, event_flag)
{
    let event_type = gobj_event_type(gobj, event, false);
    if(!event_type) {
        return false;
    }

    if(event_flag && !(event_type.event_flag & event_flag)) {
        return false;
    }

    return true;
}

/***************************************************************************
 *  Call the local method `lmethod` of the gclass of `gobj`: a function
 *  of its `lmt` (the 5th argument of gclass_create(), an object
 *  {name: function}), called as fn(gobj, lmethod, kw, src). Return what
 *  the method returns. As gobj_local_method() of C: the name is the whole
 *  name, in any case of letters (an exact key is looked up first). A gobj
 *  that is not there or destroyed, or a method that is not there, is an
 *  ERROR, and the answer is null.
 ***************************************************************************/
function gobj_local_method(gobj, lmethod, kw, src)
{
    if(!gobj || !(gobj instanceof GObj) || (gobj.obflag & obflag_t.obflag_destroyed)) {
        log_error(`gobj_local_method(): gobj NULL or DESTROYED, lmethod ${lmethod}`);
        return null;
    }
    if(empty_string(lmethod)) {
        log_error(`${gobj_short_name(gobj)}: gobj_local_method(): lmethod EMPTY`);
        return null;
    }

    const lmt = gobj.gclass.lmt;
    let fn = null;
    if(lmt && typeof lmt === "object") {
        if(Object.prototype.hasOwnProperty.call(lmt, lmethod)) {
            fn = lmt[lmethod];
        } else {
            const name = lmethod.toLowerCase();
            for(const key of Object.keys(lmt)) {
                if(key.toLowerCase() === name) {
                    fn = lmt[key];
                    break;
                }
            }
        }
    }
    if(typeof fn !== "function") {
        log_error(`${gobj_short_name(gobj)}: local method NOT FOUND: ${lmethod}`);
        return null;
    }
    return fn(gobj, lmethod, kw, src);
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_has_output_event(gobj, event, event_flag)
{
    let event_type = gobj_event_type(gobj, event, false);
    if(!event_type) {
        return false;
    }

    if(event_flag && !(event_type.event_flag & event_flag)) {
        return false;
    }

    if(!(event_type.event_flag & event_flag_t.EVF_OUTPUT_EVENT)) {
        return false;
    }

    return true;
}

/************************************************************
 *      Posted events: gobj_send_event(), but on the next turn
 *
 *  Same contract as the C side (see gobj.h). It exists to get out of the
 *  stack you are standing on: gobj_publish_event() dispatches synchronously,
 *  so a subscriber action runs inside the publisher's own stack, and
 *  destroying that publisher there dismantles what is still iterating.
 *
 *  The queue is drained with setTimeout(0) and NOT with queueMicrotask():
 *  a microtask runs before the browser can paint or handle an input, so a
 *  chain of posted events would hold the page exactly the way it used to
 *  hold the event loop in C. A macrotask gives the browser its turn between
 *  one event and the next.
 *
 *  Delivery is a SNAPSHOT: the events queued when the drain begins are the
 *  ones delivered in it, and whatever an action posts while it runs waits
 *  for the following turn.
 ************************************************************/
const MAX_POSTED_EVENTS = 10000;
let __dl_posted_events__ = [];
let __posted_events_scheduled__ = false;

function gobj_post_event(dst, event, kw, src)
{
    if(!dst || !(dst instanceof GObj)) {
        log_error(`gobj_post_event(): gobj dst NULL, event ${event}`);
        return -1;
    }
    if(dst.obflag & (obflag_t.obflag_destroyed|obflag_t.obflag_destroying)) {
        log_error(`gobj_post_event(): gobj dst DESTROYING, event ${event}`);
        return -1;
    }
    if(empty_string(event)) {
        log_error(`gobj_post_event(): event EMPTY`);
        return -1;
    }

    /*
     *  Checked now, not when it is delivered: otherwise the
     *  "Event NOT DEFINED in state" arrives a turn later, with a stack that
     *  points at the drain instead of at whoever posted it.
     */
    if(!gobj_has_event(dst, event, 0)) {
        log_error(
            `gobj_post_event(): event NOT DEFINED in gclass ` +
            `${gobj_gclass_name(dst)}, event ${event}`
        );
        return -1;
    }

    if(__dl_posted_events__.length >= MAX_POSTED_EVENTS) {
        log_error(
            `gobj_post_event(): too many posted events, this is NOT a work ` +
            `queue, event ${event}, pending ${__dl_posted_events__.length}`
        );
        return -1;
    }

    __dl_posted_events__.push({dst: dst, event: event, kw: kw, src: src});

    if(is_machine_tracing(dst, event) && !is_machine_not_tracing(src, event)) {
        trace_machine(sprintf("📬 posted(%s%s), ev: %s, pending: %d",
            (!dst.running)?"!!":"",
            gobj_short_name(dst),
            event,
            __dl_posted_events__.length
        ));
    }

    if(!__posted_events_scheduled__) {
        __posted_events_scheduled__ = true;
        setTimeout(gobj_deliver_posted_events, 0);
    }

    return 0;
}

/************************************************************
 *      How many posted events wait for delivery
 ************************************************************/
function gobj_posted_events_size()
{
    return __dl_posted_events__.length;
}

/************************************************************
 *      Deliver the posted events. One turn, one snapshot.
 ************************************************************/
function gobj_deliver_posted_events()
{
    __posted_events_scheduled__ = false;

    let snapshot = __dl_posted_events__;
    __dl_posted_events__ = [];

    let delivered = 0;
    for(let i = 0; i < snapshot.length; i++) {
        const msg = snapshot[i];
        if(msg.dst.obflag & (obflag_t.obflag_destroyed|obflag_t.obflag_destroying)) {
            continue;   // destroyed after it was queued, in this same snapshot
        }
        try {
            gobj_send_event(msg.dst, msg.event, msg.kw, msg.src);
        } catch(e) {
            /*  An action threw (already logged): the rest of the snapshot
             *  is put back, ahead of what was posted meanwhile, and goes
             *  out on the next turn instead of being lost. */
            __dl_posted_events__ = snapshot.slice(i + 1).concat(__dl_posted_events__);
            if(__dl_posted_events__.length > 0 && !__posted_events_scheduled__) {
                __posted_events_scheduled__ = true;
                setTimeout(gobj_deliver_posted_events, 0);
            }
            throw e;
        }
        delivered++;
    }

    /*
     *  What the actions posted while this ran is already in the new list.
     */
    if(__dl_posted_events__.length > 0 && !__posted_events_scheduled__) {
        __posted_events_scheduled__ = true;
        setTimeout(gobj_deliver_posted_events, 0);
    }

    return delivered;
}

/************************************************************
 *      Take a gobj out of the queue of posted events.
 *
 *  Called from gobj_destroy(), and the two halves are not the same thing:
 *  as DESTINATION the entry is dropped, as SOURCE only the pointer is
 *  cleared -- the destination still wants its event, and it arrives with
 *  src null, which every action already has to accept.
 ************************************************************/
function purge_posted_events(gobj)
{
    if(__dl_posted_events__.length === 0) {
        return;
    }
    for(let msg of __dl_posted_events__) {
        if(msg.src === gobj) {
            msg.src = null;
        }
    }
    __dl_posted_events__ = __dl_posted_events__.filter(msg => msg.dst !== gobj);
}

/************************************************************
 *  A dispatch begins: its frame goes on top of the chain.
 *  Every push is paired with a pop in a `finally`: an action
 *  that throws must not leave its frame on the chain.
 ************************************************************/
function push_dispatch_frame(gobj, event, kind)
{
    const frame = {
        prev:       __dispatch_top__,
        gobj:       gobj,
        event:      event,
        kind:       kind,
        destroyed:  false   // gobj_destroy() of `gobj` ran while the frame was live
    };
    __dispatch_top__ = frame;
    return frame;
}

function pop_dispatch_frame(frame)
{
    __dispatch_top__ = frame.prev;
}

/************************************************************
 *  Every dispatch in progress of `gobj` learns that it is
 *  destroyed. Only its own frames: each child destroyed with
 *  it marks its own, in its own gobj_destroy().
 ************************************************************/
function mark_dispatch_frames_destroyed(gobj)
{
    for(let f = __dispatch_top__; f; f = f.prev) {
        if(f.gobj === gobj) {
            f.destroyed = true;
        }
    }
}

/************************************************************
 *  Is the innermost live publication of `gobj` its EV_STOPPED?
 *  Then the stop contract holds for it: that is the last thing
 *  it does with itself.
 ************************************************************/
function said_farewell(gobj)
{
    for(let f = __dispatch_top__; f; f = f.prev) {
        if(f.kind === frame_kind_t.FRAME_PUBLICATION && !f.destroyed && f.gobj === gobj) {
            return f.event === "EV_STOPPED";
        }
    }
    return false;
}

/************************************************************
 *  A gobj must not be destroyed under code that is still
 *  running on it -- the C kernel's check, with its exemptions
 *  and its fields, so both runtimes report the same defect the
 *  same way.
 *
 *  `gobj` is about to be destroyed, and with it its whole
 *  subtree. Every live frame of a gobj of that subtree is code
 *  that goes on when the destroy returns, on a gobj that is gone
 *  (C_TIMER right after its EV_TIMEOUT). It is an ERROR, except
 *  for:
 *
 *  - the innermost frame: it is the code that destroys, and
 *    knows it (a gobj that destroys itself in its own action);
 *
 *  - the frames of a gobj whose innermost publication is
 *    EV_STOPPED: the stop contract, its host destroys it there;
 *
 *  - the watch frames, which run no gclass code of their own.
 *
 *  The destroy goes on: this only says it, once. The fix is to
 *  defer the destroy with gobj_post_event().
 ************************************************************/
function check_destroy_under_running_code(gobj)
{
    const top = __dispatch_top__;
    if(!top) {
        return;
    }

    for(let f = top.prev; f; f = f.prev) {
        if(f.destroyed || f.kind === frame_kind_t.FRAME_WATCH) {
            continue;
        }

        let in_tree = false;
        for(let p = f.gobj; p; p = p.parent) {
            if(p === gobj) {
                in_tree = true;
                break;
            }
        }
        if(!in_tree) {
            continue;
        }

        if(said_farewell(f.gobj)) {
            continue;
        }

        const destroyer = top.destroyed? "(destroyed)" : gobj_full_name(top.gobj);
        const stack = String(new Error().stack || "").split("\n").slice(2).join("\n");
        if(f.kind === frame_kind_t.FRAME_PUBLICATION) {
            log_error(
                `Destroying a gobj while its tree is publishing: ` +
                `destroying ${gobj_full_name(gobj)}, ` +
                `publisher ${gobj_full_name(f.gobj)}, ` +
                `event ${f.event || ""}, ` +
                `destroyer ${destroyer}, ` +
                `inner_event ${top.event || ""}. ` +
                `Defer it with gobj_post_event(): a subscriber must not destroy ` +
                `the tree of its publisher synchronously. stack:\n${stack}`
            );
        } else {
            log_error(
                `Destroying a gobj while one of its actions is still running: ` +
                `destroying ${gobj_full_name(gobj)}, ` +
                `running ${gobj_full_name(f.gobj)}, ` +
                `event ${f.event || ""}, ` +
                `destroyer ${destroyer}, ` +
                `inner_event ${top.event || ""}. ` +
                `Defer it with gobj_post_event(): an inner dispatch must not destroy ` +
                `a gobj that an outer one is running on. stack:\n${stack}`
            );
        }
        return;
    }
}

/************************************************************
 *      send_event
 ************************************************************/
function gobj_send_event(dst, event, kw, src)
{
    if(!dst || !(dst instanceof GObj)) {
        log_error(`gobj dst NULL`);
        return -1;
    }

    if(dst.obflag & (obflag_t.obflag_destroyed|obflag_t.obflag_destroying)) {
        log_error(`gobj dst DESTROYED`);
        return -1;
    }

    let state = dst.current_state;
    if(!state) {
        log_error(`${gobj_short_name(dst)}: current_state NULL`);
        return -1;
    }

    /*----------------------------------*
     *  Find the event/action in state
     *----------------------------------*/
    let tracea = is_machine_tracing(dst, event) && !is_machine_not_tracing(src, event);

    __inside__ ++;

    let event_action = _find_event_action(state, event);
    if(!event_action) {
        if(dst.gclass.gmt.mt_inject_event) {
            __inside__ --;
            if(tracea) {
                if(__trace_machine_format__ === 1) {
                    trace_machine(sprintf("🔜 %s %s%s %s",
                        event?event:"",
                        (!dst.running)?"!!":"",
                        gobj_short_name(dst),
                        state.state_name
                    ));
                } else {
                    trace_machine(sprintf("🔃 mach(%s%s), st: %s, ev: %s, from(%s%s)",
                        (!dst.running)?"!!":"",
                        gobj_short_name(dst),
                        state.state_name,
                        event?event:"",
                        (src && !src.running)?"!!":"",
                        gobj_short_name(src)
                    ));
                }
                if(kw) {
                    if(__trace_gobj_ev_kw__(dst)) {
                        if(json_object_size(kw)) {
                            trace_json_masked(kw);
                        }
                    }
                }
            }
            /*  A frame of its own too: a destroy the injection makes must
             *  know which gobj is running.  */
            const frame = push_dispatch_frame(dst, event, frame_kind_t.FRAME_ACTION);
            try {
                return dst.gclass.gmt.mt_inject_event(dst, event, kw, src);
            } finally {
                pop_dispatch_frame(frame);
            }
        }

        if(tracea) {
            trace_machine(sprintf(
                "📛 mach(%s%s^%s), st: %s, ev: %s, 📛📛ERROR Event NOT DEFINED in state📛📛, from(%s%s^%s)",
                (!dst.running)?"!!":"",
                gobj_gclass_name(dst), gobj_name(dst),
                state.state_name,
                event?event:"",
                (src && !src.running)?"!!":"",
                gobj_gclass_name(src), gobj_name(src)
            ));
        }
        log_error(`📛📛 Event NOT DEFINED in state 📛📛: ${gobj_short_name(dst)}, ${state.state_name}, ${event}`);

        __inside__ --;

        return -1;
    }

    /*----------------------------------*
     *      Check AUTHZ
     *----------------------------------*/
//     if(ev_desc.authz & EV_AUTHZ_INJECT) {
//     }

    /*----------------------------------*
     *      Exec the event
     *----------------------------------*/
    if(tracea) {
        if(__trace_machine_format__ === 1) {
            /*  Compact one-liner, like the C kernel's trace_machine_format==1. */
            trace_machine(sprintf("🔄 %s %s%s %s from %s%s",
                event?event:"",
                (!dst.running)?"!!":"",
                gobj_short_name(dst),
                state.state_name,
                (src && !src.running)?"!!":"",
                gobj_short_name(src)
            ));
        } else {
            let action_name = "";
            if(event_action.action) {
                action_name = get_function_name(event_action.action);
            }
            trace_machine(sprintf("🔄 mach(%s%s^%s), st: %s, ev: %s%s%s, ac: %s, from(%s%s^%s)",
                (!dst.running)?"!!":"",
                gobj_gclass_name(dst), gobj_name(dst),
                state.state_name,
                "", //On_Black RBlue,
                event?event:"",
                "", //Color_Off,
                action_name,
                (src && !src.running)?"!!":"",
                gobj_gclass_name(src), gobj_name(src)
            ));
        }
        if(kw) {
            if(__trace_gobj_ev_kw__(dst)) {
                if(json_object_size(kw)) {
                    trace_json_masked(kw);
                }
            }
        }
    }

    /*
     *  IMPORTANT HACK
     *  Set new state BEFORE run 'action'
     *
     *  The next state is changed before executing the action.
     *  If you don’t like this behavior, set the next-state to NULL
     *  and use change_state() to change the state inside the actions.
     */
    const frame = push_dispatch_frame(dst, event, frame_kind_t.FRAME_ACTION);

    let ret = -1;
    try {
        if(event_action.next_state) {
            gobj_change_state(dst, event_action.next_state);
        }
        if(event_action.action) {
            // Execute the action
            ret = (event_action.action)(dst, event, kw, src);
        } else {
            // No action, there is nothing amiss!.
        }
    } catch(e) {
        /*  The exception goes on (a test must still fail on it), but it
         *  is logged once, where it happened, and the depth of the trace
         *  is put back: it grew for ever after the first throw. */
        __inside__ --;
        if(!(e && e.__gobj_logged__)) {
            log_error(
                `${gobj_short_name(dst)}: action of ${event} in ` +
                `${state.state_name} THREW: ${e && e.stack? e.stack: e}`
            );
            try {
                e.__gobj_logged__ = true;
            } catch(e2) {
                // a thrown primitive cannot carry the mark
            }
        }
        throw e;
    } finally {
        pop_dispatch_frame(frame);
    }

    if(tracea && __trace_machine_format__ !== 1 && !frame.destroyed) {
        trace_machine(sprintf("<- mach(%s%s^%s), st: %s, ev: %s, ret: %d",
            (!dst.running)?"!!":"",
            gobj_gclass_name(dst), gobj_name(dst),
            dst.current_state.state_name,
            event?event:"",
            is_number(ret)?ret:0
        ));
    }

    __inside__ --;

    return ret;
}

/*
 *  The same bits as the C kernel's subs_flag_t. Up to gobj-js 7.25.9 hard
 *  was 0x1 and own 0x2; nothing reads the number across the wire or from
 *  a store (a subscription is local to its runtime), but a trace of it
 *  said another thing than C's.
 */
const subs_flag_t = Object.freeze({
__rename_event_name__   : 0x00000001,   // delivered as `renamed_event`
__hard_subscription__   : 0x00000002,
__own_event__           : 0x00000004,   // If gobj_send_event return -1 don't continue publishing
});

/***************************************************************************
 *  The event types of every registered gclass, by their name in lower
 *  case: {name: [event_type, ...]}, each list in the order the gclasses
 *  were registered. Made at the first question after a gclass or an event
 *  is added or taken off, so it holds the declared names and no other.
 ***************************************************************************/
function event_type_index()
{
    if(_event_type_index) {
        return _event_type_index;
    }
    let index = new Map();
    for(let gclass_name in _gclass_register) {
        for(let event_type of _gclass_register[gclass_name].dl_events) {
            let lower = event_type.event_name.toLowerCase();
            let same = index.get(lower);
            if(same) {
                same.push(event_type);
            } else {
                index.set(lower, [event_type]);
            }
        }
    }
    _event_type_index = index;
    return index;
}

/***************************************************************************
 *  The event type of `event_name` in any registered gclass whose flags
 *  hold one of `event_flag` (0: any), null if none. The C kernel's
 *  gobj_find_event_type(): any case, gclasses only. With `verbose` a miss
 *  is logged, with the name as it was given: never verbose for a name
 *  that came from a peer.
 ***************************************************************************/
function gobj_find_event_type(event_name, event_flag, verbose)
{
    let same = event_type_index().get(String(event_name).toLowerCase());
    if(same) {
        for(let event_type of same) {
            if(!event_flag || (event_type.event_flag & event_flag)) {
                return event_type;
            }
        }
    }
    if(verbose) {
        log_error(`EVENT NOT FOUND: ${event_name}`);
    }
    return null;
}

/*
 *
 */
const subscription_desc = [
/*-ATTR-type--------------------name-----------flag-default-description---------- */
SDATA(data_type_t.DTP_POINTER,  "publisher",    0,  null,   "publisher gobj"),
SDATA(data_type_t.DTP_POINTER,  "subscriber",   0,  null,   "subscriber gobj"),
SDATA(data_type_t.DTP_STRING,   "event",        0,  "",     "event name subscribed"),
SDATA(data_type_t.DTP_STRING,   "renamed_event",0,  "",     "rename event name"),
SDATA(data_type_t.DTP_INTEGER,  "subs_flag",    0,  0,      "subscription flag"),
SDATA(data_type_t.DTP_JSON,     "__config__",   0,  null,   "subscription config"),
SDATA(data_type_t.DTP_JSON,     "__global__",   0,  null,   "global kw, merge in publishing"),
SDATA(data_type_t.DTP_JSON,     "__local__",    0,  null,   "local kw, remove in publishing"),
SDATA(data_type_t.DTP_JSON,     "__filter__",   0,  null,   "filter kw, filter in publishing"),
SDATA(data_type_t.DTP_STRING,   "__service__",  0,  "",      "subscription service"),
SDATA_END()
];

/***************************************************************************
 *
 ***************************************************************************/
function _create_subscription(
    publisher,
    event,
    kw,
    subscriber)
{
    let subs = sdata_create(publisher, subscription_desc);
    json_object_set_new(subs, "event", event);
    json_object_set_new(subs, "subscriber", subscriber);
    json_object_set_new(subs, "publisher", publisher);

    let subs_flag = 0;

    if(kw) {
        let __config__ = kw_get_dict(publisher, kw, "__config__", null);
        let __global__ = kw_get_dict(publisher, kw, "__global__", null);
        let __local__ = kw_get_dict(publisher, kw, "__local__", null);
        let __filter__ = kw_get_dict_value(publisher, kw, "__filter__", null);
        let __service__ = kw_get_str(publisher, kw, "__service__", "");

        if(json_size(__global__)>0) {
            let kw_clone = json_deep_copy(__global__);
            json_object_set_new(subs, "__global__", kw_clone);
        }
        if(json_size(__config__)>0) {
            let kw_clone = json_deep_copy(__config__);
            json_object_set_new(subs, "__config__", kw_clone);

            /*
             *  A rename to an event that some gclass declares becomes the
             *  subscription's `renamed_event`, as in C; one that no gclass
             *  declares is logged and stays in the stored __config__.
             *  Up to gobj-js 7.25.8 it always stayed there, and nothing
             *  was renamed.
             */
            let renamed_event = kw_get_str(publisher, kw_clone, "__rename_event_name__", "");
            if(!empty_string(renamed_event)) {
                let event_type = gobj_find_event_type(renamed_event, 0, false);
                if(event_type) {
                    json_object_set_new(subs, "renamed_event", event_type.event_name);
                    delete kw_clone.__rename_event_name__;
                    subs_flag |= subs_flag_t.__rename_event_name__;

                    let kw_global = kw_get_dict(publisher, subs, "__global__", null);
                    if(!is_object(kw_global)) {
                        kw_global = {};
                        json_object_set_new(subs, "__global__", kw_global);
                    }
                    kw_global.__original_event_name__ = event;
                } else {
                    log_error(`${gobj_short_name(publisher)}: EVENT NOT FOUND (__rename_event_name__: ${renamed_event})`);
                }
            }

            if(kw_has_key(kw_clone, "__hard_subscription__")) {
                let hard_subscription = kw_get_bool(publisher,
                    kw_clone, "__hard_subscription__", false
                );
                json_object_del(kw_clone, "__hard_subscription__");
                if(hard_subscription) {
                    subs_flag |= subs_flag_t.__hard_subscription__;
                }
            }
            if(kw_has_key(kw_clone, "__own_event__")) {
                let own_event= kw_get_bool(publisher,
                    kw_clone, "__own_event__", false
                );
                json_object_del(kw_clone, "__own_event__");
                if(own_event) {
                    subs_flag |= subs_flag_t.__own_event__;
                }
            }
        }
        if(json_size(__local__)>0) {
            let kw_clone = json_deep_copy(__local__);
            json_object_set_new(subs, "__local__", kw_clone);
        }
        if(json_size(__filter__)>0) {
            let kw_clone = json_deep_copy(__filter__);
            json_object_set_new(subs, "__filter__", kw_clone);
        }
        if(!empty_string(__service__)) {
           json_object_set_new(subs, "__service__", __service__);
        }
    }
    json_object_set_new(subs, "subs_flag", subs_flag);

    return subs;
}

/***************************************************************************
 *  The kw to find the subscriptions a (un)subscription `kw` names: `kw` as
 *  _create_subscription() stores it, as the C kernel's
 *  _subscription_match_kw(). The three `__config__` keys the framework
 *  reads (__hard_subscription__, __own_event__, __rename_event_name__)
 *  become the subs_flag and are taken out of the stored `__config__`, and
 *  a renamed event adds `__original_event_name__` to the stored
 *  `__global__`: with `kw` as it came, the same kw matched no subscription,
 *  a repeat of it was made twice (the subscriber got each event twice) and
 *  its withdrawal found nothing. A known renamed event is returned in
 *  `renamed_event`, which _match_subscription() compares: a plain and a
 *  renamed subscription, or two renames of one event, are two. A rename
 *  that no gclass declares stays in the stored `__config__`, and in this
 *  one. Up to gobj-js 7.25.8 the kw was compared as it came, and
 *  `__rename_event_name__` always stayed in the stored `__config__`: a
 *  plain kw with the rest of that __config__ found no repeat (two
 *  subscriptions where C has one).
 *  Return {kw, renamed_event}; renamed_event is "" when kw does not rename.
 ***************************************************************************/
function _subscription_match_kw(kw, event)
{
    let __config__ = kw ? kw.__config__ : null;
    if(!is_object(__config__) ||
        (!kw_has_key(__config__, "__hard_subscription__") &&
         !kw_has_key(__config__, "__own_event__") &&
         !kw_has_key(__config__, "__rename_event_name__"))) {
        return {kw: kw, renamed_event: ""};
    }

    let kw_match = json_object_update({}, kw);
    let config_match = json_object_update({}, __config__);
    kw_match.__config__ = config_match;
    let renamed_event = "";

    let rename = config_match.__rename_event_name__;
    let event_type = (typeof rename === "string" && !empty_string(rename)) ?
        gobj_find_event_type(rename, 0, false) : null;
    if(event_type) {
        renamed_event = event_type.event_name;
        delete config_match.__rename_event_name__;
        if(event && json_size(kw_match.__global__) > 0) {
            kw_match.__global__ = json_object_update(
                json_object_update({}, kw_match.__global__),
                {__original_event_name__: event}
            );
        }
    }

    delete config_match.__hard_subscription__;
    delete config_match.__own_event__;
    return {kw: kw_match, renamed_event: renamed_event};
}

/***************************************************************************
 *  Match subscription
 ***************************************************************************/
function _match_subscription(
    subs,
    publisher,
    event,
    renamed_event,  // "" or null: any
    kw,
    subscriber
) {
    let __config__ = kw_get_dict(publisher, kw, "__config__", null);
    let __global__ = kw_get_dict(publisher, kw, "__global__", null);
    let __local__ = kw_get_dict(publisher, kw, "__local__", null);
    let __filter__ = kw_get_dict_value(publisher, kw, "__filter__", null);

    let match = true;

    if(publisher) {
        let publisher_ = kw_get_pointer(null, subs, "publisher", null);
        if(publisher !== publisher_) {
            match = false;
        }
    }

    if(subscriber) {
        let subscriber_ = kw_get_pointer(null, subs, "subscriber", null);
        if(subscriber !== subscriber_) {
            match = false;
        }
    }

    if(event) {
        let event_ = kw_get_str(null, subs, "event", "");
        if(event !== event_) {
            match = false;
        }
    }

    if(renamed_event) {
        let renamed_event_ = kw_get_str(null, subs, "renamed_event", "");
        if(renamed_event !== renamed_event_) {
            match = false;
        }
    }

    if(json_size(__config__)>0) {
        let kw_config = kw_get_dict(null, subs, "__config__", null);
        if(json_size(kw_config)>0) {
            if(!json_is_identical(kw_config, __config__)) {
                match = false;
            }
        } else {
            match = false;
        }
    }
    if(json_size(__global__)>0) {
        let kw_global = kw_get_dict(null, subs, "__global__", null);
        if(json_size(kw_global)>0) {
            if(!json_is_identical(kw_global, __global__)) {
                match = false;
            }
        } else {
            match = false;
        }
    }
    if(json_size(__local__)>0) {
        let kw_local = kw_get_dict(null, subs, "__local__", null);
        if(json_size(kw_local)>0) {
            if(!json_is_identical(kw_local, __local__)) {
                match = false;
            }
        } else {
            match = false;
        }
    }
    if(json_size(__filter__)>0) {
        let kw_filter = kw_get_dict_value(null, subs, "__filter__", null);
        if(json_size(kw_filter)>0) {
            if(!json_is_identical(kw_filter, __filter__)) {
                match = false;
            }
        } else {
            match = false;
        }
    }

    return match;
}

/***************************************************************************
 *  Return a list of subscriptions in the list dl_subs
 *  filtering by matching:
 *      publisher
 *      event,
 *      kw (__config__, __global__, __local__, __filter__),
 *      subscriber
 ***************************************************************************/
function _find_subscriptions(
    dl_subs,
    publisher,
    event,
    renamed_event,  // "" or null: any
    kw,
    subscriber
) {
    let iter = [];

    for(let i=0; i<dl_subs.length; i++) {
        let subs = dl_subs[i];
        if(_match_subscription(
            subs,
            publisher,
            event,
            renamed_event,
            kw, // NOT owned
            subscriber
        )) {
            json_array_append(iter, subs);
        }
    }

    return iter;
}

/***************************************************************************
 *  Find idx of the subscription `subs` itself in dl_subs, -1 not found.
 *  Up to gobj-js 7.25.8 it was the first entry whose fields matched `subs`:
 *  a subscription already removed took a live one that matched it (a plain
 *  one matches every other of its event and subscriber).
 ***************************************************************************/
function _get_subs_idx(
    dl_subs,
    subs
) {
    return dl_subs.indexOf(subs);
}

/***************************************************************************
 *  Delete subscription in publisher and subscriber.
 *  Return 0 removed, -1 a hard one kept (only `force` removes it), 1 it
 *  was not there any more: already removed, as a stale reference is, or by
 *  the mt_subscription_deleted() of an earlier entry of the same list. The
 *  caller says which is an error. As in C.
 ***************************************************************************/
function _delete_subscription(
    gobj,
    subs,
    force,
    not_inform
) {
    let publisher = kw_get_pointer(gobj, subs, "publisher", null, kw_flag_t.KW_REQUIRED);
    let subscriber = kw_get_pointer(gobj, subs, "subscriber", null, kw_flag_t.KW_REQUIRED);
    let event = kw_get_str(gobj, subs, "event", "", kw_flag_t.KW_REQUIRED);
    let subs_flag = kw_get_int(gobj, subs, "subs_flag", null, kw_flag_t.KW_REQUIRED);
    let hard_subscription = (subs_flag & subs_flag_t.__hard_subscription__)?1:0;

    /*-------------------------------*
     *  Check if hard subscription
     *-------------------------------*/
    if(hard_subscription) {
        if(!force) {
            return -1;
        }
    }

    let tracea = __trace_gobj_subscriptions__(subscriber) || __trace_gobj_subscriptions__(publisher);

    /*-------------------------------------------------*
     *  A subscription already removed is not informed
     *-------------------------------------------------*/
    if(_get_subs_idx(publisher.dl_subscriptions, subs) < 0) {
        if(tracea) {
            trace_machine(sprintf(
                "💜💜👎 unsubscribing event '%s': publisher %s, subscriber'%s', ALREADY REMOVED",
                event?event:"",
                gobj_short_name(publisher),
                gobj_short_name(subscriber)
            ));
        }
        return 1;
    }

    /*-----------------------------*
     *          Trace
     *-----------------------------*/
    if(tracea) {
        trace_machine(sprintf(
            "💜💜👎 unsubscribing event '%s': publisher %s, subscriber'%s'",
            event?event:"",
            gobj_short_name(publisher),
            gobj_short_name(subscriber)
        ));
        trace_json(subs);
    }

    /*------------------------------------------------*
     *      Inform (BEFORE) of subscription removed
     *------------------------------------------------*/
    if(!(publisher.obflag & obflag_t.obflag_destroyed)) {
        if(!not_inform) {
            if(publisher.gclass.gmt.mt_subscription_deleted) {
                publisher.gclass.gmt.mt_subscription_deleted(
                    publisher,
                    subs
                );
            }
        }
    }

    /*--------------------------------*
     *      Delete subscription
     *--------------------------------*/
    let idx = _get_subs_idx(publisher.dl_subscriptions, subs);

    if(idx >= 0) {
        subs[SUBS_REMOVED] = true;
        json_array_remove(publisher.dl_subscriptions, idx);
    } else {
        log_error(`${gobj_short_name(gobj)}: subscription in publisher not found`);
        trace_json(subs);
    }

    idx = _get_subs_idx(subscriber.dl_subscribings, subs);
    if(idx >= 0) {
        json_array_remove(subscriber.dl_subscribings, idx);
    } else {
        log_error(`${gobj_short_name(gobj)}: subscription in subscriber not found`);
        trace_json(subs);
    }

    return 0;
}

/***************************************************************************
 *  Subscribe to an event
 *
 *  event is only one event (not a string list like ginsfsm).
 *
 *  See .h
 ***************************************************************************/
function gobj_subscribe_event(
    publisher,
    event,
    kw,
    subscriber)
{
    if(kw == null) {
        kw = {};
    }

    /*---------------------*
     *  Check something
     *---------------------*/
    if(!publisher) {
        log_error(`publisher NULL: ev ${event}`);
        return 0;
    }
    if(!subscriber) {
        log_error(`subscriber NULL: ev ${event}`);
        return 0;
    }

    const IGNORED_KEYS = new Set(
        ["__config__", "__global__", "__local__", "__filter__", "__service__"]
    );
    Object.keys(kw).forEach(key => {
        if (!IGNORED_KEYS.has(key)) {
            log_error(`${gobj_short_name(publisher)}: key ignored in subscription (key: ${key}, event: ${event})`);
        }
    });

    /*--------------------------------------------------------------*
     *  Event must be in output event list
     *  You can avoid this with gcflag_no_check_output_events flag
     *--------------------------------------------------------------*/
    if(!empty_string(event)) {
        if(!gobj_has_output_event(publisher, event, event_flag_t.EVF_OUTPUT_EVENT)) {
            if(!(publisher.gclass.gclass_flag & gclass_flag_t.gcflag_no_check_output_events)) {
                log_error(`event NOT in output event list: ${gobj_short_name(publisher)}, ${event}`);
                return 0;
            }
        }
    } else {
        event = "";  // In C use NULL, in JS or others use ""
    }

    /*-------------------------------------------------*
     *  Check AUTHZ
     *-------------------------------------------------*/

    /*------------------------------*
     *  Find repeated subscription
     *------------------------------*/
    let match = _subscription_match_kw(kw, event);
    let dl_subs = _find_subscriptions(
        publisher.dl_subscriptions,
        publisher,
        event,
        match.renamed_event,
        match.kw,
        subscriber
    );

    /*
     *  A HARD subscription that matches stays, and it is the answer: only
     *  gobj_unsubscribe_list() with force removes it, so it cannot be
     *  overridden. Up to gobj-js 7.25.8 the override below left it in place
     *  silently and made a second one.
     */
    let subs_hard = null;
    for(let i=0; i<dl_subs.length; i++) {
        let subs_flag_ = kw_get_int(publisher, dl_subs[i], "subs_flag", 0, kw_flag_t.KW_REQUIRED);
        if(subs_flag_ & subs_flag_t.__hard_subscription__) {
            subs_hard = dl_subs[i];
            break;
        }
    }
    if(subs_hard) {
        log_warning(`${gobj_short_name(publisher)}: Hard subscription REPEATED, the one there is kept and returned (event: ${event}, subscriber: ${gobj_short_name(subscriber)})`);
        return subs_hard;
    }

    if(json_array_size(dl_subs) > 0) {
        log_error(`${gobj_short_name(publisher)}: ${json_array_size(dl_subs)} subscription(s) REPEATED, will be deleted and override`);
        trace_json(dl_subs, "subscription REPEATED");
        gobj_unsubscribe_list(publisher, dl_subs, false);
    }

    /*-----------------------------*
     *  Create subscription
     *-----------------------------*/
    let subs = _create_subscription(
        publisher,
        event,
        kw,
        subscriber
    );
    if(!subs) {
        log_error(`${gobj_short_name(publisher)}: _create_subscription() FAILED`);
        return 0;
    }

    json_array_append(publisher.dl_subscriptions, subs);
    json_array_append(subscriber.dl_subscribings, subs);

    /*-----------------------------*
     *          Trace
     *-----------------------------*/
    let tracea = __trace_gobj_subscriptions__(subscriber) || __trace_gobj_subscriptions__(publisher);
    if(tracea) {
        trace_machine(sprintf(
            "💜💜👍 subscribing event '%s', publisher '%s', subscriber %s",
            event?event:"",
            gobj_short_name(publisher),
            gobj_short_name(subscriber)
        ));
        if(kw && (__trace_gobj_ev_kw__(subscriber) || __trace_gobj_ev_kw__(publisher))) {
            trace_json_masked(kw);
        }
    }

    /*--------------------------------*
     *      Inform new subscription
     *--------------------------------*/
    if(publisher.gclass.gmt.mt_subscription_added) {
        let result = publisher.gclass.gmt.mt_subscription_added(
            publisher,
            subs
        );
        /*  `false` as well as a negative: the hook refuses the subscription,
         *  and in javascript that is how it says so.  */
        if(result < 0 || result === false) {
            _delete_subscription(publisher, subs, true, true);
            subs = 0;
        }
    }

    return subs;
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_unsubscribe_event(
    publisher,
    event,
    kw,
    subscriber)
{
    if(kw == null) {
        kw = {};
    }

    /*---------------------*
     *  Check something
     *---------------------*/
    if(!publisher) {
        log_error(`publisher NULL: ev ${event}`);
        return 0;
    }
    if(!subscriber) {
        log_error(`subscriber NULL: ev ${event}`);
        return 0;
    }

    const IGNORED_KEYS = new Set(
        ["__config__", "__global__", "__local__", "__filter__", "__service__"]
    );
    Object.keys(kw).forEach(key => {
        if (!IGNORED_KEYS.has(key)) {
            log_error(`${gobj_short_name(publisher)}: key ignored in subscription (key: ${key}, event: ${event})`);
        }
    });

    /*--------------------------------------------------------------*
     *  Event must be in output event list
     *  You can avoid this with gcflag_no_check_output_events flag
     *--------------------------------------------------------------*/
    if(!empty_string(event)) {
        if(!gobj_has_output_event(publisher, event, event_flag_t.EVF_OUTPUT_EVENT)) {
            if(!(publisher.gclass.gclass_flag & gclass_flag_t.gcflag_no_check_output_events)) {
                log_error(`event NOT in output event list: ${gobj_short_name(publisher)}, ev ${event}`);
                return 0;
            }
        }
    } else {
        event = "";  // In C use NULL, in JS or others use ""
    }

    /*-----------------------------*
     *      Find subscription
     *-----------------------------*/
    let match = _subscription_match_kw(kw, event);
    let dl_subs = _find_subscriptions(
        publisher.dl_subscriptions,
        publisher,
        event,
        match.renamed_event,
        match.kw,
        subscriber
    );

    let deleted = 0;
    let kept_hard = 0;
    let already_removed = 0;
    for(let i=0; i<dl_subs.length; i++) {
        let subs = dl_subs[i];
        let ret = _delete_subscription(publisher, subs, false, false);
        if(ret === 0) {
            deleted++;
        } else if(ret < 0) {
            kept_hard++;    // a hard subscription goes only with force
        } else {
            /*
             *  Withdrawn meanwhile, by the mt_subscription_deleted() of an
             *  entry before it: gone, as asked, and no hard one kept
             */
            already_removed++;
        }
    }

    if(kept_hard) {
        log_warning(`${gobj_short_name(publisher)}: Hard subscription not removed, only gobj_unsubscribe_list() with force removes it (event: ${event}, hard: ${kept_hard})`);
    } else if(!deleted && !already_removed) {
        log_warning(`${gobj_short_name(publisher)}: No subscription found`);
        trace_json_masked(kw, "No subscription found");
    }

    return 0;
}

/***************************************************************************
 *  Unsubscribe a list of subscription hsdata
 ***************************************************************************/
function gobj_unsubscribe_list(
    gobj,
    dl_subs,
    force // delete hard_subscription subs too
)
{
    let dl = [...dl_subs];
    let already_removed = 0;
    for(let i=0; i<dl.length; i++) {
        let subs = dl[i];
        if(_delete_subscription(gobj, subs, force, false) > 0) {
            already_removed++;
        }
    }
    if(already_removed) {
        /*
         *  A stale reference, or one the mt_subscription_deleted() of an
         *  entry before it withdrew: nothing to remove, and no live
         *  subscription is taken in its place
         */
        log_warning(`${gobj_short_name(gobj)}: Subscription(s) already removed, nothing to remove (count: ${already_removed})`);
    }
    return 0;
}

/***************************************************************************
 *  Return a list of subscriptions in the publisher gobj,
 *  filtering by matching:
 *      event,
 *      kw (__config__, __global__, __local__, __filter__),
 *      subscriber
 ***************************************************************************/
function gobj_find_subscriptions(
    publisher,
    event,
    kw,
    subscriber)
{
    if(kw == null) {
        kw = {};
    }
    return _find_subscriptions(
        publisher.dl_subscriptions,
        publisher,
        event,
        null,
        kw,
        subscriber
    );
}

/***************************************************************************
 *
 ***************************************************************************/
function gobj_list_subscriptions(gobj2view)
{
    let subscriptions = gobj_find_subscriptions(
        gobj2view,
        null,   // event,
        null,   // kw (__config__, __global__, __local__)
        null    // subscriber
    );
    for(let i=0; i<subscriptions.length; i++) {
        let sub = subscriptions[i];
        let publisher = kw_get_pointer(gobj2view, sub, "publisher", null, kw_flag_t.KW_REQUIRED);
        let subscriber = kw_get_pointer(gobj2view, sub, "subscriber", null, kw_flag_t.KW_REQUIRED);
        let event_ = kw_get_str(gobj2view, sub, "event", "", kw_flag_t.KW_REQUIRED);

        json_object_set_new(sub, "s_event", event_);
        json_object_set_new(sub, "s_publisher", gobj_short_name(publisher));
        json_object_set_new(sub, "s_subscriber", gobj_short_name(subscriber));
    }

    let subscribings = gobj_find_subscribings( // Return is YOURS
        gobj2view,
        0,      // event,
        null,   // kw (__config__, __global__, __local__)
        0       // subscriber
    );
    for(let i=0; i<subscribings.length; i++) {
        let sub = subscribings[i];
        let publisher = kw_get_pointer(gobj2view, sub, "publisher", null, kw_flag_t.KW_REQUIRED);
        let subscriber = kw_get_pointer(gobj2view, sub, "subscriber", null, kw_flag_t.KW_REQUIRED);
        let event_ = kw_get_str(gobj2view, sub, "event", "", kw_flag_t.KW_REQUIRED);

        json_object_set_new(sub, "s_event", event_);
        json_object_set_new(sub, "s_publisher", gobj_short_name(publisher));
        json_object_set_new(sub, "s_subscriber", gobj_short_name(subscriber));
    }

    return {
        "subscriptions": subscriptions,
        "subscribings": subscribings,
        "total subscriptions": json_array_size(subscriptions),
        "total_subscribings": json_array_size(subscribings)
    };
}

/***************************************************************************
 *  Return a list of subscribings
 *  filtering by matching:
 *      event,
 *      kw (__config__, __global__, __local__, __filter__),
 *      subscriber
 ***************************************************************************/
function gobj_find_subscribings(
    subscriber,
    event,
    kw,             // kw (__config__, __global__, __local__, __filter__)
    publisher
)
{
    return _find_subscriptions(
        subscriber.dl_subscribings,
        publisher,
        event,
        null,
        kw,
        subscriber
    );
}

/***************************************************************************
 *  Return the sum of returns of gobj_send_event
 ***************************************************************************/
function gobj_publish_event(
    publisher,
    event,
    kw)
{
    if(!is_object(kw)) {
        kw = {};
    }

    /*---------------------*
     *  Check something
     *---------------------*/
    if(!publisher || publisher.obflag & (obflag_t.obflag_destroyed|obflag_t.obflag_destroying)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }
    if(empty_string(event)) {
        log_error(`${gobj_short_name(publisher)}: event EMPTY`);
        return -1;
    }

    /*--------------------------------------------------------------*
     *  Event must be in output event list
     *  You can avoid this with gcflag_no_check_output_events flag
     *--------------------------------------------------------------*/
    let ev = gobj_event_type(publisher, event, true);
    if(!(ev && (ev.event_flag & (event_flag_t.EVF_SYSTEM_EVENT|event_flag_t.EVF_OUTPUT_EVENT)))) {
        /*
         *  HACK ev can be null,
         *  there are gclasses like c_iogate that are intermediate of other events.
         */
        if(!(publisher.gclass.gclass_flag & gclass_flag_t.gcflag_no_check_output_events)) {
            log_error(`event NOT in output event list: ${gobj_short_name(publisher)}, ev ${event}`);
            return -1;
        }
    }

    let tracea = (__trace_gobj_subscriptions__(publisher) || is_machine_tracing(publisher, event)) &&
        !is_machine_not_tracing(publisher, event);
    if(tracea) {
        if(__trace_machine_format__ === 1) {
            trace_machine(sprintf("🔝🔝 %s %s%s %s",
                event?event:"",
                (!publisher.running)?"!!":"",
                gobj_short_name(publisher),
                publisher.current_state.state_name
            ));
        } else {
            trace_machine(sprintf("🔝🔝 mach(%s%s^%s), st: %s, ev: %s%s%s",
                (!publisher.running)?"!!":"",
                gobj_gclass_name(publisher), gobj_name(publisher),
                publisher.current_state.state_name,
                "", //On_Black BBlue,
                event?event:"",
                "" //Color_Off
            ));
        }
        /*  The kw only with `ev_kw`, and only with something IN it, like the
         *  C kernel: the `machine` trace alone printed the payload of every
         *  publication, in the console and in any monitor. */
        if(__trace_gobj_ev_kw__(publisher) && json_object_size(kw)) {
            trace_json_masked(kw);
        }
    }

    /*----------------------------------------------------------*
     *  Own publication method
     *  Return:
     *     -1  broke                        . return
     *      0  continue without publish     . return
     *      1  publish and continue         . continue below
     *----------------------------------------------------------*/
    if(publisher.gclass.gmt.mt_publish_event) {
        let topublish = publisher.gclass.gmt.mt_publish_event(
            publisher,
            event,
            kw  // not owned
        );
        if(topublish<=0) {
            return topublish;
        }
    }

    /*--------------------------------------------------------------*
     *      Default publication method
     *--------------------------------------------------------------*/
    let dl_subs = [...publisher.dl_subscriptions]; // Create a shallow copy
    let sent_count = 0;
    let ret = 0;

    const frame = push_dispatch_frame(publisher, event, frame_kind_t.FRAME_PUBLICATION);
    try {
        for(let idx=0; idx<dl_subs.length; idx++) {
            let subs = dl_subs[idx];
            /*-------------------------------------*
             *  Pre-filter
             *  kw NOT owned! you can modify the publishing kw
             *  Return:
             *     -1  broke
             *      0  continue without publish
             *      1  continue to publish
             *-------------------------------------*/
            if(publisher.gclass.gmt.mt_publication_pre_filter) {
                let topublish = publisher.gclass.gmt.mt_publication_pre_filter(
                    publisher,
                    subs,
                    event,
                    kw  // not owned
                );
                if(topublish<0) {
                    break;
                } else if(!topublish) {
                    /*  `!topublish` and not `=== 0`: this hook is written in
                     *  javascript, where the natural way to say "do not publish"
                     *  is `false` — and `false === 0` is FALSE, so it published.
                     *  Same trap as the `__filter__` guard below.  */
                    continue;
                }
            }
            if(subs[SUBS_REMOVED]) {
                continue;   // removed by an earlier subscriber of this publication
            }
            let subscriber = kw_get_pointer(publisher, subs, "subscriber", null, kw_flag_t.KW_REQUIRED);
            if(!(subscriber && !gobj_is_destroying(subscriber))) {
                continue;
            }

            /*
             *  Check if event null or event in event_list
             */
            let subs_flag = kw_get_int(publisher, subs, "subs_flag", 0, kw_flag_t.KW_REQUIRED);
            let event_ = kw_get_str(publisher, subs, "event", "", kw_flag_t.KW_REQUIRED);
            if(empty_string(event_) || strcasecmp(event_, event)===0) {
                let __config__ = kw_get_dict(publisher, subs, "__config__", null, 0);
                let __global__ = kw_get_dict(publisher, subs, "__global__", null, 0);
                let __local__ = kw_get_dict(publisher, subs, "__local__", null, 0);
                let __filter__ = kw_get_dict_value(publisher, subs, "__filter__", null, 0);

                /*
                 *  Check renamed_event: what the subscriber is sent
                 */
                let event_name = subs.renamed_event;   // a field read: this is the hot path
                if(empty_string(event_name)) {
                    event_name = event;
                }

                /*-------------------------------------*
                 *  User filter method or filter parameter
                 *  Return:
                 *     -1  (broke),
                 *      0  continue without publish,
                 *      1  continue and publish
                 *-------------------------------------*/
                let topublish = 1;
                if(publisher.gclass.gmt.mt_publication_filter) {
                    topublish = publisher.gclass.gmt.mt_publication_filter(
                        publisher,
                        event,
                        kw,  // not owned
                        subscriber
                    );
                } else if(json_size(__filter__)>0) {
                    /*  `kw_match_simple()` answers a BOOLEAN, and what is
                     *  compared below is `topublish === 0`. `false === 0` is
                     *  FALSE in javascript, so a filter that did not match fell
                     *  straight through the guard and published anyway: the
                     *  trace said 👎 and the subscriber got the event all the
                     *  same. Normalize to the 1/0 the contract is written in
                     *  (-1 break, 0 skip, 1 publish), which is what the C side
                     *  passes around.  */
                    topublish = kw_match_simple(kw, __filter__) ? 1 : 0;
                    if(tracea) {
                        trace_machine(sprintf(
                            "💜💜🔄%s publishing with filter, event '%s', subscriber'%s', publisher %s",
                            topublish?"👍":"👎",
                            event?event:"",
                            gobj_short_name(subscriber),
                            gobj_short_name(publisher)
                        ));
                        trace_json(__filter__);
                    }
                }

                if(topublish<0) {
                    break;
                } else if(!topublish) {
                    /*
                     *  Must not be published
                     *  Next subs
                     *
                     *  `!topublish` and not `=== 0`: a filter or an
                     *  mt_publication_filter that answers `false` means the same
                     *  as 0, and a strict comparison with the number let it
                     *  through.
                     */
                    continue;
                }

                /*
                 *  Check if System event: don't send it if subscriber has not it
                 */
                let ev_ = gobj_event_type(subscriber, event, true);
                if(ev_) {
                    if(ev_.event_flag & event_flag_t.EVF_SYSTEM_EVENT) {
                        if(!gobj_has_event(subscriber, ev_.event_name, 0)) {
                            continue;
                        }
                    }
                }

                /*
                 *  One kw for every subscriber, unless this subscription rewrites
                 *  it (__local__ removes keys, __global__ adds them): then it gets
                 *  a twin of its own, as the C kernel does, so what one
                 *  subscription removes or adds reaches no other subscriber, nor
                 *  the publisher, nor the __filter__ of the next subscription.
                 *  Up to gobj-js 7.25.7 the kw was shared always, and one
                 *  subscription forged or stripped the event of everybody after
                 *  it. The twin is SHALLOW (a new top-level object, the nested
                 *  values shared), and __global__ goes in as a copy, so the
                 *  receiver may change what it got without touching the
                 *  subscription. A receiver of the SHARED kw that changes it must
                 *  change a copy of its own (C_IEVENT_CLI's mt_inject_event does).
                 */
                let kw2publish = kw;
                if(json_size(__local__)>0 || json_size(__global__)>0) {
                    kw2publish = json_object_update({}, kw);
                }

                /*
                 *  Remove local keys
                 */
                if(json_size(__local__)>0) {
                    kw_pop(kw2publish,
                        __local__ // not owned
                    );
                }

                /*
                 *  Apply transformation filters
                 *   TODO review, I think it was used only from c_agent
                 */
                if(__config__) {
    //                json_t *jn_trans_filters = kw_get_dict_value(
    //                    publisher, __config__, "__trans_filter__", 0, 0
    //                );
    //                if(jn_trans_filters) {
    //                    kw2publish = apply_trans_filters(publisher, kw2publish, jn_trans_filters);
    //                }
                }

                /*
                 *  Add global keys
                 */
                if(json_size(__global__)>0) {
                    json_object_update(kw2publish, json_deep_copy(__global__));
                }

                /*
                 *  Send event
                 */
                if(tracea) {
                    if(__trace_machine_format__ === 1) {
                        /*  The event as PUBLISHED and the one the subscriber is
                         *  sent, which a `__rename_event_name__` can make
                         *  different -- the C kernel prints both, and the pair is
                         *  the only place the rename is visible. */
                        trace_machine(sprintf("🔝🔄 %s (%s) %s%s",
                            event?event:"",
                            event_name?event_name:"",
                            (!subscriber.running)?"!!":"",
                            gobj_short_name(subscriber)
                        ));
                    } else {
                        trace_machine(sprintf("🔝🔄 mach(%s%s), st: %s, ev: %s (%s), from(%s%s)",
                            (!subscriber.running)?"!!":"",
                            gobj_short_name(subscriber),
                            gobj_current_state(subscriber),
                            event?event:"",
                            event_name?event_name:"",
                            (publisher && !publisher.running)?"!!":"",
                            gobj_short_name(publisher)
                        ));
                    }
                    if(__trace_gobj_ev_kw__(publisher) && json_object_size(kw2publish)) {
                        trace_json_masked(kw2publish);
                    }
                }

                let ret_ = gobj_send_event(
                    subscriber,
                    event_name,
                    kw2publish,
                    publisher
                );
                if(ret_ < 0 && (subs_flag & subs_flag_t.__own_event__)) {
                    sent_count = -1; // Return of -1 indicates that someone owned the event
                    break;
                }
                ret += ret_;
                sent_count++;

                if(frame.destroyed || gobj_is_destroying(publisher)) {
                    /*
                     *  break all, self publisher deleted
                     */
                    break;
                }
            }
        }
    } finally {
        pop_dispatch_frame(frame);
    }

    if(!sent_count && !frame.destroyed) {
        if(!ev || !(ev.event_flag & event_flag_t.EVF_NO_WARN_SUBS)) {
            log_warning(`${gobj_short_name(publisher)}: Publish event WITHOUT subscribers, ev ${event}`);
            // if(__trace_gobj_ev_kw__(publisher)) {
            //     if(json_object_size(kw)) {
            //         gobj_trace_json(publisher, kw, "Publish event WITHOUT subscribers");
            //     }
            // }
        }
    }

    return ret;
}

/***************************************************************************
 *  The first subscriber that a publication of `event` by `publisher` would
 *  reach and that does not take the event in its current state (no action
 *  for it there, no mt_inject_event): gobj_send_event() would answer it
 *  "Event NOT DEFINED in state". null when no one refuses it, and when
 *  another subscriber takes it: that one is not to lose its event. null also
 *  when it cannot be told before publishing (a hook of the publisher that
 *  decides the publication, a subscription with a __filter__).
 *
 *  For a gclass that publishes again what a PEER sent (C_IEVENT_CLI): an
 *  event of a peer that the yuno does not take now is the peer's fault, to
 *  be refused at the frontier, while the same event sent by our own code
 *  stays the loud error it is. The C kernel has the same function.
 *  A COPY of the delivery rules of gobj_publish_event(): a change of those
 *  rules is made here too.
 ***************************************************************************/
function gobj_find_subscriber_refusing_event(publisher, event)
{
    if(!publisher || empty_string(event)) {
        log_error("publisher or event NULL");
        return null;
    }

    const gmt = publisher.gclass.gmt;
    if(gmt.mt_publish_event ||
        gmt.mt_publication_pre_filter ||
        gmt.mt_publication_filter
    ) {
        return null;
    }

    let refusing = null;
    for(const subs of publisher.dl_subscriptions) {
        const subscriber = subs.subscriber;
        if(!subscriber || gobj_is_destroying(subscriber)) {
            continue;
        }
        if(!(empty_string(subs.event) || strcasecmp(subs.event, event) === 0)) {
            continue;
        }
        if(json_size(subs.__filter__) > 0) {
            return null;    // it can be for this one
        }

        const ev_ = gobj_event_type(subscriber, event, true);
        if(ev_ && (ev_.event_flag & event_flag_t.EVF_SYSTEM_EVENT) &&
            !gobj_has_event(subscriber, ev_.event_name, 0)
        ) {
            continue;   // not sent to it
        }

        const event_name = empty_string(subs.renamed_event)? event : subs.renamed_event;
        if(!subscriber.current_state) {
            continue;   // gobj_send_event() says it
        }
        if(_find_event_action(subscriber.current_state, event_name)) {
            return null;
        }
        if(subscriber.gclass.gmt.mt_inject_event) {
            return null;
        }
        if(!refusing) {
            refusing = subscriber;
        }
    }

    return refusing;
}

/************************************************************
 *  Exec gobj command. Return a webix
 ************************************************************/
function gobj_command(gobj, command, kw, src)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }

    /*-----------------------------------------------*
     *  Trace
     *-----------------------------------------------*/
    let tracea = is_commands_tracing(gobj) ||
        (is_machine_tracing(gobj, null) && !is_machine_not_tracing(src, null));
    if(tracea) {
        /*  The command line and its kw with the secrets masked by name,
         *  as the C kernel does for what its table cannot tell  */
        let command_shown = mask_secrets_inline(command);
        trace_machine(sprintf("🌀🌀 mach(%s%s), cmd: %s, src: %s",
            (!gobj_is_running(gobj))?"!!":"",
            gobj_short_name(gobj),
            command_shown !== null? command_shown : command,
            gobj_short_name(src)
        ));
        if(__trace_gobj_ev_kw__(gobj)) {
            trace_json_masked(kw);
        }
    }

    /*-----------------------------------------------*
     *  The local mt_command_parser has preference
     *-----------------------------------------------*/
    if(gobj.gclass.gmt.mt_command_parser) {
        return gobj.gclass.gmt.mt_command_parser(gobj, command, kw, src);
    }

    /*-----------------------------------------------*
     *  If it has command_table
     *  then use the global command parser
     *-----------------------------------------------*/
    if(gobj.gclass.command_table) {
        if(__global_command_parser_fn__) {
            return __global_command_parser_fn__(gobj, command, kw, src);
        } else {
            return build_command_response(
                gobj,
                -1,     // result
                sprintf("%s: global command parser not available", gobj_short_name(gobj)), // jn_comment
                0,      // jn_schema
                0       // jn_data
            );
        }
    } else {
        return build_command_response(
            gobj,
            -1,     // result
            sprintf("%s: command table not available",gobj_short_name(gobj)), // jn_comment
            0,      // jn_schema
            0       // jn_data
        );
    }
}

/************************************************************
 *  Exec gobj stats. Return a webix
 ************************************************************/
function gobj_stats(gobj, stats, kw, src)
{
    if(gobj_is_destroying(gobj)) {
        log_error("gobj NULL or DESTROYED");
        return -1;
    }

    /*--------------------------------------*
     *  The local mt_stats has preference
     *--------------------------------------*/
    if(gobj.gclass.gmt.mt_stats) {
        return gobj.gclass.gmt.mt_stats(gobj, stats, kw, src);
    }

    /*-----------------------------------------------*
     *  Then use the global stats parser
     *-----------------------------------------------*/
    if(__global_stats_parser_fn__) {
        return __global_stats_parser_fn__(gobj, stats, kw, src);
    } else {
        return build_stats_response(
            gobj,
            -1,     // result
            sprintf("%s, stats parser not available", gobj_short_name(gobj)),// jn_comment
            0,      // jn_schema
            0       // jn_data
        );
    }
}


//=======================================================================
//      Expose the class via the global object
//=======================================================================
export {
    __yuno__,
    YUNETA_VERSION,
    data_type_t,
    sdata_flag_t,
    command_parameter_from_text,
    command_parameter_from_json,
    json_text_of,
    SDataDesc,
    SDATA,
    SDATACM,
    SDATACM2,
    SDATAPM,
    SDATAAUTHZ,
    SDATAPM0,
    SDATADF,
    SDATA_END,
    gobj_flag_t,
    gclass_flag_t,
    event_flag_t,
    walk_type_t,
    GObj,
    gobj_start_up,
    gobj_hsdata,
    gclass_create,
    gclass_unregister,
    gclass_add_state,
    gclass_add_ev_action,
    gclass_event_type,
    gclass_add_event_type,
    gclass_check_fsm,
    gclass_find_by_name,
    gobj_services,
    gobj_default_service,
    gobj_find_service,
    gobj_load_persistent_attrs,
    gobj_save_persistent_attrs,
    gobj_remove_persistent_attrs,
    gobj_list_persistent_attrs,
    gobj_create2,
    gobj_create_yuno,
    gobj_create_service,
    gobj_create_default_service,
    gobj_create_volatil,
    gobj_create_pure_child,
    gobj_create,
    gobj_destroy,
    gobj_start,
    gobj_start_children,
    gobj_start_tree,
    gobj_stop,
    gobj_stop_children,
    gobj_stop_tree,
    gobj_play,
    gobj_pause,
    gobj_is_running,
    gobj_is_playing,
    gobj_is_service,
    gobj_yuno,
    gobj_yuno_name,
    gobj_yuno_role,
    gobj_yuno_id,
    gobj_name,
    gobj_gclass_name,
    gobj_short_name,
    trace_level_t,
    gobj_set_global_trace,
    gobj_set_global_no_trace,
    gobj_global_trace_level,
    gobj_global_trace_no_level,
    gobj_set_global_trace2,
    gobj_set_global_no_trace2,
    gobj_get_global_trace_level,
    gobj_get_global_trace_no_level,
    gobj_get_gclass_trace_level,
    gobj_get_gclass_trace_level2,
    gobj_get_gclass_trace_no_level,
    gobj_set_gclass_trace,
    gobj_set_gobj_trace,
    gobj_set_gclass_no_trace,
    gobj_set_gobj_no_trace,
    gobj_set_deep_trace,
    gobj_trace_level,
    gobj_trace_no_level,
    gobj_repr_global_trace_levels,
    gobj_repr_gclass_trace_levels,
    gobj_set_trace_machine_format,
    gobj_trace_machine_format,
    gobj_full_name,
    gobj_parent,
    gobj_is_volatil,
    gobj_is_pure_child,
    gobj_is_destroying,
    gobj_bottom_gobj,
    gobj_set_bottom_gobj,
    gobj_walk_gobj_children,
    gobj_walk_gobj_children_tree,
    gobj_find_gobj,
    gobj_match_gobj,
    gobj_find_child,
    gobj_match_children,
    gobj_match_children_tree,
    gobj_search_path,
    gobj_has_attr,
    gobj_has_bottom_attr,
    gobj_read_attr,
    gobj_read_attrs,
    gobj_write_attr,
    gobj_write_attrs,
    gobj_read_bool_attr,
    gobj_read_integer_attr,
    gobj_read_str_attr,
    gobj_read_pointer_attr,
    gobj_write_bool_attr,
    gobj_write_integer_attr,
    gobj_write_str_attr,
    gobj_reset_volatil_attrs,
    gobj_change_state,
    gobj_current_state,
    gobj_change_parent,

    gobj_has_event,
    gobj_find_event_type,
    gobj_has_output_event,
    gobj_local_method,
    gobj_post_event,
    gobj_posted_events_size,
    gobj_deliver_posted_events,
    gobj_send_event,

    gobj_subscribe_event,
    gobj_unsubscribe_event,
    gobj_unsubscribe_list,
    gobj_find_subscriptions,
    gobj_list_subscriptions,
    gobj_find_subscribings,
    gobj_publish_event,
    gobj_find_subscriber_refusing_event,
    gobj_command,
    gobj_stats,
};
