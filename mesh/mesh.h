/* Malla de texto para el UV-K5.
 *
 * Este nucleo no depende de la radio: todo lo que necesita del exterior son las
 * funciones MESH_HAL_* y MESH_On*, que implementa app/mesh_app.c (y el simulador
 * de tests/).
 *
 * Trama en el aire (tras preambulo y sync del modem):
 *   0       longitud L de cabecera + contenido
 *   1..16   cabecera de Meshtastic, sin cifrar:
 *             destino(4) origen(4) id(4) flags(1) hash_canal(1) intento(1) relay(1)
 *           (el byte "intento" es el next-hop de Meshtastic, que aqui no se usa)
 *   17..    contenido: protobuf Data, cifrado con AES-256-CTR si el canal lo usa
 *           En los canales cifrados, los 4 ultimos bytes son la firma: CBC-MAC con la clave del
 *           canal sobre origen, destino, id, flags, hash y contenido cifrado. No cubre lo que
 *           cambia por el camino: saltos restantes, intento y relay
 *   L+1..   CRC-16 (big-endian) de todo lo anterior, y relleno hasta multiplo de 8
 *
 * Con ENABLE_HAM no hay cifrado ni firma, y las tramas que no van en claro se descartan sin
 * reenviarlas. Las dos versiones son mallas separadas: el bit 4 de flags marca las tramas HAM, el
 * sync del modem es distinto y ninguna lee, confirma ni reenvia lo de la otra.
 *
 * SPDX-License-Identifier: AGPL-3.0-only */
#ifndef MESH_MESH_H
#define MESH_MESH_H

#include <stdbool.h>
#include <stdint.h>

#ifdef ENABLE_MT
// Protocolo de Meshtastic (mt.c). 256 bytes es lo que cabe en el FIFO de transmision del modem
typedef uint16_t mesh_len_t;
enum {
	MESH_FRAME_MAX   = 256,
	MESH_HEADER_LEN  = 16,
	MESH_TEXT_MAX    = 200,
	MESH_CHANNELS    = 7,
	MESH_NODES       = 40,
	MESH_NAME_LEN    = 8,
	MESH_NODE_NAME   = 11,
	MESH_CH_NAME_LEN = 12,
	MESH_HOPS_MAX    = 7,
	MESH_ROLES_KNOWN = 13    // los de Meshtastic; esta radio puede ser los tres primeros
};
#else
typedef uint8_t mesh_len_t;
enum {
	MESH_FRAME_MAX   = 80,   // sin contar la paridad de la FEC, que pone la plataforma
	MESH_HEADER_LEN  = 16,
	MESH_TAG_LEN     = 4,    // firma de los canales cifrados
	MESH_CONTENT_MAX = MESH_FRAME_MAX - 1 - MESH_HEADER_LEN - 2,
	MESH_TEXT_MAX    = 48,
	MESH_CHANNELS    = 7,
	MESH_NODES       = 12,
	MESH_NAME_LEN    = 8,
	MESH_NODE_NAME   = 11,   // con el SSID de la version HAM: indicativo + "-15"
	MESH_CH_NAME_LEN = 12,
	MESH_HOPS_MAX    = 7
};
#endif

#define MESH_BROADCAST 0xFFFFFFFFu

typedef enum { MESH_CLIENT, MESH_CLIENT_MUTE, MESH_ROUTER, MESH_ROLE_COUNT } MeshRole;

typedef enum {
	MESH_ST_NONE,      // mensaje recibido
	MESH_ST_SENDING,
	MESH_ST_OK,        // confirmado (directo) u oido reenviado por otro (canal)
	MESH_ST_FAIL
} MeshStatus;

enum { MESH_CH_ENABLED = 1, MESH_CH_ENCRYPTED = 2 };

typedef struct {
	char    name[MESH_CH_NAME_LEN];   // sin terminador si ocupa todo
	uint8_t flags;
	uint8_t phrase;                   // 1 si la clave sale de una frase
	uint8_t reserved[2];
	uint8_t key[32];
} MeshChannel;                         // 48 bytes, tal cual en la EEPROM

typedef struct {
	uint32_t node_id;
	char     name[MESH_NAME_LEN];
	uint8_t  role;
	uint8_t  hops;
	uint16_t bps;                      // velocidad del modem, para calcular esperas
	uint32_t first_packet_id;          // no debe repetirse nunca con el mismo node_id
	uint32_t seed;
	MeshChannel ch[MESH_CHANNELS];
	uint8_t  ssid;                     // solo HAM: 0 = sin SSID
	uint8_t  extra;                    // bytes que anade la FEC a cada trama, para calcular esperas
#ifdef ENABLE_MT
	uint32_t locator;                  // MESH_LocatorParse(); 0 = no se anuncia la posicion
#endif
} MeshConfig;

typedef struct {
	uint32_t id;                       // 0 = hueco libre
	uint32_t last_seen;                // en gMeshTicks
	char     name[MESH_NODE_NAME + 1];
	uint8_t  role;
	uint8_t  hops;
	int16_t  rssi;                     // solo valido si hops == 0
#ifdef ENABLE_MT
	uint32_t locator;                  // 0 = no se conoce
	uint8_t  battery;                  // 0-100, 101 = enchufado, 0xFF = no se conoce
	bool     unlicensed;               // se anuncia sin licencia: se ignora todo lo suyo
#else
	uint32_t signed_id;                // el mayor id visto con firma valida, contra repeticiones
	uint32_t signed_seen;              // cuales de los 32 ultimos hasta ese: bit n = signed_id - n
#endif
} MeshNode;

extern MeshConfig gMesh;
extern MeshNode   gMeshNodes[MESH_NODES];
extern uint32_t   gMeshTicks;

void     MESH_Start(void);             // con gMesh ya relleno
void     MESH_Announce(void);          // presentarse en un par de segundos (HAM)
void     MESH_Tick(void);              // cada 10 ms
void     MESH_Receive(const uint8_t *frame, mesh_len_t len, int16_t rssi);
uint32_t MESH_SendText(uint8_t channel, uint32_t to, const char *text);  // id, o 0 si no hay sitio
mesh_len_t MESH_FrameLength(uint8_t first_byte); // bytes totales de la trama, 0 si no es valida
bool     MESH_FrameOk(const uint8_t *frame, mesh_len_t len);   // longitud exacta y CRC correcto
MeshNode *MESH_FindNode(uint32_t id);
uint8_t  MESH_OwnName(char out[MESH_NODE_NAME + 1]);        // devuelve la longitud
#ifdef ENABLE_MT
uint32_t MESH_TraceRoute(uint8_t channel, uint32_t to);     // la ruta llega con MESH_OnText
uint32_t MESH_LocatorParse(const char *text);               // 6 caracteres; 0 si no es valido
void     MESH_LocatorText(uint32_t locator, char out[7]);
uint8_t  MESH_HAL_Battery(void);                            // 0-100
#endif

// Lo que debe aportar la plataforma
bool MESH_HAL_Busy(void);
uint32_t MESH_HAL_Now(void);            // reloj de 10 ms que no se para al transmitir
void MESH_HAL_Send(const uint8_t *frame, mesh_len_t len);
void MESH_OnText(uint8_t channel, uint32_t from, bool direct, uint8_t hops, const char *text);
void MESH_OnStatus(uint32_t packet_id, MeshStatus status);
void MESH_OnNodesChanged(void);

#endif
