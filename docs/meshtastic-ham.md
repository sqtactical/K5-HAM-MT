# K5-HAM-MT: protocolo de Meshtastic para radioaficionados

**Español** · [English](meshtastic-ham.en.md)

Variante **experimental** de la versión HAM que usa el protocolo de Meshtastic en vez del propio. Solo para
radioaficionados con licencia. No es un producto de Meshtastic LLC ni está avalado por ella. Meshtastic® es una marca
registrada de Meshtastic LLC.

**Estado:** probada en el emulador, contra paquetes escritos según los `.proto` oficiales, y entre dos UV-K5 reales a corta
distancia (FSK 4800 funciona). **No se ha probado con un nodo SX126x.**

No se entiende con las versiones K5-MESH y K5-HAM de [K5-MESH](https://github.com/sqtactical/K5-MESH). Tampoco con los nodos LoRa: el chip de la radio no tiene LoRa.

## Compilar

```
python build.py --gcc <toolchain>/bin --name mt --version v0.6 ENABLE_MT=1
python build.py --gcc <toolchain>/bin --name mt-en --version v0.6 ENABLE_MT=1 ENABLE_ENGLISH=1
```

## Señal

| | |
|---|---|
| Modulación | 2-FSK directa, sin blanqueo (whitening) |
| Preámbulo | 16 bytes al transmitir |
| Sync | `2D 4B D4 93` |
| Longitud | 1 byte, 253 como máximo: el FIFO del BK4819 es de 256 bytes |
| CRC | 2 bytes, polinomio 0x1021, inicio 0x1D0F, invertido, con el byte de longitud incluido |
| Velocidad | la del menú Modem |

Es la trama de los modos GFSK para SX126x de [meshtastic/firmware#12339](https://github.com/meshtastic/firmware/pull/12339),
pero esos modos empiezan en 25 kb/s y esta radio no pasa de 4,8 kb/s. **Para hablar con un nodo hace falta un preset nuevo**
de 4,8 kb/s (o 2,4, 1,2 o 0,7) en la banda de la radio.

- Con un SX126x solo valen los modos **FSK** de 700 b/s en adelante: 700, 1200, 2400 y 4800. FFSK 1200 y 2400 usan otra
  modulación y solo sirven entre radios. Con FSK 150 y 300, la radio mezcla los bits a su manera.
- No está FSK 6300: entre radios reales se perdían casi todos los mensajes. Si estaba elegido, queda FFSK 1200.
- La desviación no está medida. El receptor del nodo debería abrirse a unos 12-20 kHz para empezar.

Por confirmar con un nodo: el orden y la polaridad de los bits, y que el CRC del SX126x incluya el byte de longitud.

## Qué hace

- **Mensajes** de canal y directos, con ACK, NAK y hasta tres intentos. Hasta 200 caracteres. Los acentos se muestran sin
  tilde y los emojis como `?`.
- **Retransmisión** con los tiempos por nivel de señal, `CLIENT`, `CLIENT_MUTE` y `ROUTER`.
- **Siguiente salto**: con cada respuesta aprende por qué vecino se llega a un nodo, y los mensajes directos van solo por
  ahí. Si falla, el último intento sale por todos. Al reenviar lo ajeno no elige camino.
- **Nodos** (40): nombre, rol, batería, locator, saltos y señal. En la lista, `*` traza la ruta y `F` abre los datos.
- **Traceroute**: lo pide, lo contesta y se anota al reenviarlo. El SNR sale como desconocido, porque el chip no lo mide.
- **Se presenta** con indicativo y SSID, como estación con licencia, al menos cada 10 minutos.
- **Telemetría y posición**: lee la batería y el locator de los demás y las reenvía, pero no manda las suyas.

## Menú

`F` abre los ajustes. Las cifras eligen fila y opción: `F 4 6` pone el módem en FSK 1200. En Canales,
`M` cambia el nombre y `*` activa o desactiva.

En el chat, las flechas desplazan los mensajes y las teclas laterales cambian de canal (al revés que en K5-HAM).

El canal del nodo tiene que llamarse igual, sin clave y con nombre: si se deja en blanco, Meshtastic usa el del preset.

## Qué no hace, a propósito

Al no haber cifrado, no lee, confirma ni reenvía mensajes cifrados, los que llegan de internet (MQTT) ni los de nodos que
se anuncian sin licencia. No comprueba firmas ni las pone: un nodo con la política de firmas `STRICT` descartará lo suyo.

Las reacciones no se muestran, pero se confirman y se reenvían. Las respuestas salen como un mensaje normal.

Tampoco tiene administración remota, conexión con la app, Store & Forward ni waypoints.

## Qué pierde frente a K5-HAM

La radio FM comercial y la corrección de errores propia. Las letras grandes de los menús son algo distintas.

## Ideas pendientes

**Modos ultralentos con un SX126x (FSK 300 y 150).** El SX126x no baja de 600 b/s, pero puede enviar cada bit repetido: 2 veces
a 600 b/s son 300 b/s en el aire, y 4 veces, 150. Sin probar. Lo que hay que resolver:

- **Tamaño:** caben 255 bytes por trama, así que quedan unos 120 útiles a 300 b/s y unos 55 a 150, cabecera de 16 incluida.
  Para mensajes más largos habría que partirlos, como hace FLRC en [#12339](https://github.com/meshtastic/firmware/pull/12339).
- **Preámbulo, sync y CRC** a mano en el nodo, porque los del chip irían a 600 b/s. El sync de 4 bytes, repetido 2 veces, ocupa
  justo los 8 que admite el chip; repetido 4 veces no cabe y habría que buscar solo una parte.
- **Mezcla de bits:** a 300 b/s o menos esta radio usa el mezclador del BK4819, cuya secuencia no conocemos. Habría que
  averiguarla o sustituirla en la radio por una propia.
- **Ganancia:** como mucho unos 3 dB cada vez que la velocidad baja a la mitad, a cambio del doble de tiempo en el aire.

**Corrección de errores (FEC).** El protocolo no la lleva en FSK. Habría que añadirla igual en el nodo y en la radio.
