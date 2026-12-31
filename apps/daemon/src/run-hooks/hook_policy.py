#!/usr/bin/env python3
"""Shared path policy for AgentDeck's Claude and Codex PreToolUse hooks."""

from __future__ import annotations

import json
import os
import re
import shlex
from dataclasses import dataclass


PLATFORM_READ_ROOTS_ENV = "AGENTDECK_PLATFORM_READ_ROOTS"
EXTERNAL_PATH_POLICIES_ENV = "AGENTDECK_EXTERNAL_PATH_POLICIES"
READ_ONLY_BASH_COMMANDS = {
    "bat",
    "cat",
    "du",
    "fd",
    "file",
    "grep",
    "head",
    "ls",
    "nl",
    "readlink",
    "realpath",
    "rg",
    "stat",
    "tail",
    "tree",
    "wc",
}

ABSOLUTE_PATH_RE = re.compile(r"(?:^|[\s;|&()\"'=])(/[^\s;|&()\"']+)")
WINDOWS_ABSOLUTE_PATH_RE = re.compile(
    r"(?:^|[\s;|&()\"'=])([A-Za-z]:[\\/][^\s;|&()\"']+)"
)
WINDOWS_UNC_PATH_RE = re.compile(
    r"(?:^|[\s;|&()\"'=])(\\\\[^\\/\s]+[\\/][^\s;|&()\"']+)"
)
QUOTED_ABSOLUTE_PATHS = (
    re.compile(r'"((?:\\\\[^\\/\s]+[\\/]|[A-Za-z]:[\\/]|/)[^"]*)"'),
    re.compile(r"'((?:\\\\[^\\/\s]+[\\/]|[A-Za-z]:[\\/]|/)[^']*)'"),
)
QUOTED_USER_PATHS = (
    re.compile(r'"((?:~[\\/]|\$HOME/|\$\{HOME\}/|(?:[A-Za-z]:[\\/]|/))[^"]*)"'),
    re.compile(r"'((?:~[\\/]|\$HOME/|\$\{HOME\}/|(?:[A-Za-z]:[\\/]|/))[^']*)'"),
)
USER_PATH_RE = re.compile(
    r"(?:^|[\s;|&()\"'=])((?:~[\\/]|\$HOME/|\$\{HOME\}/)[^\s;|&()\"']+)"
)


def _canonical(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def _within(root: str, path: str) -> bool:
    try:
        return os.path.commonpath((root, path)) == root
    except ValueError:
        return False


def _existing_directory(path: str) -> str | None:
    if not os.path.isabs(path) or not os.path.isdir(path):
        return None
    return _canonical(path)


def _path_directories(variable: str) -> tuple[str, ...]:
    directories: list[str] = []
    for item in os.environ.get(variable, "").split(os.pathsep):
        if item == "":
            continue
        absolute = os.path.normcase(os.path.abspath(item))
        directories.append(absolute)
        existing = _existing_directory(item)
        if existing is not None:
            directories.append(existing)
    return _unique(directories)


def _trusted_executable_directories() -> tuple[str, ...]:
    directories = list(_path_directories("PATH"))
    if os.name == "nt":
        for name in ("SystemRoot", "SystemDrive"):
            value = os.environ.get(name, "")
            if value:
                directories.append(os.path.normcase(os.path.abspath(value)))
                system32 = os.path.join(value, "System32")
                if os.path.isdir(system32):
                    directories.append(os.path.normcase(os.path.abspath(system32)))
    else:
        directories.extend(
            path
            for path in (
                "/bin",
                "/sbin",
                "/usr/bin",
                "/usr/sbin",
                "/usr/local/bin",
                "/usr/local/sbin",
                "/opt/homebrew/bin",
                "/opt/homebrew/sbin",
            )
            if os.path.isdir(path)
        )
    return _unique([os.path.normcase(os.path.abspath(path)) for path in directories])


def _unique(paths: list[str]) -> tuple[str, ...]:
    return tuple(dict.fromkeys(paths))


@dataclass(frozen=True)
class AccessPolicy:
    cwd_root: str
    writable_roots: tuple[str, ...]
    managed_read_only_roots: tuple[str, ...]
    platform_read_roots: tuple[str, ...]
    external_read_roots: tuple[str, ...]
    external_write_roots: tuple[str, ...]

    def resolve(self, path: str) -> str:
        absolute = path if os.path.isabs(path) else os.path.join(self.cwd_root, path)
        return _canonical(absolute)

    def is_writable(self, path: str) -> bool:
        resolved = self.resolve(path)
        writable = any(
            _within(root, resolved)
            for root in (*self.writable_roots, *self.external_write_roots)
        )
        read_only = any(
            _within(root, resolved)
            for root in (*self.managed_read_only_roots, *self.platform_read_roots)
        )
        return writable and not read_only

    def is_readable(self, path: str) -> bool:
        resolved = self.resolve(path)
        roots = (
            *self.writable_roots,
            *self.managed_read_only_roots,
            *self.platform_read_roots,
            *self.external_read_roots,
            *self.external_write_roots,
        )
        return any(_within(root, resolved) for root in roots)

    def in_managed_read_only(self, path: str) -> bool:
        resolved = self.resolve(path)
        return any(_within(root, resolved) for root in self.managed_read_only_roots)

    def in_platform_read_only(self, path: str) -> bool:
        resolved = self.resolve(path)
        return any(_within(root, resolved) for root in self.platform_read_roots)

    def in_external_read_only(self, path: str) -> bool:
        resolved = self.resolve(path)
        if any(_within(root, resolved) for root in self.writable_roots):
            return False
        return any(_within(root, resolved) for root in self.external_read_roots) and not any(
            _within(root, resolved) for root in self.external_write_roots
        )


def _config_homes(script_file: str, env_names: tuple[str, ...]) -> list[str]:
    candidates = [os.path.dirname(os.path.dirname(os.path.realpath(script_file)))]
    for name in env_names:
        value = os.environ.get(name, "")
        if value and os.path.isabs(value):
            candidates.append(value)
    homes: list[str] = []
    for path in candidates:
        existing = _existing_directory(path)
        if existing is not None and existing not in homes:
            homes.append(existing)
    return homes


def _platform_read_roots() -> list[str]:
    raw = os.environ.get(PLATFORM_READ_ROOTS_ENV, "")
    if raw == "":
        return []
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(parsed, list):
        return []
    roots: list[str] = []
    for item in parsed:
        if isinstance(item, str):
            existing = _existing_directory(item)
            if existing is not None:
                roots.append(existing)
    return roots


def _external_path_policies() -> tuple[list[str], list[str]]:
    raw = os.environ.get(EXTERNAL_PATH_POLICIES_ENV, "")
    if raw == "":
        return [], []
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return [], []
    if not isinstance(parsed, list):
        return [], []
    read_roots: list[str] = []
    write_roots: list[str] = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        path = item.get("path")
        mode = item.get("mode")
        if not isinstance(path, str) or not os.path.isabs(path):
            continue
        canonical = _canonical(path)
        if mode == "write":
            write_roots.append(canonical)
        elif mode == "read":
            read_roots.append(canonical)
    return list(_unique(read_roots)), list(_unique(write_roots))


def load_access_policy(
    script_file: str,
    config_home_env_names: tuple[str, ...],
    cwd: str,
) -> AccessPolicy:
    homes = _config_homes(script_file, config_home_env_names)
    skill_roots = [
        root
        for home in homes
        for root in [_existing_directory(os.path.join(home, "skills"))]
        if root is not None
    ]
    agent_roots = [
        root
        for home in homes
        for root in [_existing_directory(os.path.join(home, "agents"))]
        if root is not None
    ]
    cwd_root = _canonical(cwd)
    external_read_roots, external_write_roots = _external_path_policies()
    return AccessPolicy(
        cwd_root=cwd_root,
        writable_roots=_unique([cwd_root, *skill_roots]),
        managed_read_only_roots=_unique(agent_roots),
        platform_read_roots=_unique(_platform_read_roots()),
        external_read_roots=_unique(external_read_roots),
        external_write_roots=_unique(external_write_roots),
    )


def _read_denial(path: str) -> str:
    return f"越界：{path} 在工作目录之外（任务隔离：只在自己的工作目录里活动）"


def _write_denial(path: str, policy: AccessPolicy) -> str:
    if policy.in_platform_read_only(path):
        return f"越界：{path} 是只读资料（平台资料不能被修改）"
    if policy.in_managed_read_only(path):
        return f"越界：{path} 是只读的受管运行时文件（不能修改）"
    if policy.in_external_read_only(path):
        return f"越界：{path} 是工作区外只读路径（可在右侧改为读写）"
    return f"越界：{path} 在工作目录之外（任务隔离：只在自己的工作目录里活动）"


def _bash_reads_only(command: str) -> bool:
    if re.search(r"[;&|<>`$()\n\r]", command):
        return False
    try:
        tokens = shlex.split(command)
    except ValueError:
        return False
    if not tokens:
        return False
    return os.path.basename(tokens[0]) in READ_ONLY_BASH_COMMANDS


def _trusted_executable(path: str) -> bool:
    if not os.path.isfile(path):
        return False
    if os.name != "nt" and not os.access(path, os.X_OK):
        return False
    reserved = {
        os.path.normcase(os.path.abspath(os.path.dirname(path))),
        os.path.normcase(os.path.dirname(_canonical(path))),
    }
    return any(directory in _trusted_executable_directories() for directory in reserved)


def _expand_user_path(path: str) -> str:
    if path.startswith("~/"):
        return os.path.join(os.path.expanduser("~"), path[2:])
    if path.startswith("~\\"):
        return os.path.join(os.path.expanduser("~"), path[2:])
    if path.startswith("$HOME/"):
        return os.path.join(os.path.expanduser("~"), path[6:])
    if path.startswith("${HOME}/"):
        return os.path.join(os.path.expanduser("~"), path[8:])
    return path


def _absolute_paths(command: str) -> list[str]:
    found: list[tuple[int, int, str]] = []
    quoted_spans: list[tuple[int, int]] = []
    for pattern in (*QUOTED_ABSOLUTE_PATHS, *QUOTED_USER_PATHS):
        for match in pattern.finditer(command):
            found.append((match.start(1), match.end(1), match.group(1)))
            quoted_spans.append((match.start(), match.end()))
    for pattern in (ABSOLUTE_PATH_RE, WINDOWS_ABSOLUTE_PATH_RE, WINDOWS_UNC_PATH_RE, USER_PATH_RE):
        for match in pattern.finditer(command):
            start, end = match.start(1), match.end(1)
            if any(start < quoted_end and end > quoted_start for quoted_start, quoted_end in quoted_spans):
                continue
            found.append((start, end, match.group(1)))
    return [_expand_user_path(path) for _, _, path in sorted(found)]


def _evaluate_bash(command: str, policy: AccessPolicy) -> str | None:
    bad: list[str] = []
    if re.search(r"(^|[\s;|&()])(\.\./|\.\.\s|\.\.$)", command):
        bad.append("父目录 `..`")
    if re.search(r"(^|[\s;|&()])~(?![\\/])", command):
        bad.append("家目录 `~` 需写成明确的子路径")
    if re.search(r"\$\{HOME\}(?!/)|\$HOME(?!/)", command):
        bad.append("`$HOME` 需写成明确的子路径")

    touches_platform_material = PLATFORM_READ_ROOTS_ENV in command
    touches_managed_read_only = False
    touches_external_read_only = False
    for path in _absolute_paths(command):
        if policy.in_platform_read_only(path):
            touches_platform_material = True
        elif policy.in_managed_read_only(path):
            touches_managed_read_only = True
        elif policy.in_external_read_only(path):
            touches_external_read_only = True
        elif not policy.is_readable(path) and not _trusted_executable(path):
            bad.append(f"绝对路径 {path}")

    if not _bash_reads_only(command):
        if touches_platform_material:
            bad.append("平台资料只能读取")
        if touches_managed_read_only:
            bad.append("受管运行时文件只能读取")
        if touches_external_read_only:
            bad.append("工作区外路径只能读取")
    if bad:
        return "越界：" + "、".join(dict.fromkeys(bad)) + "（任务隔离：只在自己的工作目录里活动）"
    return None


def _patch_paths(patch: str) -> list[str]:
    prefixes = (
        "*** Add File: ",
        "*** Update File: ",
        "*** Delete File: ",
        "*** Move to: ",
    )
    paths: list[str] = []
    for line in patch.splitlines():
        for prefix in prefixes:
            if line.startswith(prefix):
                path = line[len(prefix) :].strip()
                if path:
                    paths.append(path)
                break
    return paths


def _evaluate_patch(tool_input: dict[str, object], policy: AccessPolicy) -> str | None:
    patch = tool_input.get("command", tool_input.get("patch", ""))
    if not isinstance(patch, str):
        return None
    for path in _patch_paths(patch):
        if not policy.is_writable(path):
            return _write_denial(path, policy)
    return None


def evaluate_tool(tool: str, tool_input: dict[str, object], policy: AccessPolicy) -> str | None:
    if tool == "view_image":
        path = tool_input.get("path")
        if isinstance(path, str) and path and not policy.is_readable(path):
            return _read_denial(path)
        return None

    if tool == "Read":
        path = tool_input.get("file_path")
        if isinstance(path, str) and path and not policy.is_readable(path):
            return _read_denial(path)
        return None

    if tool in {"Edit", "Write"}:
        path = tool_input.get("file_path")
        if isinstance(path, str) and path and not policy.is_writable(path):
            return _write_denial(path, policy)
        return None

    if tool == "Glob":
        pattern = tool_input.get("pattern", "")
        path = tool_input.get("path")
        if isinstance(path, str) and path and not policy.is_readable(path):
            return f"越界：{path} 在工作目录之外（任务隔离）"
        if isinstance(pattern, str) and (".." in pattern or os.path.isabs(pattern)):
            return f"越界：glob 模式 {pattern!r} 指向工作目录之外（任务隔离）"
        return None

    if tool == "Grep":
        path = tool_input.get("path")
        if isinstance(path, str) and path and not policy.is_readable(path):
            return f"越界：{path} 在工作目录之外（任务隔离）"
        return None

    if tool == "Bash":
        command = tool_input.get("command", "")
        command_text = command if isinstance(command, str) else ""
        reason = _evaluate_bash(command_text, policy)
        if reason:
            return reason
        workdir = tool_input.get("workdir")
        if not isinstance(workdir, str) or workdir == "":
            return None
        if not policy.is_readable(workdir):
            return _read_denial(workdir)
        if not policy.is_writable(workdir) and not _bash_reads_only(command_text):
            return f"越界：{workdir} 是只读目录（任务隔离）"
        return None

    if tool == "apply_patch":
        return _evaluate_patch(tool_input, policy)

    return None
