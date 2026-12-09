# SIEGE sandbox bootstrap for Python submissions.
# Runs before the candidate's code: applies resource limits and installs an
# audit hook that refuses network, process creation and file writes.
# This is defence in depth for a process-level sandbox, not a security
# boundary on its own (see docs/sandbox.md).
import sys, os

try:
    import resource
    cpu = int(os.environ.get("SIEGE_CPU_SECONDS", "3"))
    mem = int(os.environ.get("SIEGE_MEMORY_MB", "128")) * 1024 * 1024
    resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
    resource.setrlimit(resource.RLIMIT_FSIZE, (1 << 20, 1 << 20))
    try:
        resource.setrlimit(resource.RLIMIT_AS, (mem, mem))  # enforced on Linux
    except (ValueError, OSError):
        pass
except ImportError:
    pass

_main = sys.argv[1]
_BLOCKED_PREFIXES = ("socket.", "subprocess.", "os.exec", "os.posix_spawn", "os.spawn",
                     "os.fork", "os.system", "os.kill", "os.remove", "os.rename",
                     "os.rmdir", "os.mkdir", "os.chmod", "os.unlink", "shutil.", "ctypes.",
                     "pty.", "fcntl.")


def _hook(event, args):
    if event.startswith(_BLOCKED_PREFIXES) or event in ("os.putenv", "os.unsetenv", "winreg.OpenKey"):
        raise PermissionError(f"sandbox: '{event}' is not allowed")
    if event == "open":
        path, mode = args[0], args[1]
        if isinstance(mode, str) and any(c in mode for c in "wax+"):
            raise PermissionError("sandbox: writing files is not allowed")
        if isinstance(path, (str, bytes)) and str(path) != _main and not str(path).startswith(sys.prefix) \
                and not str(path).startswith(getattr(sys, "base_prefix", sys.prefix)):
            raise PermissionError("sandbox: reading files is not allowed")


with open(_main, "r", encoding="utf-8") as _f:
    _src = _f.read()
_code = compile(_src, "main.py", "exec")
sys.addaudithook(_hook)
sys.argv = ["main.py"]
exec(_code, {"__name__": "__main__", "__builtins__": __builtins__})
