"""Start the hardware server: `python -m server` from the repository root.

It binds to 127.0.0.1:47821 only and has no option to listen anywhere else. For remote use, forward the
port over SSH (README). It prints a one-time URL with the session token. Press Enter to print a fresh
one, for a reload. In demo mode, `unplug` and `plug` on the same terminal take the fake hasseb away and
bring it back, and `light-type C5`, `light-type 5C` and `address N` do what the buttons on tape B's driver
do.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import signal
import sys
import threading
import traceback
from pathlib import Path

from . import fake
from .app import running
from .hasseb import Link, open_real
from .session import Hub
from .web import HOST, PORT, Site, SiteError


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(prog="python -m server", description="Enlighten's hardware server.")
    ap.add_argument("--dist", default="dist", help="the built app (default: dist)")
    ap.add_argument("--demo", action="store_true", help="use a fake hasseb and fake bench, no device")
    ap.add_argument("--demo-quirk", choices=fake.QUIRKS, help="make the fake differ, for tests")
    ap.add_argument("--demo-unaddressed", action="store_true", help="add a fake driver with no address")
    ap.add_argument(
        "--demo-light-type",
        choices=fake.LIGHT_TYPES,
        default="C5",
        help="the light type the fake driver of tape B starts in (default: C5)",
    )
    ap.add_argument("--trace", action="store_true", help="print every hasseb report but idle ones")
    ap.add_argument(
        "--gap-ms",
        type=int,
        default=20,
        choices=range(10, 201),
        metavar="10..200",
        help="least time from one frame's report to the next frame (default 20, as python-dali)",
    )
    ap.add_argument(
        "--send-twice-ms",
        type=int,
        default=10,
        choices=range(1, 101),
        metavar="1..100",
        help="the delay the hasseb waits before repeating a send-twice frame (default 10, as python-dali)",
    )
    return ap.parse_args(argv)


def say(text: str) -> None:
    """Print a line. A terminal that has gone (closed, or a hang-up) must not stop the shutdown."""
    try:
        print(text, flush=True)
    except OSError:
        pass


def url(token: bytes) -> str:
    return f"http://{HOST}:{PORT}/#t={token.hex()}"


async def run(args: argparse.Namespace) -> int:
    try:
        site = Site(Path(args.dist), PORT)
    except SiteError as e:
        say(f"enlighten: {e}")
        return 2

    trace = say if args.trace else None
    device: fake.FakeHasseb | None = None
    if args.demo:
        bus = fake.FakeBus(fake.bench(args.demo_quirk, args.demo_unaddressed, args.demo_light_type), echo=say)
        device = fake.FakeHasseb(bus, args.demo_quirk)
        demo = device
        opener = lambda: demo if demo.plugged else None  # noqa: E731
    else:
        opener = open_real
    link = Link(opener, trace, args.gap_ms / 1000, args.send_twice_ms)
    hub = Hub(link, log=lambda t: say(f"enlighten: {t}"))

    loop = asyncio.get_running_loop()
    stopping = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        loop.add_signal_handler(sig, stopping.set)

    def stdin() -> None:
        for line in sys.stdin:
            word = line.strip()
            if word == "":
                loop.call_soon_threadsafe(lambda: say(url(hub.new_url_token())))
            elif device is not None and word == "unplug":
                device.plugged = False
            elif device is not None and word == "plug":
                device.plugged = True
            elif device is not None:
                said = device.bus.buttons(word)
                if said is not None:
                    say(f"enlighten: {said}")

    async with running(site, hub, PORT):
        say(f"enlighten: serving {args.dist} on {HOST}:{PORT}{' with a fake hasseb' if args.demo else ''}")
        say("enlighten: open this address. It works once. Press Enter for a fresh one.")
        say(url(hub.new_url_token()))
        threading.Thread(target=stdin, daemon=True).start()
        await stopping.wait()
        say("enlighten: stopping")
    return 0


def leave(code: int) -> None:
    """End the process now, without Python's teardown.

    With a real hasseb, the server stopped cleanly (lights off, device closed) and then crashed with
    a segmentation fault as the interpreter exited, on macOS, at both bench sessions. hidapi is used
    on the worker thread and its library is torn down from the main thread at exit. Closing the device
    on its own thread did not stop it. By this point nothing is left to do, so the teardown is skipped.
    Untried on hardware: docs/SECURITY_FINDINGS.md S12-G10.
    """
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except OSError:
            pass
    os._exit(code)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    code = 1
    try:
        code = asyncio.run(run(args))
    except OSError as e:
        say(f"enlighten: cannot listen on {HOST}:{PORT}: {e}")
    except Exception:  # noqa: BLE001 - printed here, because leave() ends the process at once
        traceback.print_exc()
    finally:
        # A real run leaves this way whatever ended it, an error included (Stage 12 review).
        if not args.demo:
            leave(code)
    return code


if __name__ == "__main__":
    sys.exit(main())
