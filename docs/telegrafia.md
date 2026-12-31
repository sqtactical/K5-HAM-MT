# Telegrafía (CW)

**Español** · [English](telegrafia.en.md)

| Menú | Opciones |
|---|---|
| `CW` | `OFF`; `PTT`: la tecla PTT, o un manipulador vertical externo; `PADDLE`: PTT para los puntos y la tecla lateral de debajo para las rayas, o un paddle externo; `PAD INV`: igual, con punto y raya cambiados |
| `CW WPM` | De 5 a 40 palabras por minuto. Con `PTT` solo fija la espera antes de volver a recibir |

Lo que se transmite depende del modo del canal (menú `Demodu`), y se ve en la pantalla principal:

- **`MCW`, con el canal en FM:** un tono de 700 Hz sobre FM. Se oye en cualquier walkie.
- **`CW`, con el canal en USB:** portadora limpia, la telegrafía de siempre. Quien reciba necesita un equipo de CW o SSB, o
  esta misma radio en USB. En este modo se escucha 700 Hz por debajo, para oír como tono una portadora en la frecuencia marcada.
  Abre el silenciador para señales débiles.

Se empieza a transmitir con la primera pulsación y se vuelve a recibir diez puntos después de la última. El paddle es yámbico
(modo B): apretando las dos a la vez alterna punto y raya. Mientras el modo está encendido, el PTT no transmite voz en la
pantalla principal; asigna `CW` a la tecla lateral inferior para apagarlo y encenderlo rápido. La superior no
sirve para eso con `PADDLE` o `PAD INV`: ahí hace de raya y pierde su función normal en esa pantalla. `TxTOut` corta también la
telegrafía: súbelo si haces transmisiones largas. Con el PTT, por encima de unas 25 palabras por minuto el primer signo
puede salir corto; ahí es mejor el paddle.

**Conexión del manipulador** (conector tipo Kenwood de dos clavijas):

| Palanca | Contacto |
|---|---|
| Punto, o manipulador vertical | PTT: base (manguito) de la clavija de 3,5 mm |
| Raya | Datos que salen de la radio: anillo de la clavija de 2,5 mm, **con una resistencia de 1 kΩ en serie** |
| Común | Masa: base (manguito) de la clavija de 2,5 mm |

- La resistencia es necesaria: fuera de los instantes en que se lee, ese contacto es una salida de la radio.
- Es la distribución habitual de este conector, pero **no está comprobada en un UV-K5**: verifícala con un polímetro antes de soldar.
- No uses clavijas mono: unen contactos entre sí. Los paddles hechos para el firmware CEC funcionan de otra manera y no sirven aquí.
- El cable de programación usa los mismos contactos: conecta uno u otro.
