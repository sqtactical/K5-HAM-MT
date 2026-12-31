# Morse code (CW)

[Español](telegrafia.md) · **English**

| Menu | Options |
|---|---|
| `CW` | `OFF`; `PTT`: the PTT key, or an external straight key; `PADDLE`: PTT for dots and the side key below it for dashes, or an external paddle; `PAD INV`: the same, with dots and dashes swapped |
| `CW WPM` | 5 to 40 words per minute. With `PTT` it only sets the wait before receiving again |

What is transmitted depends on the channel's mode (the `Demodu` menu), and is shown on the main screen:

- **`MCW`, with the channel in FM:** a 700 Hz tone over FM. Any walkie-talkie can hear it.
- **`CW`, with the channel in USB:** a clean carrier, traditional CW. The receiving station needs a CW or SSB radio, or this
  same radio in USB. In this mode the radio listens 700 Hz lower, so that a carrier on the displayed frequency is heard as a
  tone. Open the squelch for weak signals.

Transmission starts with the first press and reception returns ten dots after the last one. The paddle is iambic (mode B):
squeezing both alternates dots and dashes. While CW is on, PTT does not transmit voice on the main screen; assign `CW` to the
lower side key to turn it on and off quickly. The upper side key cannot be used for that with `PADDLE` or `PAD INV`: it is the
dash there, and loses its normal function on that screen. `TxTOut` also cuts off CW: raise it if you make long transmissions.
With PTT, above about 25 words per minute the first element may come out short; the paddle is better there.

**Wiring the key** (two-plug Kenwood-type connector):

| Lever | Contact |
|---|---|
| Dot, or straight key | PTT: sleeve of the 3.5 mm plug |
| Dash | Data out of the radio: ring of the 2.5 mm plug, **with a 1 kΩ resistor in series** |
| Common | Ground: sleeve of the 2.5 mm plug |

- The resistor is required: except in the moments when it is being read, that contact is an output of the radio.
- This is the usual layout of this connector, but it **has not been verified on a UV-K5**: check it with a multimeter before
  soldering.
- Do not use mono plugs: they short contacts together. Paddles made for the CEC firmware work differently and are no use here.
- The programming cable uses the same contacts: connect one or the other.
