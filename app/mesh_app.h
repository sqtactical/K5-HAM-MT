/* Modo mensajeria: une el nucleo de la malla (mesh/) con la radio, el teclado y la EEPROM.
 * SPDX-License-Identifier: AGPL-3.0-only */
#ifndef APP_MESH_APP_H
#define APP_MESH_APP_H

#include <stdbool.h>
#include <stdint.h>

#include "driver/keyboard.h"
#include "mesh/mesh.h"

// Zona de contactos DTMF (0x1C00-0x1DFF), libre porque las llamadas DTMF estan desactivadas.
// La web de programacion lee y escribe exactamente este formato.
#define MESH_EEPROM_ADDR     0x1C00
#define MESH_EEPROM_CHANNELS (MESH_EEPROM_ADDR + 0x20)
#define MESH_EEPROM_VERSION  1

enum { MESH_FLAG_AUTOSTART = 1, MESH_FLAG_BEEP = 2, MESH_FLAG_FEC = 4 };

typedef enum {
	MESH_MODEM_FSK300, MESH_MODEM_FSK450, MESH_MODEM_FSK700, MESH_MODEM_FFSK1200,
	MESH_MODEM_FFSK2400, MESH_MODEM_FSK2400, MESH_MODEM_FSK4800, MESH_MODEM_FSK6300,
	MESH_MODEM_FSK150 = 255     // va antes de FSK300, que ya se guardaba como 0
} MeshModem;
// fila de la lista, de lenta a rapida
#ifdef ENABLE_MT
enum { MESH_MODEM_COUNT = 9, MESH_MODEM_FSK1200 = 8 };    // este se anadio despues: va tras FFSK1200. FSK6300 no esta
#define MESH_MODEM_ROW(modem) ((modem) == MESH_MODEM_FSK1200 ? 5 : (uint8_t)((modem) + 1) + ((uint8_t)((modem) + 1) > 4))
#define MESH_MODEM_AT(row)    ((row) == 5 ? MESH_MODEM_FSK1200 : (row) - 1 - ((row) > 5))
#else
enum { MESH_MODEM_COUNT = 9 };
#define MESH_MODEM_ROW(modem) ((uint8_t)((modem) + 1))
#endif

typedef struct {
	char     magic[2];      // "MS"
	uint8_t  version;
	uint8_t  flags;
	uint32_t node_id;
	char     name[MESH_NAME_LEN];
	uint8_t  role;
	uint8_t  hops;
	uint8_t  modem;
	uint8_t  power;         // 0 = la del VFO activo; si no, OUTPUT_POWER_* + 1
	uint32_t frequency;     // en unidades de 10 Hz; 0 = la del VFO activo
	uint32_t boot_count;    // garantiza que no se repitan identificadores de paquete
	uint8_t  ssid;          // solo HAM, 0-15; ahi name es el indicativo sin SSID
	uint8_t  padding[3];
} MeshSettings;             // 32 bytes

enum { MESHAPP_MESSAGES = 12 };

typedef struct {
	uint32_t id;            // del paquete, solo en los enviados
	uint32_t from;          // 0 = enviado por mi; en ese caso peer es el destino
	uint32_t peer;
	uint8_t  channel;
	uint8_t  status;
	uint8_t  hops;
	bool     direct;
	char     text[MESH_TEXT_MAX + 1];
} MeshMessage;

typedef enum { MESH_SCR_CHAT, MESH_SCR_EDIT, MESH_SCR_NODES, MESH_SCR_SETTINGS, MESH_SCR_CHANNELS, MESH_SCR_CHANNEL, MESH_SCR_NODE } MeshScreen;

// Que se esta escribiendo en el editor
typedef enum { MESH_ED_TEXT, MESH_ED_NAME, MESH_ED_CH_NAME, MESH_ED_FREQ, MESH_ED_CH_KEY } MeshEdit;
typedef enum { MESH_KB_LOWER, MESH_KB_UPPER, MESH_KB_NUMBER, MESH_KB_COUNT } MeshKeyboard;

enum {
	MESH_SET_CHANNELS, MESH_SET_FREQ, MESH_SET_POWER, MESH_SET_MODEM,
#ifndef ENABLE_MT
	MESH_SET_FEC,
#endif
	MESH_SET_NAME, MESH_SET_ROLE, MESH_SET_HOPS, MESH_SET_BEEP, MESH_SET_AUTO, MESH_SET_COUNT
};
enum {
	MESH_CHSET_ON, MESH_CHSET_NAME,
#ifndef ENABLE_HAM
	MESH_CHSET_KEY,
#endif
	MESH_CHSET_COUNT
};

typedef struct {
	const char *label;
	const char *const *options;         // lista desplegable, o NULL
	uint8_t count;
	uint8_t arg;                        // posicion en MeshSettings, o bit de flags si no hay lista
	uint8_t     base;                   // lo que se guarda para la primera opcion
} MeshMenuItem;

typedef struct {
	uint8_t  screen;
	uint8_t  channel;
	uint8_t  scroll;                    // mensajes que se saltan desde el ultimo (con ENABLE_MT, lineas)
	uint8_t  cursor;                    // fila en nodos y ajustes
	uint32_t to;
	char     text[MESH_TEXT_MAX + 1];
	uint8_t  pos;                       // posicion de escritura
	uint8_t  keyboard;
	uint8_t  key;                       // tecla que se esta ciclando, o 0xFF
	uint8_t  letter;                    // letra elegida dentro de esa tecla
	uint8_t  timer;                     // ticks de 10 ms hasta fijarla
	bool     help;                      // chuleta de letras a pantalla completa
	uint8_t  edit;                      // MeshEdit
	uint8_t  ch;                        // canal que se esta configurando
	bool     dropdown;                  // lista desplegable abierta sobre los ajustes
	uint8_t  option;                    // su fila
	bool     tx_blocked;                // la radio no permite transmitir aqui
	uint8_t  draft;                     // canal en el que se empezo el borrador
	uint8_t  unread;                    // canales con mensajes sin ver, un bit por canal
	uint16_t busy;                      // ticks seguidos con el canal ocupado
} MeshUi;

extern MeshUi       gMeshUi;
extern MeshSettings gMeshSettings;
extern MeshMessage  gMeshMessages[MESHAPP_MESSAGES];   // [0] es el mas antiguo
extern uint8_t      gMeshMessageCount;
extern const char *const gMeshKeys[10];
extern const MeshMenuItem gMeshMenu[MESH_SET_COUNT];

enum { MESH_BUSY_WARN = 1000, MESH_BUSY_MAX = 30000 };   // 10 s y 5 min
enum { MESH_KEY_TIMEOUT = 100, MESH_PHRASE_LEN = 32, MESH_PHRASE_ROUNDS = 2000 };

bool MESHAPP_IsActive(void);
bool MESHAPP_Urgent(void);              // llegan datos tan rapido que no se puede esperar
bool MESHAPP_AutoStart(void);
uint8_t MESHAPP_TextLimit(void);
void MESHAPP_Enter(void);
void MESHAPP_EnableRx(void);
void MESHAPP_HandleInterrupt(uint16_t bits);
void MESHAPP_TimeSlice10ms(void);
void MESHAPP_ProcessKeys(KEY_Code_t key, bool pressed, bool held);
#ifdef ENABLE_MT
uint8_t MESHAPP_Option(uint8_t i);
#endif
char MESHAPP_KeyChar(uint8_t key, uint8_t index);
void MESHAPP_NodeName(uint32_t id, char *out);         // out de MESH_NODE_NAME + 1

#endif
