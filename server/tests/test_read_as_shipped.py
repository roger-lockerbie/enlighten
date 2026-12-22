"""The read-only tool's guard: it sends queries, DTR loads and ENABLE DEVICE TYPE, and nothing else."""

from __future__ import annotations

import pytest
from dali.address import GearBroadcast, GearShort
from dali.gear import colour as c
from dali.gear import general as g

from tools import read_as_shipped as ras

A = GearShort(0)


@pytest.mark.parametrize(
    "cmd",
    [
        g.QueryStatus(A),
        g.QueryActualLevel(A),
        g.QueryContentDTR0(A),
        g.ReadMemoryLocation(A),
        g.DTR0(5),
        g.DTR1(0),
        g.EnableDeviceType(8),
        c.QueryColourValue(A),
        c.QueryColourTypeFeatures(A),
    ],
)
def test_it_sends_what_only_reads(cmd):
    assert ras.allowed(cmd)


@pytest.mark.parametrize(
    "cmd",
    [
        g.DAPC(A, 10),
        g.Off(A),
        g.Off(GearBroadcast()),
        g.RecallMaxLevel(A),
        g.SetMaxLevel(A),
        g.SetPowerOnLevel(A),
        g.Reset(A),
        g.DTR2(0),
        g.WriteMemoryLocation(1),
        g.WriteMemoryLocationNoReply(1),
        g.EnableWriteMemory(A),
        g.Compare(),
        g.Terminate(),
        g.Initialise(),
        g.Randomise(),
        g.Withdraw(),
        g.ProgramShortAddress(1),
        c.Activate(A),
        c.SetTemporaryColourTemperature(A),
        c.StoreColourTemperatureTcLimit(A),
    ],
)
def test_it_refuses_everything_else(cmd):
    assert not ras.allowed(cmd)


class _Bus:
    def __init__(self):
        self.sent = []

    def transmit(self, a, b, expect, twice):
        self.sent.append((a, b))
        return (0, 0)


def test_a_refused_command_never_reaches_the_bus():
    bus = _Bus()
    reader = ras.Reader(bus)
    with pytest.raises(SystemExit):
        reader.send(g.WriteMemoryLocation(1))
    with pytest.raises(SystemExit):
        reader.send(g.SetMaxLevel(A))
    assert bus.sent == []


def test_identifiers_are_left_out_unless_asked_for():
    class Answers(_Bus):
        def transmit(self, a, b, expect, twice):
            self.sent.append((a, b))
            return (ras.p.REPLY, 7)

    hidden = ras.read_driver(ras.Reader(Answers()), 0)
    assert hidden["random_address"] == ras.HIDDEN
    assert [i for i, v in enumerate(hidden["memory_bank_0"]) if v == ras.HIDDEN] == list(range(11, 19))
    shown = ras.read_driver(ras.Reader(Answers()), 0, identifiers=True)
    assert shown["random_address"] == [7, 7, 7]
    assert ras.HIDDEN not in shown["memory_bank_0"]
