#!/usr/bin/env python3
"""Claude PreToolUse adapter for AgentDeck's shared task-isolation policy."""

import json
import os
import sys

sys.dont_write_bytecode = True

import hook_policy


def respond(decision: str, reason: str = "") -> None:
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision}}
    if reason:
        out["hookSpecificOutput"]["permissionDecisionReason"] = reason
    print(json.dumps(out))
    sys.exit(0)


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, UnicodeDecodeError):
        respond("allow")

    tool = payload.get("tool_name", "") or ""
    tool_input = payload.get("tool_input") or {}
    if not isinstance(tool_input, dict):
        tool_input = {}
    cwd = payload.get("cwd") or os.getcwd()
    policy = hook_policy.load_access_policy(
        os.path.abspath(__file__), ("CLAUDE_CONFIG_DIR",), cwd
    )
    reason = hook_policy.evaluate_tool(tool, tool_input, policy)
    if reason:
        respond("deny", reason)
    respond("allow")


if __name__ == "__main__":
    main()
