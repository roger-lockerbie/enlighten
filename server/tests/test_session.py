"""U-server, the session: the token, one client, message lengths, flags, the queue, and every stop."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from websockets.exceptions import ConnectionClosed

from server import frames
from server import protocol as p
from server import session

from .conftest import recv, send, server

STOP = ["general.Terminate", "general.Off"]


async def welcomed(ws) -> bytes:
    w = await recv(ws)
    assert w[0] == p.WELCOME and len(w) == 37
    return w


async def closed_with(ws, reason: int) -> None:
    assert await recv(ws) == p.close(reason)
    with pytest.raises(ConnectionClosed):
        await asyncio.wait_for(ws.recv(), 2)


def test_welcome_and_a_query(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                w = await welcomed(ws)
                assert w[1:5] == bytes([p.VERSION, 2, 4, 1])
                assert w[5:] != s.token
                await ws.send(send(0x1234, 0x03, 0xA0, expect_reply=True))  # QUERY ACTUAL LEVEL A1
                assert await recv(ws) == p.result(0x1234, p.REPLY, 0)
                await ws.send(send(7, 0x02, 100))  # DAPC A1 100
                assert await recv(ws) == p.result(7, p.SENT)
                await ws.send(send(8, 0x03, 0xA0, expect_reply=True))
                assert await recv(ws) == p.result(8, p.REPLY, 100)
                await ws.send(send(9, 0x7F, 0xA0, expect_reply=True))  # nobody at A63
                assert await recv(ws) == p.result(9, p.NO_REPLY)

    asyncio.run(go())


def test_two_answers_at_once_are_a_framing_error(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(1, 0xFF, 0xA0, expect_reply=True))  # QUERY ACTUAL LEVEL broadcast
                assert await recv(ws) == p.result(1, p.FRAMING_ERROR)

    asyncio.run(go())


@pytest.mark.parametrize(
    "token",
    [bytes(32), b"\x01" * 32],
)
def test_refuses_a_wrong_token(dist: Path, token: bytes) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client(token=token) as ws:
                await closed_with(ws, p.NOT_AUTHORISED)
            assert s.hub.client is None

    asyncio.run(go())


def test_refuses_a_connection_with_no_hello_in_a_second(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client(hello=False) as ws:
                await closed_with(ws, p.NOT_AUTHORISED)

    asyncio.run(go())


def test_the_url_token_works_once_and_welcome_tokens_rotate(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                first = (await welcomed(ws))[5:]
            await asyncio.sleep(0.05)
            # The URL token is used up, even after the first client has gone.
            async with s.client() as ws:
                await closed_with(ws, p.NOT_AUTHORISED)
            # The token from WELCOME works for a reconnect, and brings a new one.
            async with s.client(token=first) as ws:
                second = (await welcomed(ws))[5:]
            assert second != first
            await asyncio.sleep(0.05)
            async with s.client(token=first) as ws:
                await closed_with(ws, p.NOT_AUTHORISED)
            # A fresh URL token, as Enter in the terminal prints, works once.
            fresh = s.hub.new_url_token()
            async with s.client(token=fresh) as ws:
                await welcomed(ws)

    asyncio.run(go())


def test_one_client_at_a_time(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            # A connection that has not passed HELLO holds nothing.
            async with s.client(hello=False):
                async with s.client() as a:
                    w = await welcomed(a)
                    async with s.client(token=w[5:]) as b:
                        await closed_with(b, p.BUSY)
                    await a.send(send(1, 0x01, 0xA0, expect_reply=True))
                    assert (await recv(a))[3] == p.REPLY

    asyncio.run(go())


@pytest.mark.parametrize(
    "message",
    [
        b"",
        bytes([p.SEND, 0, 1, 0, 0xFF]),
        bytes([p.SEND, 0, 1, 0, 0xFF, 0, 0]),
        bytes([p.SEND, 0, 1, 4, 0xFF, 0]),
        bytes([p.PING, 0]),
        bytes([p.PANIC, 0]),
        bytes([0x05]),
        bytes([p.WELCOME] + [0] * 36),
        bytes([p.HELLO, p.VERSION]) + bytes(32),
    ],
)
def test_closes_on_a_message_of_the_wrong_shape(dist: Path, message: bytes) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(message)
                await closed_with(ws, p.PROTOCOL_ERROR)
            await asyncio.sleep(0.1)
            assert s.frames() == STOP

    asyncio.run(go())


def test_closes_on_text_and_on_oversized_messages(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send("hello")
                await closed_with(ws, p.PROTOCOL_ERROR)
            async with s.client(hello=False) as ws:
                await ws.send(bytes(65))
                with pytest.raises(ConnectionClosed):
                    while True:
                        await asyncio.wait_for(ws.recv(), 2)

    asyncio.run(go())


def test_refuses_a_hello_with_another_version(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client(hello=False) as ws:
                await ws.send(bytes([p.HELLO, 2]) + s.token)
                await closed_with(ws, p.PROTOCOL_ERROR)

    asyncio.run(go())


def test_refuses_flags_that_differ_from_the_decoding(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                # A query sent as a command, a command sent as a query.
                await ws.send(send(1, 0x01, 0xA0))
                assert await recv(ws) == p.result(1, p.REFUSED)
                await ws.send(send(2, 0x01, 0x05, expect_reply=True))
                assert await recv(ws) == p.result(2, p.REFUSED)
                # SET MAX LEVEL must be sent twice, and OFF must not.
                await ws.send(send(3, 0x01, 0x2A))
                assert await recv(ws) == p.result(3, p.REFUSED)
                await ws.send(send(4, 0x01, 0x00, send_twice=True))
                assert await recv(ws) == p.result(4, p.REFUSED)
                # A reserved command number does not decode.
                await ws.send(send(5, 0x01, 0x0E))
                assert await recv(ws) == p.result(5, p.REFUSED)
                assert s.frames() == []

    asyncio.run(go())


def test_decodes_device_type_commands_after_enable_device_type(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                # QUERY COLOUR TYPE FEATURES (DT8 opcode 0xF9) without ENABLE DEVICE TYPE 8 first: refused.
                await ws.send(send(1, 0x03, 0xF9, expect_reply=True))
                assert await recv(ws) == p.result(1, p.REFUSED)
                await ws.send(send(2, 0xC1, 0x08))
                assert await recv(ws) == p.result(2, p.SENT)
                await ws.send(send(3, 0x03, 0xF9, expect_reply=True))
                assert await recv(ws) == p.result(3, p.REPLY, 98)  # Colour temperature and three channels.
                # The context is the frame just before: a second DT8 query needs its own ENABLE.
                await ws.send(send(4, 0x03, 0xF9, expect_reply=True))
                assert await recv(ws) == p.result(4, p.REFUSED)

    asyncio.run(go())


def test_a_ping_keeps_the_session_and_silence_stops_it(dist: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(session, "SILENCE_S", 0.4)

    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                for _ in range(4):
                    await asyncio.sleep(0.2)
                    await ws.send(bytes([p.PING]))
                await ws.send(send(1, 0x02, 100))
                assert await recv(ws) == p.result(1, p.SENT)
                assert await recv(ws, 3) == p.stopped(p.SENT, p.SENT)
                await closed_with(ws, p.SILENCE)
            assert s.frames() == ["general.DAPC", *STOP]
            assert s.bus.gear[1].level == 0

    asyncio.run(go())


def test_the_silence_limit_is_three_seconds() -> None:
    assert session.SILENCE_S == 3.0
    assert session.HELLO_TIMEOUT_S == 1.0
    assert session.QUEUE_LIMIT == 8


def test_closing_the_connection_turns_the_bus_off(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(1, 0x02, 120))
                await recv(ws)
            for _ in range(100):
                if s.frames()[-2:] == STOP:
                    break
                await asyncio.sleep(0.02)
            assert s.frames() == ["general.DAPC", *STOP]
            assert s.bus.gear[1].level == 0

    asyncio.run(go())


def test_panic_with_a_full_queue_sends_nothing_queued_after_the_off(dist: Path) -> None:
    async def go() -> None:
        # Each frame takes the full timeout, so the queue fills.
        async with server(dist, quirk="slow") as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(0, 0x02, 100))
                await asyncio.sleep(0.05)
                for seq in range(1, 10):
                    await ws.send(send(seq, 0x02, 100 + seq))
                # One on the hasseb, eight queued, the tenth refused.
                await ws.send(bytes([p.PANIC]))
                got = [await recv(ws) for _ in range(11)]
                results = {m[2]: m[3] for m in got if m[0] == p.RESULT}
                assert got[-1] == p.stopped(p.HASSEB_TIMEOUT, p.HASSEB_TIMEOUT)
                assert results[0] == p.HASSEB_TIMEOUT
                assert sorted(k for k, v in results.items() if v == p.DROPPED) == list(range(1, 9))
                assert results[9] == p.REFUSED
                # The frame on the hasseb went first, then the stop, and nothing queued after it.
                assert s.frames() == ["general.DAPC", *STOP]
                # The session stays open after a panic.
                await ws.send(bytes([p.PING]))

    asyncio.run(go())


def test_panic_lets_the_frame_on_the_hasseb_finish_first(dist: Path) -> None:
    async def go() -> None:
        async with server(dist, quirk="slow") as s:
            assert s.hub.attached
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(1, 0x01, 0x2A, send_twice=True))  # SET MAX LEVEL A0, sent twice
                await asyncio.sleep(0.05)
                await ws.send(bytes([p.PANIC]))
                first = await recv(ws, 3)
                second = await recv(ws, 3)
                assert first == p.result(1, p.HASSEB_TIMEOUT)
                assert second[0] == p.STOPPED
                # Both copies of the pair, then TERMINATE and OFF: never between the copies.
                assert s.frames() == ["general.SetMaxLevel", "general.SetMaxLevel", *STOP]

    asyncio.run(go())


def test_shutdown_stops_and_tells_the_client(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                await s.hub.shutdown()
                assert await recv(ws) == p.stopped(p.SENT, p.SENT)
                await closed_with(ws, p.SERVER_STOPPING)
            assert s.frames()[-2:] == STOP

    asyncio.run(go())


def test_the_hasseb_going_and_coming(dist: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(session, "DEVICE_POLL_S", 0.05)

    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                s.device.plugged = False
                await ws.send(send(1, 0x01, 0xA0, expect_reply=True))
                got = {await recv(ws), await recv(ws)}
                assert got == {p.result(1, p.HASSEB_TIMEOUT), p.device(False)}
                s.device.plugged = True
                assert await recv(ws) == p.device(True)
                await ws.send(send(2, 0x01, 0xA0, expect_reply=True))
                assert (await recv(ws))[3] == p.REPLY

    asyncio.run(go())


def test_drops_reports_for_other_sequence_numbers(dist: Path) -> None:
    async def go() -> None:
        async with server(dist, quirk="wrong-sequence") as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(1, 0x01, 0xA0, expect_reply=True))
                assert await recv(ws) == p.result(1, p.REPLY, 0)

    asyncio.run(go())


def test_a_hasseb_that_never_answers_is_a_timeout(dist: Path) -> None:
    async def go() -> None:
        async with server(dist, quirk="no-answer") as s:
            assert not s.hub.attached
            async with s.client() as ws:
                w = await welcomed(ws)
                assert w[2:5] == bytes([0, 0, 0])
                await ws.send(send(1, 0x01, 0xA0, expect_reply=True))
                assert await recv(ws) == p.result(1, p.HASSEB_TIMEOUT)

    asyncio.run(go())


def test_an_idle_session_notices_an_unplug(dist: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(session, "DEVICE_POLL_S", 0.05)

    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                s.device.plugged = False
                assert await recv(ws) == p.device(False)
                s.device.plugged = True
                assert await recv(ws) == p.device(True)

    asyncio.run(go())


def test_a_stop_that_cannot_reach_the_hasseb_is_sent_when_it_is_back(dist: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Stage 11 review N6: the client goes away while the hasseb is unplugged."""
    monkeypatch.setattr(session, "DEVICE_POLL_S", 0.05)

    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(1, 0x02, 100))
                assert await recv(ws) == p.result(1, p.SENT)
                s.device.plugged = False
                assert await recv(ws) == p.device(False)
            # The client has gone. The stop could not be sent, and the server knows it.
            for _ in range(100):
                if s.hub.stop_owed:
                    break
                await asyncio.sleep(0.02)
            assert s.hub.stop_owed
            assert s.frames()[-2:] != STOP
            s.device.plugged = True
            for _ in range(100):
                if not s.hub.stop_owed:
                    break
                await asyncio.sleep(0.02)
            assert not s.hub.stop_owed
            assert s.frames()[-2:] == STOP

    asyncio.run(go())


def test_a_failed_stop_while_shutting_down_says_to_switch_off_by_hand(dist: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Stage 11 close review L3: nothing sends the OFF later once the server is stopping."""
    monkeypatch.setattr(session, "DEVICE_POLL_S", 0.05)

    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                s.device.plugged = False
                assert await recv(ws) == p.device(False)
                await s.hub.shutdown()
            assert any("switch them off by hand" in line for line in s.logs)
            assert not any("sent again when the hasseb is back" in line for line in s.logs)

    asyncio.run(go())


def test_silence_with_the_hasseb_away_leaves_the_stop_owed(dist: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Stage 11 close review L3: the client is gone before the stop, so a failed stop stays owed."""
    monkeypatch.setattr(session, "DEVICE_POLL_S", 0.05)
    monkeypatch.setattr(session, "SILENCE_S", 0.3)

    async def go() -> None:
        async with server(dist) as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(1, 0x02, 100))
                assert await recv(ws) == p.result(1, p.SENT)
                s.device.plugged = False
                for _ in range(100):
                    if s.hub.stop_owed:
                        break
                    await asyncio.sleep(0.02)
                assert s.hub.stop_owed and s.hub.client is None
                s.device.plugged = True
                for _ in range(100):
                    if not s.hub.stop_owed:
                        break
                    await asyncio.sleep(0.02)
            assert not s.hub.stop_owed
            assert s.frames()[-2:] == STOP

    asyncio.run(go())


def test_nothing_goes_out_after_the_final_off_when_the_server_stops(dist: Path) -> None:
    """Security review M1: a SEND that arrives while the server is stopping is dropped, not queued."""

    async def go() -> None:
        async with server(dist, quirk="slow") as s:
            async with s.client() as ws:
                await welcomed(ws)
                await ws.send(send(1, 0x02, 100))
                await asyncio.sleep(0.05)
                stopping = asyncio.create_task(s.hub.shutdown())
                await asyncio.sleep(0.01)
                await ws.send(send(2, 0x02, 120))
                await stopping
            frames_ = s.frames()
            assert frames_[-2:] == STOP
            assert frames_.count("general.DAPC") == 1

    asyncio.run(go())


def test_a_connection_while_stopping_is_refused(dist: Path) -> None:
    async def go() -> None:
        async with server(dist) as s:
            s.hub.closing = True
            async with s.client() as ws:
                await closed_with(ws, p.SERVER_STOPPING)
            s.hub.closing = False

    asyncio.run(go())


def test_a_stop_whose_off_reports_noise_still_counts_as_sent(dist: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Stage 12 security review L5: every frame asks for a report, so noise can come back for the OFF."""

    async def go() -> None:
        async with server(dist) as s:
            real = s.hub.link.transmit

            def noisy(a: int, b: int, expect_reply: bool, send_twice: bool) -> tuple[int, int]:
                status, data = real(a, b, expect_reply, send_twice)
                return (p.FRAMING_ERROR, 0) if (a, b) == frames.BROADCAST_OFF[:2] else (status, data)

            monkeypatch.setattr(s.hub.link, "transmit", noisy)
            assert await s.hub.stop() == (p.SENT, p.SENT)
            assert not s.hub.stop_owed

    asyncio.run(go())


def test_shutdown_closes_the_hasseb_for_good(dist: Path) -> None:
    """Stage 12: the device is closed on its own thread before exit, and a late frame cannot reopen it."""

    async def go() -> None:
        async with server(dist) as s:
            await s.hub.shutdown()
            assert s.frames()[-2:] == STOP
            assert s.hub.link.closed
            assert not s.hub.link.attached
            assert not s.hub.link.poll()

    asyncio.run(go())


def test_a_change_of_light_type_and_an_address_on_the_buttons_as_a_client_sees_them(dist: Path) -> None:
    """Stage 12b: the frames the app's check of the light type rests on, before, during and after."""

    async def go() -> None:
        async with server(dist) as s, s.client() as ws:
            await welcomed(ws)
            seq = 0

            async def tx(a: int, b: int, query: bool = False, twice: bool = False) -> int | str:
                nonlocal seq
                seq += 1
                await ws.send(send(seq, a, b, query, twice))
                got = await recv(ws)
                assert got[:3] == bytes([p.RESULT, 0, seq])
                names = {p.SENT: "sent", p.NO_REPLY: "none", p.FRAMING_ERROR: "framing"}
                return got[4] if got[3] == p.REPLY else names[got[3]]

            async def ask(a: int, b: int) -> int | str:
                return await tx(a, b, query=True)

            async def types(n: int) -> list[int | str]:
                """As the app's scan reads them: 255 means several, read in turn up to 254."""
                first = await ask(n << 1 | 1, 0x99)
                if first != 255:
                    return [first]
                out = []
                while (t := await ask(n << 1 | 1, 0xA7)) != 254:
                    out.append(t)
                return out

            async def present() -> list[int]:
                return [n for n in range(8) if await ask(n << 1 | 1, 0x91) == 255]

            async def output(n: int) -> int | str:
                """Memory bank 0, location 0x1A."""
                await tx(0xC3, 0)
                await tx(0xA3, 0x1A)
                return await ask(n << 1 | 1, 0xC5)

            missing = 0x96
            assert await present() == [0, 1]
            assert await types(0) == [6, 8]
            assert await types(1) == [6, 8]
            assert await ask(0xFF, missing) == "none"

            # In 5C with no address: five gear answer at once, and nobody is at A1.
            assert s.bus.buttons("light-type 5C") is not None
            assert await present() == [0]
            assert await ask(0xFF, missing) == "framing"

            assert s.bus.buttons("address 1") is not None
            assert await present() == [0, 1, 2, 3, 4, 5]
            assert [await types(n) for n in range(1, 6)] == [[6]] * 5
            assert [await output(n) for n in range(1, 6)] == [0, 1, 2, 3, 4]
            assert await ask(0xFF, missing) == "none"
            # Lit at full with no ceiling, until the app writes the profile again.
            assert [await ask(n << 1 | 1, 0xA0) for n in range(1, 6)] == [254] * 5
            assert [await ask(n << 1 | 1, 0xA1) for n in range(1, 6)] == [254] * 5
            # Colour commands get no answer.
            await tx(0xC1, 8)
            assert await ask(0x03, 0xF9) == "none"

            # Five outputs in a group: one frame sets them all, by level and by scene.
            for n, level in zip(range(1, 6), (10, 20, 30, 40, 50)):
                await tx(n << 1 | 1, 0x62, twice=True)  # ADD TO GROUP 2
                await tx(0xA3, level)
                await tx(n << 1 | 1, 0x43, twice=True)  # SET SCENE 3
            await tx(0x84, 100)  # DAPC to group 2
            assert [g.level for g in s.bus.gear] == [0, 100, 100, 100, 100, 100]
            await tx(0x85, 0x13)  # GO TO SCENE 3 to group 2
            assert [g.level for g in s.bus.gear] == [0, 10, 20, 30, 40, 50]
            await tx(0x85, 0x00)  # OFF to group 2
            assert [g.level for g in s.bus.gear] == [0] * 6

            # Back to C5: one gear with no address, on its colours, with no trace of the group.
            assert s.bus.buttons("light-type C5") is not None
            assert await present() == [0]
            assert await ask(0xFF, missing) == 255
            assert s.bus.buttons("address 1") is not None
            assert await present() == [0, 1]
            assert await types(1) == [6, 8]
            await tx(0xC1, 8)
            assert await ask(0x03, 0xF8) == 0x80  # QUERY COLOUR STATUS: the channels are lit.
            assert await ask(0x03, 0xC0) == 0

        assert s.bus.gear[1].level == 0

    asyncio.run(go())
