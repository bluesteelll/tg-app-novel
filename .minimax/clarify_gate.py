#!/usr/bin/env python
"""MCode UserPromptSubmit hook: the project's clarify gate, adapted to MCode's stdout contract.

MCode adds plain stdout (exit code 0) to the Agent's context; the Claude Code hook in
`.claude/hooks/clarify_gate.py` prints Claude's JSON envelope. This adapter reuses that script's
detection logic - one source of truth - and prints the reminder as plain text.

It REMINDS, it never blocks: exit code 0, nothing on stderr.
"""
import importlib.util
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SOURCE = REPO_ROOT / '.claude' / 'hooks' / 'clarify_gate.py'


def load_source():
    spec = importlib.util.spec_from_file_location('clarify_gate_source', SOURCE)
    if spec is None or spec.loader is None:
        raise ImportError(f'cannot load {SOURCE}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main() -> int:
    try:
        raw = sys.stdin.buffer.read().decode('utf-8', 'replace')
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        return 0
    prompt = str(payload.get('prompt') or payload.get('tool_input', {}).get('prompt') or '')
    if not prompt.strip():
        return 0
    try:
        gate = load_source()
    except Exception:
        return 0
    low = prompt.lower()
    if len(prompt) >= 500:
        return 0
    if not any(opener in low for opener in gate.IMPERATIVES):
        return 0
    if gate.has_locator(low):
        return 0
    sys.stdout.write(gate.REMINDER + '\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())