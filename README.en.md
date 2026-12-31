<p align="center"><img src="docs/img/arranque.png" alt="Boot screen" width="420"></p>

<h1 align="center">K5-HAM-MT</h1>

<p align="center"><a href="README.md">Español</a> · <b>English</b></p>

<p align="center">
  <a href="https://github.com/sqtactical/K5-HAM-MT/actions/workflows/main.yml"><img src="https://github.com/sqtactical/K5-HAM-MT/actions/workflows/main.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="https://img.shields.io/badge/radio-UV--K5%20V1-15180f" alt="UV-K5 V1">
  <img src="https://img.shields.io/badge/status-experimental-b34a00" alt="experimental">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-5d665f" alt="AGPL-3.0"></a>
</p>

**Firmware for the Quansheng UV-K5 V1 that speaks the Meshtastic® protocol over FSK, in the clear, for radio amateurs.** Same packets, rebroadcasting, acknowledgements and traceroute, using the radio's own chip and no extra hardware.

> [!WARNING]
> **Experimental, and for licensed radio amateurs only.** Messaging works between two real UV-K5 V1 radios; meshes with more radios have only been tested in an emulator. On a V2 or V3 it can brick the radio.

> [!IMPORTANT]
> **Today it only talks to other UV-K5s running K5-HAM-MT.** It cannot talk to LoRa Meshtastic nodes: the radio's chip has no LoRa. The frame is designed for an SX126x node in FSK, but the node needs a slow preset that does not exist yet, and this is untested. See [the details](docs/meshtastic-ham.md#señal) (in Spanish).

## What it does

<table>
  <tr>
    <td align="center" valign="top" width="33%"><img src="docs/img/chat.png" alt="Messages"><br><b>Messages</b><br><sub>Channel and direct, acknowledged, up to 200 characters.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/nodos.png" alt="Nodes"><br><b>Nodes</b><br><sub>Up to 40, with signal or hops. <code>*</code> runs a traceroute.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/modem.png" alt="9 speeds"><br><b>9 speeds</b><br><sub>From FSK 150 to FSK 4800.</sub></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="33%"><img src="docs/img/editor.png" alt="Old-phone typing"><br><b>Old-phone typing</b><br><sub>A box shows which letter comes next.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/datos.png" alt="Node details"><br><b>Node details</b><br><sub>Locator, battery, hops and signal.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/ajustes.png" alt="Number-key menu"><br><b>Number-key menu</b><br><sub><code>F 4 6</code> sets the modem to FSK 1200.</sub></td>
  </tr>
</table>

<sub>Screenshots are from the Spanish build.</sub>

- **Rebroadcasts** as `CLIENT`, `CLIENT_MUTE` or `ROUTER`, and learns the next hop for direct messages.
- **Carries other nodes' telemetry and position**, but sends none of its own.
- **Identifies** with callsign and SSID (`EA1ABC-7`) at least every 10 minutes. It does not transmit without a callsign.
- **Still a walkie-talkie**, with six power levels, a band scope and [CW](docs/telegrafia.md) (in Spanish), keyed with PTT or using the side keys as a paddle.

Nothing is encrypted, and it does not read, acknowledge or rebroadcast messages that are encrypted, come from the internet (MQTT) or come from nodes announcing themselves as unlicensed. It also has no app connection, remote admin, Store & Forward, waypoints or broadcast FM radio.

## Download

**[⬇ English](https://github.com/sqtactical/K5-HAM-MT/raw/main/salida/k5-ham-mt-v0.6-en.packed.bin)** · **[⬇ Spanish](https://github.com/sqtactical/K5-HAM-MT/raw/main/salida/k5-ham-mt-v0.6.packed.bin)** · [SHA-256](salida/SHA256SUMS.txt)

## Install

1. **Download** [the repository as a ZIP](https://github.com/sqtactical/K5-HAM-MT/archive/refs/heads/main.zip) and unzip it.
2. **Make a backup.** Open `web/programador.html` in Chrome or Edge, pick English at the top, connect the radio, read it and save a backup. It includes the calibration, which is unique to each radio.
3. **Install.** With the cable unplugged, turn the radio on while holding PTT. Plug in the cable and load the `.packed.bin` from the `salida` folder with your usual UV-K5 flashing tool. Only for bootloader 2.x to 4.x (V1).
4. **Open messaging** with <kbd>F</kbd> then <kbd>M</kbd>, and enter your callsign. All radios need the same frequency, modem and channel name.

Messaging uses the DTMF contacts memory and erases any contacts there. Radio channels are kept.

Coming from EGZUMER and seeing `TX DISABLE`? Check the allowed bands setting in the web configurator: its list is in a different order.

## Cheat sheet

| Key | In the chat | While typing |
|:---:|---|---|
| <kbd>M</kbd> | Write | Send |
| <kbd>▲</kbd> <kbd>▼</kbd> | Scroll messages | Move the cursor |
| Side keys | Change channel | |
| <kbd>*</kbd> | Show nodes | abc, ABC or 123 |
| <kbd>F</kbd> | Settings (hold: lock the keypad) | Delete |
| <kbd>EXIT</kbd> | Back to the walkie-talkie | Leave, keeping the text |

## Build and test

You need the [Arm 10.3-2021.10 compiler](https://developer.arm.com/downloads/-/gnu-rm), Python 3 and, for the tests, Node 22 or later.

```
python build.py --gcc <toolchain>/bin --name mt --version v0.6 ENABLE_MT=1
python build.py --gcc <toolchain>/bin --name mt-en --version v0.6 ENABLE_MT=1 ENABLE_ENGLISH=1
python tests/run.py --gcc <toolchain>/bin
```

The tests run the real ARM code in a Cortex-M0 emulator. The protocol is in [mesh/mt.c](mesh/mt.c) and is described in [docs/meshtastic-ham.md](docs/meshtastic-ham.md) (in Spanish).

## How it relates to K5-MESH

It is a variant of [K5-MESH](https://github.com/sqtactical/K5-MESH), which uses its own protocol with encryption and error correction. **They cannot talk to each other.** They share code, so those versions are in this source tree too; to use them, download them from their own repository.

## Stay legal

Frequencies, power and identification depend on your country and your licence. Do not rely on this firmware in an emergency.

## Licence and credits

[AGPL-3.0](LICENSE), without warranty. Based on [kamilsss655's firmware](https://github.com/kamilsss655/uv-k5-firmware-custom), which builds on work by DualTachyon, OneOfEleven, egzumer, fagci, joaquimorg and others; that code keeps its [Apache 2.0](LICENSES/Apache-2.0.txt) licence. See [CREDITOS.md](CREDITOS.md).

<sub>Meshtastic® is a registered trademark of Meshtastic LLC. K5-HAM-MT is an independent project: it is not affiliated with or endorsed by the Meshtastic project or Quansheng.</sub>
