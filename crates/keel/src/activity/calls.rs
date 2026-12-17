//! Count distinct tool requests at the provider boundary. An approval and a tool result
//! can both describe one call, and most Codex calls never go through the approval hook.
use serde_json::Value;
use std::collections::HashSet;
use std::hash::{DefaultHasher, Hash, Hasher};

/// Bounded per-turn fingerprints stay inside the daemon. Do not retain raw call identifiers.
#[derive(Default)]
pub(super) struct Calls(HashSet<u64>);
const MAX_CALLS: usize = 100_000;

fn effectful(tool: &str) -> bool {
    if tool.is_empty() || crate::approve::is_question(tool) || tool.ends_with("__ask_user") {
        return false;
    }
    crate::permissions::HOOKED_TOOLS
        .split('|')
        .any(|name| name == tool)
        || crate::approve::is_edit(tool)
        || tool.starts_with("mcp__")
        || matches!(
            tool,
            "Web search"
                | "command_execution"
                | "file_change"
                | "web_search"
                | "bash"
                | "write"
                | "edit"
                | "multiedit"
                | "apply_patch"
                | "webfetch"
                | "websearch"
                | "run_command"
                | "write_to_file"
                | "edit_file"
                | "replace_file_content"
                | "multi_replace_file_content"
                | "search_web"
        )
}

fn text<'a>(data: &'a Value, name: &str) -> &'a str {
    data[name].as_str().unwrap_or_default()
}

impl Calls {
    fn accept(&mut self, id: &str, tool: &str) -> u64 {
        if id.is_empty() || !effectful(tool) || self.0.len() >= MAX_CALLS {
            return 0;
        }
        let mut hash = DefaultHasher::new();
        id.hash(&mut hash);
        u64::from(self.0.insert(hash.finish()))
    }

    fn claude(&mut self, block: &Value) -> u64 {
        if block["type"] != "tool_use" {
            return 0;
        }
        self.accept(text(block, "id"), text(block, "name"))
    }

    fn codex(&mut self, item: &Value) -> u64 {
        let kind = text(item, "type");
        if kind == "mcp_tool_call" {
            let name = format!("mcp__{}__{}", text(item, "server"), text(item, "tool"));
            self.accept(text(item, "id"), &name)
        } else {
            self.accept(text(item, "id"), kind)
        }
    }

    fn cli(&mut self, data: &Value) -> u64 {
        match text(data, "type") {
            "item.started" | "item.completed" => self.codex(&data["item"]),
            "tool_use" => self.accept(text(&data["part"], "callID"), text(&data["part"], "tool")),
            "step_update" => {
                let step = &data["step_update"];
                step["step_index"].as_u64().map_or(0, |id| {
                    self.accept(&id.to_string(), text(step, "tool_name"))
                })
            }
            _ => 0,
        }
    }

    /// Stream start, final assistant content and repeated normalized frames can share a single ID.
    pub(super) fn observe(&mut self, event: &str, data: &Value) -> u64 {
        match event {
            "turn" => data
                .as_array()
                .into_iter()
                .flatten()
                .filter(|f| f["op"] == "call")
                .map(|f| self.accept(text(f, "id"), text(f, "tool")))
                .sum(),
            "msg" if data["type"] == "assistant" => data["message"]["content"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|block| self.claude(block))
                .sum(),
            "msg" if data["type"] == "stream_event" => self.claude(&data["event"]["content_block"]),
            "msg" => self.cli(data),
            _ => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn codex_calls_count_once_even_without_an_approval() {
        let mut calls = Calls::default();
        let frame =
            json!([{"op":"call","id":"a","tool":"Bash"},{"op":"call","id":"b","tool":"Edit"}]);
        assert_eq!(calls.observe("turn", &frame), 2);
        assert_eq!(calls.observe("turn", &frame), 0);
        assert_eq!(
            calls.observe("request", &json!({"tool":"Bash","id":"different"})),
            0
        );
        assert_eq!(
            calls.observe(
                "msg",
                &json!({"type":"item.completed","item":{"id":"c","type":"file_change"}})
            ),
            1
        );
    }

    #[test]
    fn claude_reads_questions_and_final_duplicate_blocks_add_no_steps() {
        let mut calls = Calls::default();
        let block = json!({"type":"tool_use","id":"tool1","name":"Write"});
        assert_eq!(
            calls.observe(
                "msg",
                &json!({"type":"stream_event","event":{"content_block":block}})
            ),
            1
        );
        let content = json!([block,{"type":"tool_use","id":"q","name":"AskUserQuestion"},
            {"type":"tool_use","id":"a","name":"mcp__keel__ask_user"},{"type":"tool_use","id":"r","name":"Read"}]);
        assert_eq!(
            calls.observe(
                "msg",
                &json!({"type":"assistant","message":{"content":content}})
            ),
            0
        );
        assert_eq!(
            calls.observe("msg", &json!({"type":"result","usage":{}})),
            0
        );
    }
}
