<p align="center"><img src="docs/img/arranque.png" alt="Pantalla de arranque" width="420"></p>

<h1 align="center">K5-HAM-MT</h1>

<p align="center"><b>Español</b> · <a href="README.en.md">English</a></p>

<p align="center">
  <a href="https://github.com/sqtactical/K5-HAM-MT/actions/workflows/main.yml"><img src="https://github.com/sqtactical/K5-HAM-MT/actions/workflows/main.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="https://img.shields.io/badge/radio-UV--K5%20V1-15180f" alt="UV-K5 V1">
  <img src="https://img.shields.io/badge/estado-experimental-b34a00" alt="experimental">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licencia-AGPL--3.0-5d665f" alt="AGPL-3.0"></a>
</p>

**Firmware para el Quansheng UV-K5 V1 que habla el protocolo de Meshtastic® por FSK, en claro, para radioaficionados.** Usa los mismos paquetes, retransmisión, confirmaciones y traceroute, con el chip de la propia radio y sin añadir hardware.

> [!WARNING]
> **Es experimental y solo para radioaficionados con licencia.** Los mensajes funcionan entre dos UV-K5 V1 reales; la malla con más radios solo se ha probado en un emulador. En una V2 o V3 puede dejar la radio inservible.

> [!IMPORTANT]
> **Hoy solo habla con otros UV-K5 que lleven K5-HAM-MT.** No se entiende con los nodos Meshtastic LoRa: el chip de la radio no tiene LoRa. La trama está pensada para un nodo SX126x en FSK, pero el nodo necesita un preset lento que aún no existe, y no se ha probado. Ver [los detalles](docs/meshtastic-ham.md#señal).

## Qué hace

<table>
  <tr>
    <td align="center" valign="top" width="33%"><img src="docs/img/chat.png" alt="Mensajes"><br><b>Mensajes</b><br><sub>De canal y directos, con confirmación y hasta 200 caracteres.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/nodos.png" alt="Nodos"><br><b>Nodos</b><br><sub>Hasta 40, con señal o saltos. <code>*</code> traza la ruta.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/modem.png" alt="9 velocidades"><br><b>9 velocidades</b><br><sub>De FSK 150 a FSK 4800.</sub></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="33%"><img src="docs/img/editor.png" alt="Teclado de móvil antiguo"><br><b>Teclado de móvil antiguo</b><br><sub>Un recuadro enseña qué letra toca.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/datos.png" alt="Datos de cada nodo"><br><b>Datos de cada nodo</b><br><sub>Locator, batería, saltos y señal.</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/img/ajustes.png" alt="Menú con cifras"><br><b>Menú con cifras</b><br><sub><code>F 4 6</code> pone el módem en FSK 1200.</sub></td>
  </tr>
</table>

- **Retransmite** como `CLIENT`, `CLIENT_MUTE` o `ROUTER`, y aprende el siguiente salto para los mensajes directos.
- **Lleva la telemetría y la posición de otros**, pero no envía las suyas.
- **Se identifica** con indicativo y SSID (`EA1ABC-7`) al menos cada 10 minutos. Sin indicativo no transmite.
- **Sigue siendo un walkie**, con seis potencias, analizador de banda y [telegrafía](docs/telegrafia.md) con el PTT o como paddle con las teclas laterales.

No cifra nada, y no lee, confirma ni reenvía mensajes cifrados, de internet (MQTT) ni de nodos que se anuncian sin licencia. Tampoco tiene conexión con la app, administración remota, Store & Forward, waypoints ni radio FM comercial.

## Descargar

**[⬇ Español](https://github.com/sqtactical/K5-HAM-MT/raw/main/salida/k5-ham-mt-v0.6.packed.bin)** · **[⬇ Inglés](https://github.com/sqtactical/K5-HAM-MT/raw/main/salida/k5-ham-mt-v0.6-en.packed.bin)** · [SHA-256](salida/SHA256SUMS.txt)

## Instalar

1. **Descarga** [el repositorio en ZIP](https://github.com/sqtactical/K5-HAM-MT/archive/refs/heads/main.zip) y descomprímelo.
2. **Guarda una copia de seguridad.** Abre `web/programador.html` en Chrome o Edge, conecta la radio y pulsa *Conectar y leer* y *Copia de seguridad*. Incluye la calibración, que es única de cada radio.
3. **Instala.** Sin el cable, enciende la radio con el PTT pulsado. Enchufa el cable y carga el `.packed.bin` de la carpeta `salida` con tu programa habitual para UV-K5. Solo vale si el bootloader es 2.x a 4.x (V1).
4. **Entra en la mensajería** con <kbd>F</kbd> y luego <kbd>M</kbd>, y pon tu indicativo. Todas las radios deben tener la misma frecuencia, el mismo módem y el mismo nombre de canal.

La mensajería ocupa la memoria de los contactos DTMF y borra los que hubiera. Los canales de radio se conservan.

¿Vienes de EGZUMER y sale `TX DISABLE`? Revisa *Bandas permitidas* en el configurador: su lista va en otro orden.

## Chuleta

| Tecla | En el chat | Escribiendo |
|:---:|---|---|
| <kbd>M</kbd> | Escribir | Enviar |
| <kbd>▲</kbd> <kbd>▼</kbd> | Desplazar los mensajes | Mover el cursor |
| Laterales | Cambiar de canal | |
| <kbd>*</kbd> | Ver los nodos | abc, ABC o 123 |
| <kbd>F</kbd> | Ajustes (larga: bloquear el teclado) | Borrar |
| <kbd>EXIT</kbd> | Volver al walkie | Salir sin perder el texto |

## Compilar y probar

Hacen falta el [compilador de Arm 10.3-2021.10](https://developer.arm.com/downloads/-/gnu-rm), Python 3 y, para las pruebas, Node 22 o posterior.

```
python build.py --gcc <toolchain>/bin --name mt --version v0.6 ENABLE_MT=1
python build.py --gcc <toolchain>/bin --name mt-en --version v0.6 ENABLE_MT=1 ENABLE_ENGLISH=1
python tests/run.py --gcc <toolchain>/bin
```

Las pruebas ejecutan el código ARM real en un emulador de Cortex-M0. El protocolo está en [mesh/mt.c](mesh/mt.c) y se explica en [docs/meshtastic-ham.md](docs/meshtastic-ham.md).

## Relación con K5-MESH

Es una variante de [K5-MESH](https://github.com/sqtactical/K5-MESH), que usa un protocolo propio, con cifrado y corrección de errores. **No se entienden entre sí.** Comparten código, por eso aquí también están esas versiones; para usarlas, descárgalas de su repositorio.

## Úsalo dentro de la ley

Las frecuencias, la potencia y la identificación dependen de tu país y de tu licencia. No dependas de este firmware en una emergencia.

## Licencia y créditos

[AGPL-3.0](LICENSE), sin garantía. Parte del [firmware de kamilsss655](https://github.com/kamilsss655/uv-k5-firmware-custom), que se apoya en el trabajo de DualTachyon, OneOfEleven, egzumer, fagci, joaquimorg y otros; ese código conserva su licencia [Apache 2.0](LICENSES/Apache-2.0.txt). Ver [CREDITOS.md](CREDITOS.md).

<sub>Meshtastic® es una marca registrada de Meshtastic LLC. K5-HAM-MT es un proyecto independiente: no está afiliado al proyecto Meshtastic ni a Quansheng, ni cuenta con su respaldo.</sub>
