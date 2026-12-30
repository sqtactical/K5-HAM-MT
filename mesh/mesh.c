/* Malla de texto para el UV-K5. Ver mesh.h.
 * SPDX-License-Identifier: AGPL-3.0-only */
#include <string.h>

#ifndef ENABLE_HAM
	#include "mesh/aes256.h"
#endif
#include "mesh/mesh.h"

// Desplazamientos dentro de la trama (la cabecera empieza en el byte 1)
enum { F_LEN = 0, F_TO = 1, F_FROM = 5, F_ID = 9, F_FLAGS = 13, F_HASH = 14, F_TRY = 15, F_RELAY = 16, F_DATA = 17 };

enum { FLAG_HOP_MASK = 7, FLAG_WANT_ACK = 8, FLAG_HAM = 16, FLAG_HOP_START_SHIFT = 5 };
// La version HAM y la normal son dos mallas separadas: cada una marca lo suyo e ignora lo de la otra.
// El modem usa ademas un sync distinto en cada una
#ifdef ENABLE_HAM
enum { NET_MARK = FLAG_HAM };
#else
enum { NET_MARK = 0 };
#endif

// Numeros de puerto de Meshtastic
enum { PORT_TEXT = 1, PORT_NODEINFO = 4, PORT_ROUTING = 5 };

// La portadora sigue unos 250 ms tras los datos: antes de eso el emisor no puede oir nada
enum { MAX_TRIES = 3, QUEUE_LEN = 6, SEEN_LEN = 32, TAIL_TICKS = 32, REPLAY_WINDOW = 32 };

#ifdef ENABLE_HAM
	#define NODEINFO_PERIOD (480u * 100u)       // con el margen al azar y la cola, siempre menos de 10 minutos
#else
	#define NODEINFO_PERIOD (15u * 60u * 100u)
#endif

typedef enum { TX_FREE, TX_READY, TX_WAIT_ACK } TxState;
typedef enum { TX_OWN, TX_ACK, TX_RELAY } TxKind;

typedef struct {
	uint8_t  state;
	uint8_t  kind;
	bool     report;      // avisar del resultado con MESH_OnStatus
	uint16_t hold;        // ticks hasta transmitir, o hasta dar por perdido el ACK
	uint8_t  frame[MESH_FRAME_MAX];
} TxSlot;

typedef struct {
	uint32_t from;
	uint32_t id;
	uint8_t  attempt;
	uint8_t  hash;        // para que un falso de otro canal no tape al autentico
} Seen;

MeshConfig gMesh;
MeshNode   gMeshNodes[MESH_NODES];
uint32_t   gMeshTicks;

static TxSlot   queue[QUEUE_LEN];     // el 0 es solo para presentarse: asi una cola llena no lo impide
static Seen     seen[SEEN_LEN];
static uint8_t  seen_next;
static uint32_t next_id;
static uint32_t rng;
static uint32_t nodeinfo_due;
static uint32_t nodeinfo_sent;

// ---------------------------------------------------------------- utilidades

static uint32_t get32(const uint8_t *p)
{
	uint32_t v;
	memcpy(&v, p, 4);
	return v;
}

static void put32(uint8_t *p, uint32_t v)
{
	memcpy(p, &v, 4);
}

// xorshift32: solo para repartir esperas, nunca para claves
static uint32_t random_below(uint32_t n)
{
	rng ^= rng << 13;
	rng ^= rng >> 17;
	rng ^= rng << 5;
	return (rng >> 8) % n;
}

static uint16_t crc16(const uint8_t *p, unsigned int len)
{
	uint16_t crc = 0xFFFF;
	while (len--) {
		crc ^= (uint16_t)(*p++ << 8);
		for (unsigned int i = 0; i < 8; i++)
			crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
	}
	return crc;
}

static void seal(uint8_t *f)
{
	const unsigned int n = f[F_LEN] + 1u;
	const uint16_t crc = crc16(f, n);
	f[n]     = crc >> 8;
	f[n + 1] = crc & 0xFF;
}

uint8_t MESH_FrameLength(uint8_t len)
{
	if (len < MESH_HEADER_LEN + 4 || len > MESH_HEADER_LEN + MESH_CONTENT_MAX)
		return 0;
	return (len + 3u + 7u) & ~7u;
}

bool MESH_FrameOk(const uint8_t *f, uint8_t len)
{
	const unsigned int body = f[F_LEN] + 1u;
	return MESH_FrameLength(f[F_LEN]) == len && len != 0 && crc16(f, body) == ((f[body] << 8) | f[body + 1]);
}

static uint32_t airtime(uint8_t bytes)
{	// preambulo y sync (20 bytes) mas el arranque y la parada del transmisor
	return (bytes + gMesh.extra + 20u) * 800u / gMesh.bps + 45u;
}

static uint32_t slot_ticks(void)
{	// lo que tarda otra radio en darse cuenta de que el canal esta ocupado
	return 20u * 800u / gMesh.bps + 20u;
}

static uint8_t channel_hash(const MeshChannel *c)
{
	uint8_t h = 0;
	for (unsigned int i = 0; i < MESH_CH_NAME_LEN && c->name[i]; i++)
		h ^= (uint8_t)c->name[i];
#ifndef ENABLE_HAM
	if (c->flags & MESH_CH_ENCRYPTED)
		for (unsigned int i = 0; i < 32; i++)
			h ^= c->key[i];
#endif
	return h;
}

#ifndef ENABLE_HAM
static void crypt(const MeshChannel *c, const uint8_t *f, uint8_t *data, uint8_t len)
{
	uint8_t iv[16];
	if (!(c->flags & MESH_CH_ENCRYPTED))
		return;
	memset(iv, 0, sizeof(iv));
	memcpy(&iv[0], &f[F_ID], 4);
	memcpy(&iv[8], &f[F_FROM], 4);
	AES256_CTR(c->key, iv, data, len);
}

// CBC-MAC con la longitud en el primer bloque. Ese bloque lleva 0xFF donde los de CTR llevan 0,
// asi que nunca coinciden aunque compartan clave
static void sign(const MeshChannel *c, const uint8_t *f, uint8_t len, uint8_t tag[MESH_TAG_LEN])
{
	uint8_t x[16], y[16];

	memcpy(&x[0], &f[F_ID], 4);
	x[4] = 0xFF;
	x[5] = f[F_FLAGS] & ~FLAG_HOP_MASK;
	x[6] = f[F_HASH];
	x[7] = len;
	memcpy(&x[8], &f[F_FROM], 4);
	memcpy(&x[12], &f[F_TO], 4);
	for (unsigned int i = 0; ; i += 16) {
		memset(y, 0, sizeof(y));
		AES256_CTR(c->key, x, y, 16);          // y = AES(x)
		if (i >= len)
			break;
		for (unsigned int j = 0; j < 16; j++)
			x[j] = y[j] ^ (i + j < len ? f[F_DATA + i + j] : 0);
	}
	memcpy(tag, y, MESH_TAG_LEN);
}

#endif

// ---------------------------------------------------------------- nodos

MeshNode *MESH_FindNode(uint32_t id)
{
	for (unsigned int i = 0; i < MESH_NODES; i++)
		if (gMeshNodes[i].id == id)
			return &gMeshNodes[i];
	return 0;
}

#ifdef ENABLE_HAM
	#define VERIFIED(n) false
#else
	#define VERIFIED(n) ((n)->signed_id != 0)
#endif

// Devuelve 0 si no cabe: quien no ha firmado nada no puede echar a quien si
static MeshNode *touch_node(uint32_t id, uint8_t hops, int16_t rssi, bool is_signed, bool *is_new)
{
	MeshNode *n = MESH_FindNode(id);
	*is_new = false;
	if (!n) {	// ocupa un hueco libre, o el del nodo que lleva mas tiempo callado
		for (unsigned int i = 0; i < MESH_NODES; i++) {
			MeshNode *m = &gMeshNodes[i];
			if (m->id == 0) {
				n = m;
				break;
			}
			if (VERIFIED(m) && (!is_signed || (n && !VERIFIED(n))))
				continue;
			if (!n || (VERIFIED(n) && !VERIFIED(m)) || m->last_seen < n->last_seen)
				n = m;
		}
		(void)is_signed;
		if (!n)
			return 0;
		*is_new = true;
		memset(n, 0, sizeof(*n));
		n->id = id;
	}
	n->last_seen = gMeshTicks;
	n->hops = hops;
	n->rssi = rssi;
	return n;
}

// ---------------------------------------------------------------- transmision

static TxSlot *alloc_slot(void)
{
	for (unsigned int i = 1; i < QUEUE_LEN; i++)
		if (queue[i].state == TX_FREE)
			return &queue[i];
	return 0;
}

static TxSlot *find_slot(TxKind kind, uint32_t from, uint32_t id, uint8_t hash)
{
	for (unsigned int i = 0; i < QUEUE_LEN; i++) {
		TxSlot *s = &queue[i];
		if (s->state != TX_FREE && s->kind == kind && s->frame[F_HASH] == hash &&
		    get32(&s->frame[F_FROM]) == from && get32(&s->frame[F_ID]) == id)
			return s;
	}
	return 0;
}

static void finish(TxSlot *s, MeshStatus status)
{
	s->state = TX_FREE;
	if (s->report)
		MESH_OnStatus(get32(&s->frame[F_ID]), status);
}

// content es el protobuf Data ya montado
static TxSlot *originate(TxKind kind, uint8_t channel, uint32_t to, const uint8_t *content, uint8_t len, bool want_ack)
{
	const MeshChannel *c = &gMesh.ch[channel];
	TxSlot *s = content[1] != PORT_NODEINFO ? alloc_slot() : queue[0].state == TX_FREE ? &queue[0] : 0;
	if (!s)
		return 0;

	memset(s, 0, sizeof(*s));
	uint8_t *f = s->frame;
	put32(&f[F_TO], to);
	put32(&f[F_FROM], gMesh.node_id);
	put32(&f[F_ID], next_id++);
	f[F_FLAGS] = gMesh.hops | (gMesh.hops << FLAG_HOP_START_SHIFT) | (want_ack ? FLAG_WANT_ACK : 0) | NET_MARK;
	f[F_HASH]  = channel_hash(c);
	f[F_RELAY] = gMesh.node_id & 0xFF;
	memcpy(&f[F_DATA], content, len);
#ifndef ENABLE_HAM
	crypt(c, f, &f[F_DATA], len);
	if (c->flags & MESH_CH_ENCRYPTED) {
		sign(c, f, len, &f[F_DATA + len]);
		len += MESH_TAG_LEN;
	}
#endif
	f[F_LEN] = MESH_HEADER_LEN + len;
	seal(f);

	s->kind  = kind;
	s->state = TX_READY;
	// el ACK sale el primero; lo demas deja un margen para no pisarlo
	s->hold  = (kind == TX_ACK) ? TAIL_TICKS : 1 + random_below(slot_ticks());
	return s;
}

uint32_t MESH_SendText(uint8_t channel, uint32_t to, const char *text)
{
	uint8_t data[MESH_CONTENT_MAX];
	const size_t len = strlen(text);

	if (channel >= MESH_CHANNELS || !(gMesh.ch[channel].flags & MESH_CH_ENABLED) || len == 0 || len > MESH_TEXT_MAX)
		return 0;
	data[0] = 0x08; data[1] = PORT_TEXT;
	data[2] = 0x12; data[3] = len;
	memcpy(&data[4], text, len);

	TxSlot *s = originate(TX_OWN, channel, to, data, 4 + len, to != MESH_BROADCAST);
	if (!s)
		return 0;
	s->report = true;
	return get32(&s->frame[F_ID]);
}

static void send_ack(uint8_t channel, uint32_t to, uint32_t id)
{
	uint8_t data[11] = { 0x08, PORT_ROUTING, 0x12, 2, 0x18, 0x00, 0x35 };
	put32(&data[7], id);
	originate(TX_ACK, channel, to, data, sizeof(data), false);
}

uint8_t MESH_OwnName(char out[MESH_NODE_NAME + 1])
{
	uint8_t n = 0;
	for (; n < MESH_NAME_LEN && gMesh.name[n]; n++)
		out[n] = gMesh.name[n];
#ifdef ENABLE_HAM
	if (gMesh.ssid) {
		out[n++] = '-';
		if (gMesh.ssid > 9)
			out[n++] = '1';
		out[n++] = '0' + gMesh.ssid % 10;
	}
#endif
	out[n] = 0;
	return n;
}

static bool send_nodeinfo(void)
{
	char    name[MESH_NODE_NAME + 1];
	uint8_t data[4 + 2 + MESH_NODE_NAME + 2];
	const unsigned int n = MESH_OwnName(name);
	data[0] = 0x08; data[1] = PORT_NODEINFO;
	data[2] = 0x12; data[3] = n + 4;
	data[4] = 0x1A; data[5] = n;               // User.short_name
	memcpy(&data[6], name, n);
	data[6 + n] = 0x38; data[7 + n] = gMesh.role;  // User.role

	// se anuncia por el primer canal activo
	for (unsigned int i = 0; i < MESH_CHANNELS; i++)
		if (gMesh.ch[i].flags & MESH_CH_ENABLED) {
			if (!originate(TX_OWN, i, MESH_BROADCAST, data, 8 + n, false))
				break;
			nodeinfo_sent = gMeshTicks;
			return true;
		}
	return false;
}

#ifdef ENABLE_HAM
void MESH_Announce(void)
{
	// una presentacion en cola llevaria el nombre anterior
	queue[0].state = TX_FREE;
	nodeinfo_due = gMeshTicks + 200;
}
#endif

static void transmit(TxSlot *s)
{
	uint8_t *f = s->frame;

	MESH_HAL_Send(f, MESH_FrameLength(f[F_LEN]));

	if (s->kind != TX_OWN) {
		s->state = TX_FREE;
		return;
	}
	// Un directo espera el ACK de ida y vuelta; un mensaje de canal, oir a alguien reenviarlo
	const uint32_t hop = 2 * airtime(MESH_FRAME_MAX) + 6 * slot_ticks();
	uint32_t trips = 1;
	if (f[F_FLAGS] & FLAG_WANT_ACK) {	// si se sabe a que distancia esta, no hace falta esperar de mas
		const MeshNode *n = MESH_FindNode(get32(&f[F_TO]));
		trips += (n && n->hops < (f[F_FLAGS] & FLAG_HOP_MASK)) ? n->hops : (f[F_FLAGS] & FLAG_HOP_MASK);
	}
	s->hold  = hop * trips + random_below(slot_ticks() * 4);
	s->state = TX_WAIT_ACK;
}

void MESH_Tick(void)
{
	gMeshTicks = MESH_HAL_Now();

	if ((int32_t)(gMeshTicks - nodeinfo_due) >= 0)
		nodeinfo_due = gMeshTicks + (send_nodeinfo() ? NODEINFO_PERIOD + random_below(NODEINFO_PERIOD / 8) : 300);

	TxSlot *ready = 0;
	for (unsigned int i = 0; i < QUEUE_LEN; i++) {
		TxSlot *s = &queue[i];
		if (s->state == TX_FREE || (s->hold && --s->hold))
			continue;
		if (s->state == TX_WAIT_ACK) {
			if (s->frame[F_TRY] + 1 >= MAX_TRIES) {
				finish(s, MESH_ST_FAIL);
				continue;
			}
			// mismo id y mismo contenido cifrado: solo cambia el intento
			s->frame[F_TRY]++;
			seal(s->frame);
			s->state = TX_READY;
		}
		if (!ready || s->kind == TX_ACK)
			ready = s;
	}
	if (!ready)
		return;
	if (MESH_HAL_Busy())
		ready->hold = slot_ticks() * (1 + random_below(4));
	else
		transmit(ready);
}

// ---------------------------------------------------------------- recepcion

typedef enum { SEEN_NEW, SEEN_RETRY, SEEN_DUP } SeenResult;

static SeenResult check_seen(uint32_t from, uint32_t id, uint8_t hash, uint8_t attempt)
{
	for (unsigned int i = 0; i < SEEN_LEN; i++) {
		Seen *e = &seen[i];
		if (e->from == from && e->id == id && e->hash == hash) {
			if (attempt <= e->attempt)
				return SEEN_DUP;
			e->attempt = attempt;
			return SEEN_RETRY;
		}
	}
	seen[seen_next] = (Seen){ from, id, attempt, hash };
	seen_next = (seen_next + 1) % SEEN_LEN;
	return SEEN_NEW;
}

static void handle_nodeinfo(MeshNode *n, const uint8_t *p, uint8_t len)
{
	const uint8_t *end = p + len;
	while (end - p >= 2) {
		const uint8_t tag = *p++;
		if ((tag & 7) == 2) {
			const uint8_t l = *p++;
			if (l > end - p)
				return;
			if (tag == 0x1A) {
				const uint8_t c = l < MESH_NODE_NAME ? l : MESH_NODE_NAME;
				memset(n->name, 0, sizeof(n->name));
				memcpy(n->name, p, c);
			}
			p += l;
		} else if (tag == 0x38) {
			if (*p < MESH_ROLE_COUNT)
				n->role = *p;
			p++;
		} else
			return;
	}
}

enum { CH_UNKNOWN = -1, CH_FORGED = -2 };

static bool readable(const uint8_t *data, uint8_t len)
{
	return data[0] == 0x08 && data[2] == 0x12 && data[3] <= len - 4 &&
		(data[1] == PORT_TEXT || data[1] == PORT_NODEINFO || data[1] == PORT_ROUTING);
}

#ifdef ENABLE_HAM
// Lo que no va en claro se trata como falso: ni se lee ni se reenvia
static int decode(const uint8_t *f, uint8_t *data, const uint8_t *len)
{
	if (!readable(&f[F_DATA], *len))
		return CH_FORGED;
	memcpy(data, &f[F_DATA], *len);
	for (unsigned int i = 0; i < MESH_CHANNELS; i++)
		if ((gMesh.ch[i].flags & MESH_CH_ENABLED) && channel_hash(&gMesh.ch[i]) == f[F_HASH])
			return i;
	return CH_UNKNOWN;
}
#else

// Devuelve el canal si se ha podido leer el contenido. CH_FORGED: es de un canal mio, pero la
// firma no cuadra. *len pasa a ser la longitud sin la firma
static int decode(const uint8_t *f, uint8_t *data, uint8_t *len)
{
	int result = CH_UNKNOWN;
	for (unsigned int i = 0; i < MESH_CHANNELS; i++) {
		const MeshChannel *c = &gMesh.ch[i];
		uint8_t n = *len;
		if (!(c->flags & MESH_CH_ENABLED) || channel_hash(c) != f[F_HASH])
			continue;
		if (c->flags & MESH_CH_ENCRYPTED) {
			uint8_t tag[MESH_TAG_LEN];
			result = CH_FORGED;
			if (n < 4 + MESH_TAG_LEN)
				continue;
			n -= MESH_TAG_LEN;
			sign(c, f, n, tag);
			if (memcmp(tag, &f[F_DATA + n], MESH_TAG_LEN) != 0)
				continue;
		}
		memcpy(data, &f[F_DATA], n);
		crypt(c, f, data, n);
		if (readable(data, n)) {
			*len = n;
			return i;
		}
	}
	return result;
}
#endif

static void relay(const uint8_t *f, int16_t rssi)
{
	TxSlot *s;
	if (gMesh.role == MESH_CLIENT_MUTE || (f[F_FLAGS] & FLAG_HOP_MASK) == 0)
		return;

	s = find_slot(TX_RELAY, get32(&f[F_FROM]), get32(&f[F_ID]), f[F_HASH]);
	if (!s)
		s = alloc_slot();
	if (!s)
		return;

	memset(s, 0, sizeof(*s));
	memcpy(s->frame, f, MESH_FRAME_MAX);
	s->frame[F_FLAGS]--;                       // un salto menos (nunca baja de 0, visto arriba)
	s->frame[F_RELAY] = gMesh.node_id & 0xFF;
	seal(s->frame);
	s->kind  = TX_RELAY;
	s->state = TX_READY;

	// El ROUTER va por delante. Entre clientes, primero los que oyen peor: estan mas lejos
	uint32_t slots = 1;
	if (gMesh.role != MESH_ROUTER)
		slots = (rssi < -110) ? 3 : (rssi < -90) ? 4 : (rssi < -70) ? 5 : 6;
	s->hold = TAIL_TICKS + slot_ticks() * slots + random_below(slot_ticks() * (slots == 1 ? 2 : 3));
}

void MESH_Receive(const uint8_t *frame, uint8_t len, int16_t rssi)
{
	uint8_t f[MESH_FRAME_MAX];
	uint8_t data[MESH_CONTENT_MAX + 1];

	if (!MESH_FrameOk(frame, len))
		return;
	memset(f, 0, sizeof(f));
	memcpy(f, frame, len);

	const uint32_t to   = get32(&f[F_TO]);
	const uint32_t from = get32(&f[F_FROM]);
	const uint32_t id   = get32(&f[F_ID]);
	const uint8_t  flags = f[F_FLAGS];
	const uint8_t  hop_start = flags >> FLAG_HOP_START_SHIFT;
	const uint8_t  hop_limit = flags & FLAG_HOP_MASK;
	TxSlot *s;

	if ((flags & FLAG_HAM) != NET_MARK || from == 0 || from == MESH_BROADCAST || hop_limit > hop_start || f[F_TRY] >= MAX_TRIES)
		return;

	if (from == gMesh.node_id) {	// alguien esta reenviando un mensaje mio
		s = find_slot(TX_OWN, from, id, f[F_HASH]);
		if (s && to == MESH_BROADCAST && f[F_TRY] <= s->frame[F_TRY] &&
		    memcmp(&f[F_DATA], &s->frame[F_DATA], s->frame[F_LEN] - MESH_HEADER_LEN) == 0)
			finish(s, MESH_ST_OK);
		return;
	}

	// Lo falso se descarta antes de anotar nada: ni se reenvia ni tapa al mensaje autentico
	uint8_t clen = f[F_LEN] - MESH_HEADER_LEN;
	const int ch = decode(f, data, &clen);
	if (ch == CH_FORGED)
		return;
#ifdef ENABLE_HAM
	const bool is_signed = false;
#else
	const bool is_signed = ch >= 0 && (gMesh.ch[ch].flags & MESH_CH_ENCRYPTED);
#endif
	MeshNode *n = MESH_FindNode(from);
#ifndef ENABLE_HAM
	bool replayed = false;
	if (is_signed && n && id <= n->signed_id) {
		const uint32_t age = n->signed_id - id;
		if (age >= REPLAY_WINDOW)
			return;                            // grabado hace tiempo y vuelto a emitir
		replayed = (n->signed_seen >> age) & 1;
	}
#endif

	const SeenResult fresh = check_seen(from, id, f[F_HASH], f[F_TRY]);
#ifndef ENABLE_HAM
	if (replayed && fresh == SEEN_NEW)
		return;                                // ya se leyo, aunque otro trafico lo haya sacado de la lista
#endif
	if (fresh == SEEN_DUP) {	// otro ya lo ha reenviado: si no soy ROUTER, me ahorro hacerlo yo
		if (gMesh.role != MESH_ROUTER && (s = find_slot(TX_RELAY, from, id, f[F_HASH])) != 0)
			s->state = TX_FREE;
		return;
	}

	bool is_new;
	const uint8_t hops = hop_start - hop_limit;
	n = touch_node(from, hops, rssi, is_signed, &is_new);
#ifndef ENABLE_HAM
	if (is_signed) {	// un nodo firmado siempre tiene sitio
		if (id > n->signed_id) {
			const uint32_t step = id - n->signed_id;
			n->signed_seen = step < REPLAY_WINDOW ? n->signed_seen << step : 0;
			n->signed_id   = id;
		}
		n->signed_seen |= 1u << (n->signed_id - id);
	}
#endif

	if (to == gMesh.node_id || to == MESH_BROADCAST) {
		if (ch >= 0) {
			const uint8_t plen = data[3];
			switch (data[1]) {
			case PORT_TEXT:
				if (fresh == SEEN_NEW && plen > 0 && plen <= MESH_TEXT_MAX) {
					data[4 + plen] = 0;
					MESH_OnText(ch, from, to != MESH_BROADCAST, hops, (const char *)&data[4]);
				}
				if (to == gMesh.node_id && (flags & FLAG_WANT_ACK))
					send_ack(ch, from, id);
				break;
			case PORT_NODEINFO:
				if (n)
					handle_nodeinfo(n, &data[4], plen);
				break;
			case PORT_ROUTING:
				if (to == gMesh.node_id && plen == 2 && clen >= 11 && data[6] == 0x35 &&
				    (s = find_slot(TX_OWN, to, get32(&data[7]), f[F_HASH])) != 0 &&
				    get32(&s->frame[F_TO]) == from)
					finish(s, MESH_ST_OK);
				break;
			}
		}
	}

	if (to != gMesh.node_id)
		relay(f, rssi);

	// Si aparece alguien nuevo, me presento pronto en vez de esperar al periodo normal
	if (is_new && gMeshTicks - nodeinfo_sent > 3000 && nodeinfo_due - gMeshTicks > 2000)
		nodeinfo_due = gMeshTicks + 300 + random_below(1500);
	MESH_OnNodesChanged();
}

// Los nodos se conservan: con ellos se detectan los mensajes repetidos
void MESH_Start(void)
{
	for (unsigned int i = 0; i < QUEUE_LEN; i++)
		if (queue[i].state != TX_FREE)
			finish(&queue[i], MESH_ST_FAIL);   // lo pendiente de la sesion anterior ya no se reintenta
	memset(seen, 0, sizeof(seen));
	seen_next = 0;
	next_id = gMesh.first_packet_id;
	rng = gMesh.seed | 1u;
	gMeshTicks    = MESH_HAL_Now();
	nodeinfo_sent = gMeshTicks - 3001;
	nodeinfo_due  = gMeshTicks + 100 + random_below(400);
}
