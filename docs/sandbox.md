# Code sandbox

Coding answers are graded by running them against the question's test cases (`server/src/services/sandbox/`).

## Flow

- **Run sample tests** (`POST /api/submissions/run`): runs only the visible test cases and returns input / expected / actual output per test.
- **Submit**: every test case, hidden ones included, is run. The question score is `points × passed / total` (partial credit). Hidden-test inputs and outputs are stored for the reviewer and never returned to the candidate.
- Output comparison trims trailing whitespace per line. If both sides parse as JSON, they are compared structurally, so `[0, 1]` matches `[0,1]`.

## Isolation (process level)

| Control | JavaScript | Python |
|---|---|---|
| Separate process, fresh temp dir, deleted after the run | yes | yes |
| Empty environment (no server secrets) | yes | yes |
| Wall-clock timeout (default 3 s), whole process group killed | yes | yes |
| stdout + stderr capped at 64 KB | yes | yes |
| File reads | only the submission file (`--permission --allow-fs-read=<file>`) | audit hook allows only the submission and the standard library |
| File writes | blocked (permission model) | blocked (audit hook + `RLIMIT_FSIZE`) |
| Child processes / workers / native addons | blocked (permission model) | `subprocess`, `os.system`, `os.exec*`, `os.fork`, `ctypes` blocked (audit hook) |
| Network | blocked on Node >= 25 (permission model); allowed on Node 22-24 | sockets blocked (audit hook) |
| Memory | `--max-old-space-size` (default 128 MB) | `RLIMIT_AS` (enforced on Linux) |
| CPU | timeout | `RLIMIT_CPU` + timeout |
| Concurrency | at most `SANDBOX_MAX_PARALLEL` runs (default 2) | same |
| `eval` / `new Function` | blocked (`--disallow-code-generation-from-strings`) | n/a |

`server/tests/sandbox.test.ts` checks timeouts, blocked process creation, blocked file reads and writes, blocked Python sockets, the empty environment, the output cap and partial-credit grading.

## Limits

Node's permission model and Python audit hooks are defence-in-depth, not a security boundary designed for hostile code. This is fine for a demo or a trusted cohort. For an open, high-stakes deployment, run the grader inside a container or microVM per submission (for example Docker with `--network none --read-only --pids-limit --memory`, gVisor, or Firecracker). The grader API (`runCode`) is the single place to swap in such a backend.
