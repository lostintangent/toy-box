# Copilot provider

This provider runs the installed GitHub Copilot CLI through `@microsoft/copilot-sdk` with the
owner's existing login. It reuses the Sessions UUID as its native session ID, and it owns no Toy Box
storage.

Native SQL todos, event aliases, permissions, and non-authoritative background tool completions
stay inside this implementation, so nothing Copilot-specific crosses the Sessions contract.

Changes to native projection must keep the recorded fixtures under `tests/fixtures` producing the
same reducer state live and after reopen. See the [golden tests](../../../../../tests/AGENTS.md).
