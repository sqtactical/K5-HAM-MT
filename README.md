<p align="center"><img src="docs/social/social-preview.png" alt="K5 MESH: mensajes en malla para el Quansheng UV-K5" width="100%"></p>

<p align="center"><b>Español</b> · <a href="README.en.md">English</a></p>

# K5 MESH

Firmware para el **Quansheng UV-K5 V1** que añade **mensajes de texto en malla**, al estilo de Meshtastic. Cada radio puede repetir
los mensajes de las demás, así que llegan más lejos. Sigue siendo un walkie, con sus canales y la radio FM.

> [!WARNING]
> **Experimental: probado en un emulador, todavía nunca en una radio real.** Guarda una copia de seguridad de cada radio antes de instalarlo.
> No sirve para el UV-K5 V2 ni V3: llevan otro procesador y puede dejarlos inservibles.

> [!NOTE]
> No es compatible con LoRa ni con Meshtastic: el UV-K5 no tiene radio LoRa. Solo se entiende con otros UV-K5 que lleven K5 MESH.

## Qué hace

- **7 canales de mensajes**, abiertos o cifrados con AES-256, con una frase o una clave aleatoria.
- **Mensajes privados**, lista de las radios oídas y confirmación de entrega.
- **Roles client, client_mute y router**, con 1 a 7 saltos.
- **7 módems**, de FSK 300 a FSK 4800, con corrección de errores.
- **Escritura como en un móvil antiguo**, con un recuadro que enseña qué letra toca.
- **Seis potencias**, de 125 mW a 5 W, aproximadas.
- **Configurador web** para la malla, los 200 canales y todos los ajustes, con CSV de CHIRP.

<table>
  <tr>
    <td align="center" width="33%"><img src="manual/img/chat.png" alt="Chat"><br><b>Chat</b></td>
    <td align="center" width="33%"><img src="manual/img/editor.png" alt="Editor"><br><b>Escribir</b></td>
    <td align="center" width="33%"><img src="manual/img/ham-analizador.png" alt="Analizador de banda"><br><b>Analizador (HAM)</b></td>
  </tr>
</table>

## Descargar

| | Español | Inglés |
|---|---|---|
| **Normal**, con cifrado | [firmware.packed.bin](salida/firmware.packed.bin) | [firmware-en.packed.bin](salida/firmware-en.packed.bin) |
| **HAM**, sin cifrado, con indicativo, CW y analizador | [firmware-ham.packed.bin](salida/firmware-ham.packed.bin) | [firmware-ham-en.packed.bin](salida/firmware-ham-en.packed.bin) |
| **Manual** | [manual.pdf](manual/manual.pdf) | [manual-en.pdf](manual/manual-en.pdf) |
| **Configurador** | [programador.html](web/programador.html) | el mismo archivo: el idioma se elige arriba |

Las dos versiones se entienden entre sí en los canales sin cifrar, sea cual sea su idioma.

## Instalar

1. Descarga el repositorio (**Code → Download ZIP**) y abre `web/programador.html` con Chrome o Edge en un ordenador. Es una página local: no envía nada a internet.
2. Conecta la radio con su cable de programación, pulsa **Conectar y leer** y guarda una **Copia de seguridad**. Incluye la calibración de esa radio, que es única.
3. Enciende la radio con el PTT pulsado e instala uno de los `.packed.bin` con tu programa habitual para UV-K5.
4. Pulsa `F` y luego `M` para entrar en la mensajería.

La mensajería ocupa la memoria de los contactos DTMF y borra los que hubiera. Los canales de radio se conservan. Todo lo demás está en el [manual](manual/manual.pdf).

## Compilar

Hacen falta el [compilador de Arm 10.3-2021.10](https://developer.arm.com/downloads/-/gnu-rm), Python 3 y, para las pruebas, Node 22 o posterior.

```
python build.py --gcc <toolchain>/bin
python build.py --gcc <toolchain>/bin --name ham ENABLE_HAM=1
python tests/run.py --gcc <toolchain>/bin
```

Las pruebas ejecutan el código ARM real en un emulador de Cortex-M0, con radio, memoria y cable simulados.
La [guía técnica](docs/guia.md) explica los detalles: seguridad, módems, memoria y conexiones.

## Úsalo dentro de la ley

Las frecuencias, la potencia y el cifrado dependen de tu país y de tu licencia. En las bandas de radioaficionado cifrar suele estar prohibido; para eso está la versión HAM.
No dependas de este firmware en una emergencia.

## Licencia y créditos

[AGPL-3.0](LICENSE), sin garantía: puedes usarlo, cambiarlo y compartirlo, y si distribuyes una versión modificada tienes que publicar su código con la misma licencia.

Parte del [firmware de kamilsss655](https://github.com/kamilsss655/uv-k5-firmware-custom), que se apoya en el trabajo de DualTachyon, OneOfEleven, egzumer, fagci, joaquimorg y otros. Ese código heredado conserva su licencia [Apache 2.0](LICENSES/Apache-2.0.txt). Ver [CREDITOS.md](CREDITOS.md).
