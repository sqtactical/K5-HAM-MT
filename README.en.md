<p align="center"><img src="docs/social/social-preview-en.png" alt="K5 MESH: mesh messaging for the Quansheng UV-K5" width="100%"></p>

<p align="center"><a href="README.md">Español</a> · <b>English</b></p>

# K5 MESH

Firmware for the **Quansheng UV-K5 V1** that adds **mesh text messaging**, in the style of Meshtastic. Each radio can repeat the
others' messages, so they travel further. It is still a walkie-talkie, with its channels and FM radio.

> [!WARNING]
> **Experimental: tested in an emulator, never yet on a real radio.** Save a backup of each radio before installing it.
> It is not for the UV-K5 V2 or V3: they have a different processor and it may leave them unusable.

> [!NOTE]
> It is not compatible with LoRa or Meshtastic: the UV-K5 has no LoRa radio. It only talks to other UV-K5s running K5 MESH.

## What it does

- **7 message channels**, open or encrypted with AES-256, using a phrase or a random key.
- **Private messages**, a list of the radios you have heard, and delivery confirmation.
- **Client, client_mute and router roles**, with 1 to 7 hops.
- **7 modems**, from FSK 300 to FSK 4800, with error correction.
- **Phone-style writing** on the keypad, with a box that shows which letter comes next.
- **Six power levels**, from 125 mW to 5 W, approximate.
- **Web configurator** for the mesh, the 200 channels and all the settings, with CHIRP CSV.

<table>
  <tr>
    <td align="center" width="33%"><img src="manual/img/en/chat.png" alt="Chat"><br><b>Chat</b></td>
    <td align="center" width="33%"><img src="manual/img/en/editor.png" alt="Editor"><br><b>Writing</b></td>
    <td align="center" width="33%"><img src="manual/img/en/ham-analizador.png" alt="Band scope"><br><b>Band scope (HAM)</b></td>
  </tr>
</table>

## Download

| | English | Spanish |
|---|---|---|
| **Standard**, with encryption | [firmware-en.packed.bin](salida/firmware-en.packed.bin) | [firmware.packed.bin](salida/firmware.packed.bin) |
| **HAM**, no encryption, with callsign, CW and band scope | [firmware-ham-en.packed.bin](salida/firmware-ham-en.packed.bin) | [firmware-ham.packed.bin](salida/firmware-ham.packed.bin) |
| **Manual** | [manual-en.pdf](manual/manual-en.pdf) | [manual.pdf](manual/manual.pdf) |
| **Configurator** | [programador.html](web/programador.html) | the same file: choose the language at the top |

The two versions understand each other on channels that are not encrypted, whatever their language.

## Installing

1. Download the repository (**Code → Download ZIP**) and open `web/programador.html` in Chrome or Edge on a computer. It is a local page: it sends nothing to the internet.
2. Connect the radio with its programming cable, press **Connect and read** and save a **Backup**. It includes that radio's calibration, which is unique.
3. Switch the radio on while holding PTT and install one of the `.packed.bin` files with your usual UV-K5 flashing program.
4. Press `F` and then `M` to enter messaging.

Messaging uses the memory area of the DTMF contacts and erases any that are there. The radio channels are kept. Everything else is in the [manual](manual/manual-en.pdf).

## Building

You need the [Arm toolchain 10.3-2021.10](https://developer.arm.com/downloads/-/gnu-rm), Python 3 and, for the tests, Node 22 or later.

```
python build.py --gcc <toolchain>/bin
python build.py --gcc <toolchain>/bin --name ham-en ENABLE_HAM=1 ENABLE_ENGLISH=1
python tests/run.py --gcc <toolchain>/bin
```

The tests run the real ARM code in a Cortex-M0 emulator, with a simulated radio, memory and cable.
The [technical guide](docs/guia.md) (in Spanish) covers the details: security, modems, memory and wiring.

## Use it legally

Frequencies, power and encryption depend on your country and your licence. Encryption is usually forbidden on the amateur bands; that is what the HAM version is for.
Do not rely on this firmware in an emergency.

## Licence and credits

[AGPL-3.0](LICENSE), with no warranty: you may use, change and share it, and if you distribute a modified version you must publish its source under the same licence.

Based on [kamilsss655's firmware](https://github.com/kamilsss655/uv-k5-firmware-custom), which builds on the work of DualTachyon, OneOfEleven, egzumer, fagci, joaquimorg and others. That inherited code keeps its [Apache 2.0](LICENSES/Apache-2.0.txt) licence. See [CREDITOS.md](CREDITOS.md).
