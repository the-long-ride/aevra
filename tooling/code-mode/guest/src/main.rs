//! Fixed guest for protocol v1. User JavaScript does not see guest WASI handles.
use boa_engine::{
    Context, JsNativeError, JsResult, JsValue, NativeFunction, Source,
    builtins::promise::PromiseState, js_string, module::IdleModuleLoader,
    object::builtins::JsPromise,
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    io::{self, BufRead, Read, Write},
    rc::Rc,
};

const FRAME_LIMIT: usize = 64 * 1024;
const CODE_LIMIT: usize = 16 * 1024;
const RESULT_LIMIT: usize = 8 * 1024;
const MAX_CALLS: u64 = 8;

#[derive(Default)]
struct Broker {
    methods: Vec<String>,
    next_id: u64,
}

thread_local! {
    static BROKER: RefCell<Broker> = const { RefCell::new(Broker {
        methods: Vec::new(),
        next_id: 1,
    }) };
}

fn frame_in() -> Result<Value, ()> {
    let mut line = Vec::new();
    io::stdin()
        .lock()
        .take((FRAME_LIMIT + 2) as u64)
        .read_until(b'\n', &mut line)
        .map_err(|_| ())?;
    if line.pop() != Some(b'\n') || line.len() > FRAME_LIMIT {
        return Err(());
    }
    serde_json::from_slice(&line).map_err(|_| ())
}

fn frame_out(value: &Value) -> Result<(), ()> {
    let output = serde_json::to_vec(value).map_err(|_| ())?;
    if output.len() > FRAME_LIMIT {
        return Err(());
    }
    let mut stdout = io::stdout().lock();
    stdout.write_all(&output).map_err(|_| ())?;
    stdout.write_all(b"\n").map_err(|_| ())?;
    stdout.flush().map_err(|_| ())
}

fn exact_keys(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|map| map.len() == keys.len() && keys.iter().all(|k| map.contains_key(*k)))
}

fn method_name(name: &str) -> bool {
    name.len() <= 64
        && name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && name
            .bytes()
            .all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || x == b'_')
}

fn broker_call(_: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    let unavailable = || JsNativeError::typ().with_message("Read unavailable");
    let [method, payload] = args else {
        return Err(unavailable().into());
    };
    let method = method
        .as_string()
        .and_then(|s| s.to_std_string().ok())
        .ok_or_else(unavailable)?;
    // Converting model data is bounded by guest memory/fuel. No live JS object crosses IPC.
    let payload = payload
        .to_json(context)?
        .filter(Value::is_object)
        .ok_or_else(unavailable)?;
    let id = BROKER
        .with(|cell| {
            let mut broker = cell.borrow_mut();
            if broker.next_id > MAX_CALLS || !broker.methods.contains(&method) {
                return None;
            }
            let id = broker.next_id;
            broker.next_id += 1;
            Some(id)
        })
        .ok_or_else(unavailable)?;
    frame_out(&json!({ "v": 1, "type": "call", "id": id, "method": method, "args": payload }))
        .map_err(|_| unavailable())?;
    let reply = frame_in().map_err(|_| unavailable())?;
    if !exact_keys(&reply, &["v", "type", "id", "ok", "value"])
        || reply["v"] != 1
        || reply["type"] != "reply"
        || reply["id"] != id
        || reply["ok"] != true
    {
        return Err(unavailable().into());
    }
    JsValue::from_json(&reply["value"], context)
}

fn run() -> Result<Value, ()> {
    let initial = frame_in()?;
    if !exact_keys(&initial, &["v", "type", "code", "methods"])
        || initial["v"] != 1
        || initial["type"] != "run"
    {
        return Err(());
    }
    let code = initial["code"].as_str().ok_or(())?;
    if code.trim().is_empty() || code.len() > CODE_LIMIT {
        return Err(());
    }
    let mut methods = Vec::new();
    let names = initial["methods"].as_array().ok_or(())?;
    if names.is_empty() || names.len() > 32 {
        return Err(());
    }
    for method in names {
        let name = method.as_str().ok_or(())?.to_owned();
        if !method_name(&name) || methods.contains(&name) {
            return Err(());
        }
        methods.push(name);
    }
    let methods_json = serde_json::to_string(&methods).map_err(|_| ())?;
    BROKER.with(|cell| cell.borrow_mut().methods = methods);

    let mut context = Context::builder()
        .module_loader(Rc::new(IdleModuleLoader))
        .build()
        .map_err(|_| ())?;
    context
        .runtime_limits_mut()
        .set_loop_iteration_limit(200_000);
    context.runtime_limits_mut().set_recursion_limit(128);
    context
        .register_global_callable(
            js_string!("__code_mode_rpc__"),
            2,
            NativeFunction::from_fn_ptr(broker_call),
        )
        .map_err(|_| ())?;
    let harness = format!(
        "(() => {{ const rpc = globalThis.__code_mode_rpc__; delete globalThis.__code_mode_rpc__; const api = Object.create(null); for (const name of {methods_json}) {{ Object.defineProperty(api, name, {{ value: async (args) => rpc(name, args) }}); }} return Object.freeze(api); }})()"
    );
    let tools = context.eval(Source::from_bytes(&harness)).map_err(|_| ())?;
    let program = format!("(async function (tools) {{\n'use strict';\n{code}\n}})");
    let entry = context.eval(Source::from_bytes(&program)).map_err(|_| ())?;
    let entry = entry.as_callable().ok_or(())?;
    let pending = entry
        .call(&JsValue::undefined(), &[tools], &mut context)
        .map_err(|_| ())?;
    let promise = JsPromise::from_object(pending.as_object().ok_or(())?.clone()).map_err(|_| ())?;
    context.run_jobs().map_err(|_| ())?;
    let PromiseState::Fulfilled(value) = promise.state() else {
        return Err(());
    };
    let json = value.to_json(&mut context).map_err(|_| ())?.ok_or(())?;
    if serde_json::to_vec(&json).map_err(|_| ())?.len() > RESULT_LIMIT {
        return Err(());
    }
    Ok(json)
}

fn main() -> Result<(), ()> {
    match run() {
        Ok(value) => frame_out(&json!({ "v": 1, "type": "result", "ok": true, "value": value })),
        Err(()) => {
            frame_out(&json!({ "v": 1, "type": "result", "ok": false, "error": "Program failed." }))
        }
    }
}
