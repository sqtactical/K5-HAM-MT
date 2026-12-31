# K5-HAM-MT: the Meshtastic protocol for radio amateurs

[Español](meshtastic-ham.md) · **English**

An **experimental** variant of the HAM version that uses the Meshtastic protocol instead of its own. For licensed radio
amateurs only. It is not a Meshtastic LLC product and is not endorsed by it. Meshtastic® is a registered trademark of
Meshtastic LLC.

**Status:** tested in the emulator, against packets written from the official `.proto` files, and between two real UV-K5s at
short range (FSK 4800 works). **It has not been tested with an SX126x node.**

It cannot talk to the K5-MESH and K5-HAM versions of [K5-MESH](https://github.com/sqtactical/K5-MESH), nor to LoRa nodes: the
radio's chip has no LoRa.

## Building

```
python build.py --gcc <toolchain>/bin --name mt --version v0.6 ENABLE_MT=1
python build.py --gcc <toolchain>/bin --name mt-en --version v0.6 ENABLE_MT=1 ENABLE_ENGLISH=1
```

## Signal

| | |
|---|---|
| Modulation | Direct 2-FSK, no whitening |
| Preamble | 16 bytes when transmitting |
| Sync word | `2D 4B D4 93` |
| Length | 1 byte, 253 at most: the BK4819's FIFO holds 256 bytes |
| CRC | 2 bytes, polynomial 0x1021, initial value 0x1D0F, inverted, length byte included |
| Bit rate | The one chosen in the Modem menu |

This is the frame of the SX126x GFSK modes in [meshtastic/firmware#12339](https://github.com/meshtastic/firmware/pull/12339),
but those modes start at 25 kb/s and this radio tops out at 4.8 kb/s. **Talking to a node takes a new preset** at 4.8 kb/s
(or 2.4, 1.2 or 0.7) in the radio's band.

- Only the **FSK** modes from 700 b/s up work with an SX126x: 700, 1200, 2400 and 4800. FFSK 1200 and 2400 use another
  modulation and only work between these radios. With FSK 150 and 300, the radio scrambles the bits in its own way.
- FSK 6300 is not included: between real radios nearly every message was lost. A radio that had it selected goes to FFSK 1200.
- The deviation has not been measured. As a starting point, the node's receiver should be about 12-20 kHz wide.

Still to be confirmed with a node: bit order and polarity, and whether the SX126x's CRC includes the length byte.

## What it does

- **Messages**, channel and direct, with ACK, NAK and up to three attempts. Up to 200 characters. Accented letters are shown
  without the accent, and emoji as `?`.
- **Rebroadcasting** with delays based on signal level, as `CLIENT`, `CLIENT_MUTE` or `ROUTER`.
- **Next hop:** from each reply it learns which neighbour leads to a node, and direct messages then go only that way. If that
  fails, the last attempt is flooded. It does not choose a path when relaying other nodes' traffic.
- **Nodes** (40): name, role, battery, locator, hops and signal. In the list, `*` runs a traceroute and `F` opens the details.
- **Traceroute:** it requests them, answers them and adds itself when relaying. SNR is reported as unknown, because the chip
  does not measure it.
- **Announces itself** with callsign and SSID, as a licensed station, at least every 10 minutes.
- **Telemetry and position:** it reads other nodes' battery and locator and relays them, but sends none of its own.

## Menu

`F` opens the settings. Number keys pick the row and the option: `F 4 6` sets the modem to FSK 1200. In Channels, `M` renames
and `*` turns a channel on or off.

In the chat, the arrows scroll the messages and the side keys change channel (the other way round from K5-HAM).

The node's channel must have the same name, no key, and the name must not be left blank: Meshtastic then uses the preset's name.

## What it leaves out on purpose

As there is no encryption, it does not read, acknowledge or relay messages that are encrypted, that come from the internet
(MQTT), or that come from nodes announcing themselves as unlicensed. It neither checks nor adds signatures: a node with the
`STRICT` signature policy will discard its packets.

Reactions are not shown, but they are acknowledged and relayed. Replies appear as ordinary messages.

It also has no remote administration, app connection, Store & Forward or waypoints.

## What it loses compared with K5-HAM

Broadcast FM radio and K5-HAM's own error correction. The large letters in the menus look slightly different.

## Ideas for later

**Ultra-slow modes with an SX126x (FSK 300 and 150).** The SX126x cannot go below 600 b/s, but it can send each bit more than
once: twice at 600 b/s is 300 b/s on the air, and four times is 150. Untested. What needs solving:

- **Size:** a frame holds 255 bytes, which leaves about 120 usable at 300 b/s and about 55 at 150, 16-byte header included.
  Longer messages would have to be split, as FLRC does in [#12339](https://github.com/meshtastic/firmware/pull/12339).
- **Preamble, sync word and CRC** in the node's software, because the chip's own would go out at 600 b/s. The 4-byte sync word
  sent twice takes exactly the 8 bytes the chip allows; sent four times it does not fit, and only part of it could be matched.
- **Scrambling:** at 300 b/s and below this radio uses the BK4819's scrambler, whose sequence we do not know. It would have to
  be worked out, or replaced in the radio with one of our own.
- **Gain:** at most about 3 dB each time the bit rate is halved, in exchange for twice the time on air.

**Forward error correction (FEC).** The protocol has none in FSK. It would have to be added the same way to the node and the radio.
