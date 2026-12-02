"""Drive one real POSIX terminal dialog; assertions belong to the .mts tests."""

import errno
import json
import os
import pty
import select
import signal
import sys
import time


def read_chunk(master):
    try:
        return os.read(master, 65536)
    except OSError as error:
        if error.errno == errno.EIO:
            return b""
        raise


def terminate_owned_group(pid):
    # forkpty makes this child its own session/process-group leader. Never
    # signal the Node test runner's group or an unrelated process.
    try:
        os.killpg(pid, signal.SIGKILL)
    except ProcessLookupError:
        # A termination request may race forkpty's session setup. The child
        # PID is still reserved and owned until waitpid below.
        exited = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
        if exited is None:
            os.kill(pid, signal.SIGKILL)
    except PermissionError:
        # macOS returns EPERM for an empty group whose unreaped leader has
        # already exited. Accept it only after proving that child has exited;
        # a live child's signal failure must remain a failure.
        exited = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
        if exited is None:
            raise
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass


def interrupted(_signal, _frame):
    raise InterruptedError("PTY driver interrupted; terminating its owned terminal group")


def drive(config):
    environment = os.environ.copy()
    # Preserve the test runner's native/inspector coverage configuration across
    # the Python bridge, including an explicitly empty native coverage value.
    for key in ("NODE_OPTIONS", "NODE_V8_COVERAGE", "KEEL_NATIVE_OBSERVER_DIR"):
        if key in os.environ:
            environment[key] = os.environ[key]
    signal.signal(signal.SIGTERM, interrupted)
    pid, master = pty.fork()
    if pid == 0:
        try:
            os.chdir(config["cwd"])
            os.execve(config["node"], [config["node"], config["entry"], "setup"], environment)
        except BaseException as error:
            os.write(2, ("PTY child could not start: " + str(error) + "\n").encode())
            os._exit(127)
    transcript = bytearray()
    cursor = 0
    answered = 0
    exit_code = None
    timed_out = False
    responses = config["responses"]
    deadline = time.monotonic() + config["timeoutSeconds"]
    try:
        while exit_code is None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                timed_out = True
                break
            ready, _, _ = select.select([master], [], [], min(0.05, remaining))
            if ready:
                transcript.extend(read_chunk(master))
            if answered < len(responses):
                response = responses[answered]
                expected = response["prompt"].encode()
                position = transcript.find(expected, cursor)
                if position >= 0:
                    os.write(master, (response["answer"] + "\n").encode())
                    cursor = position + len(expected)
                    answered += 1
            # Keep the exited leader unreaped until cleanup, so its PID cannot
            # be reused for an unrelated process group before killpg.
            finished = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
            if finished:
                exit_code = (
                    finished.si_status
                    if finished.si_code == os.CLD_EXITED
                    else -finished.si_status
                )
                while select.select([master], [], [], 0)[0]:
                    chunk = read_chunk(master)
                    if not chunk:
                        break
                    transcript.extend(chunk)
        return {
            "exitCode": exit_code,
            "timedOut": timed_out,
            "answeredPrompts": answered,
            "transcript": transcript.decode("utf-8", errors="replace"),
        }
    finally:
        # Also handles an exception in the bridge, a prompt mismatch, and a
        # child that spawned descendants before it exited.
        try:
            terminate_owned_group(pid)
        finally:
            os.close(master)


if __name__ == "__main__":
    print(json.dumps(drive(json.load(sys.stdin))))
