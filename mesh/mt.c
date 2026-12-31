/* Protocolo de Meshtastic en modo radioaficionado (sin cifrar) para el UV-K5. Sustituye a mesh.c
 * con ENABLE_MT y ofrece las mismas funciones (mesh.h).
 *
 * Trama en el aire, la de un SX126x en GFSK con longitud variable:
 *   sync 2D 4B D4 93, longitud L (1 byte), L bytes y CRC-16.
 * Los L bytes son la cabecera de Meshtastic (16) y un protobuf Data en claro. Tras el CRC, la radio
 * anade relleno hasta multiplo de 8, que un SX126x ignora.
 *
 * Por ser una red de radioaficionados no se lee, confirma ni reenvia nada que no vaya en claro, que
 * venga de internet (via MQTT) o que sea de un nodo que se anuncia sin licencia.
 *
 * SPDX-License-Identifier: AGPL-3.0-only */
#include <string.h>

#include "mesh/mesh.h"

enum { F_LEN = 0, F_TO = 1, F_FROM = 5, F_ID = 9, F_FLAGS = 13, F_HASH = 14, F_NEXT = 15, F_RELAY = 16, F_DATA = 17 };
enum { FLAG_HOP_MASK = 7, FLAG_WANT_ACK = 8, FLAG_MQTT = 16, FLAG_HOP_START_SHIFT = 5 };
enum { LEN_MAX = MESH_FRAME_MAX - 3 };

enum {
	PORT_TEXT = 1, PORT_POSITION = 3, PORT_NODEINFO = 4, PORT_ROUTING = 5, PORT_DETECTION = 10,
	PORT_ALERT = 11, PORT_TELEMETRY = 67, PORT_TRACEROUTE = 70
};
enum { ERR_NO_CHANNEL = 6, ERR_NO_RESPONSE = 8 };

// La portadora sigue unos 250 ms tras los datos: antes de eso el emisor no puede oir nada
enum { MAX_TRIES = 3, QUEUE_LEN = 6, SEEN_LEN = 40, TAIL_TICKS = 32, ROUTE_MAX = 8, SNR_UNKNOWN = -128 };

#define NODEINFO_PERIOD (480u * 100u)       // con el margen al azar y la cola, siempre menos de 10 minutos
#define STATUS_PERIOD   (1800u * 100u)      // telemetria y posicion, por turnos: cada una, una vez por hora

typedef enum { TX_FREE, TX_READY, TX_WAIT_ACK } TxState;
typedef enum { TX_OWN, TX_ONCE, TX_RELAY } TxKind;

typedef struct {
	uint8_t  state;
	uint8_t  kind;
	uint8_t  tries;
	bool     first;       // confirmaciones: salen antes que lo demas
	uint32_t hold;        // ticks hasta transmitir, o hasta dar por perdido el ACK
	uint8_t  frame[MESH_FRAME_MAX];
} TxSlot;

typedef struct {
	uint32_t from;
	uint32_t id;
	bool     skipped;     // no se reenvio porque se lo pedian a otro nodo
} Seen;

// Un protobuf Data ya leido
typedef struct {
	const uint8_t *p;
	uint32_t request_id;
	uint8_t  port;
	uint8_t  len;
	bool     want_response;
} Data;

typedef struct {
	uint32_t id[2][ROUTE_MAX];                  // 0: ida, 1: vuelta
	int8_t   snr[2][ROUTE_MAX];
	uint8_t  ids[2], snrs[2];
} Route;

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
static uint32_t status_due;
static bool     status_turn;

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

// xorshift32: solo para repartir esperas
static uint32_t random_below(uint32_t n)
{
	rng ^= rng << 13;
	rng ^= rng >> 17;
	rng ^= rng << 5;
	return (rng >> 8) % n;
}

static uint8_t relay_byte(uint32_t node)
{
	return (node & 0xFF) ? node & 0xFF : 0xFF;
}

// El de los SX126x tal como los configura RadioLib: CCITT desde 0x1D0F e invertido, con la longitud incluida
static uint16_t crc16(const uint8_t *p, unsigned int len)
{
	uint16_t crc = 0x1D0F;
	while (len--) {
		crc ^= (uint16_t)(*p++ << 8);
		for (unsigned int i = 0; i < 8; i++)
			crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
	}
	return ~crc;
}

static void seal(uint8_t *f)
{
	const unsigned int n = f[F_LEN] + 1u;
	const uint16_t crc = crc16(f, n);
	f[n]     = crc >> 8;
	f[n + 1] = crc & 0xFF;
}

// Bytes que ocupa en el FIFO del modem una trama de longitud len, o 0 si no se admite
mesh_len_t MESH_FrameLength(uint8_t len)
{
	if (len < MESH_HEADER_LEN + 2 || len > LEN_MAX)
		return 0;
	return (len + 3u + 7u) & ~7u;
}

bool MESH_FrameOk(const uint8_t *f, mesh_len_t len)
{
	const unsigned int body = f[F_LEN] + 1u;
	const mesh_len_t   need = MESH_FrameLength(f[F_LEN]);
	return need != 0 && need == len && crc16(f, body) == ((f[body] << 8) | f[body + 1]);
}

static uint32_t airtime(unsigned int bytes)
{	// preambulo y sync (20 bytes) mas el arranque y la parada del transmisor
	return (bytes + 20u) * 800u / gMesh.bps + 45u;
}

static uint32_t slot_ticks(void)
{	// lo que tarda otra radio en darse cuenta de que el canal esta ocupado
	return 20u * 800u / gMesh.bps + 20u;
}

static uint8_t channel_hash(const MeshChannel *c)
{	// sin clave, el hash es solo el del nombre
	uint8_t h = 0;
	for (unsigned int i = 0; i < MESH_CH_NAME_LEN && c->name[i]; i++)
		h ^= (uint8_t)c->name[i];
	return h;
}

static uint8_t first_channel(void)
{
	uint8_t i = 0;
	while (i < MESH_CHANNELS - 1 && !(gMesh.ch[i].flags & MESH_CH_ENABLED))
		i++;
	return i;
}

// ---------------------------------------------------------------- protobuf

typedef struct {
	const uint8_t *p, *end;
	const uint8_t *data;                        // contenido de los campos con longitud (v bytes)
	uint32_t tag, v;
	bool     bad;
} Pb;

static uint32_t varint(Pb *b)
{
	uint32_t v = 0;
	for (unsigned int shift = 0; shift < 70; shift += 7) {
		if (b->p == b->end)
			break;
		const uint8_t c = *b->p++;
		if (shift < 32)
			v |= (uint32_t)(c & 0x7F) << shift;
		if (!(c & 0x80))
			return v;
	}
	b->bad = true;
	return 0;
}

static Pb pb(const uint8_t *p, uint32_t len)
{
	return (Pb){ .p = p, .end = p + len };
}

// Lee el campo siguiente. Falso al acabar o si esta mal formado (entonces, bad)
static bool next(Pb *b)
{
	if (b->bad || b->p == b->end)
		return false;
	b->tag = varint(b);
	const uint8_t type = b->tag & 7;
	if (type == 0) {
		b->v = varint(b);
		return !b->bad;
	}
	if (type == 2)
		b->v = varint(b);
	else if (type == 5)
		b->v = 4;
	else if (type == 1)
		b->v = 8;
	else
		b->bad = true;
	if (b->bad || b->v > (uint32_t)(b->end - b->p)) {
		b->bad = true;
		return false;
	}
	b->data = b->p;
	b->p   += b->v;
	if (type == 5)
		b->v = get32(b->data);
	return true;
}

static bool read_data(const uint8_t *p, uint8_t len, Data *d)
{
	Pb b = pb(p, len);
	memset(d, 0, sizeof(*d));
	d->p = p;
	while (next(&b)) {
		switch (b.tag) {
		case 0x08: d->port = b.v < 256 ? b.v : 0;       break;
		case 0x12: d->p = b.data; d->len = b.v;         break;
		case 0x18: d->want_response |= b.v != 0;        break;
		case 0x35: d->request_id = b.v;                 break;
		case 0x48: d->want_response |= (b.v >> 1) & 1;  break;   // bitfield
		}
	}
	// lo cifrado casi nunca se puede leer, ni empieza por el puerto
	return !b.bad && p[0] == 0x08 && d->port != 0;
}

static uint8_t write_data(uint8_t *out, uint8_t port, const uint8_t *payload, uint8_t len, bool want_response, uint32_t request_id)
{
	uint8_t *o = out;
	*o++ = 0x08; *o++ = port;
	*o++ = 0x12;
	if (len > 127)
		*o++ = len | 0x80;
	*o++ = len > 127 ? 1 : len;
	memmove(o, payload, len);
	o += len;
	if (want_response) {
		*o++ = 0x18; *o++ = 1;
	}
	if (request_id) {
		*o++ = 0x35;
		put32(o, request_id);
		o += 4;
	}
	*o++ = 0x48; *o++ = want_response << 1;     // bitfield: que nadie lo suba a MQTT
	return o - out;
}

// ---------------------------------------------------------------- texto

// La pantalla solo tiene ASCII y la enye: los acentos se quitan y lo demas sale como '?'
static void from_utf8(char *out, unsigned int size, const uint8_t *p, unsigned int len)
{
	static const char plain[] = "AAAAAAACEEEEIIIIDNOOOOOxOUUUUYPsaaaaaaaceeeeiiiidnooooo/ouuuuypy";
	unsigned int n = 0;
	for (unsigned int i = 0; i < len && n < size - 1; i++) {
		uint8_t c = p[i];
		if ((c & 0xC0) == 0x80)
			continue;                           // resto de una letra ya puesta
		if (c == 0xC3 && i + 1 < len) {
			const uint8_t k = p[i + 1] & 0x3F;
			c = (k == 0x11 || k == 0x31) ? 0xC0 + k : (uint8_t)plain[k];
		} else if (c == 0xC2 && i + 1 < len && p[i + 1] == 0xA1)
			c = '!';
		else if (c >= 0x7F)
			c = '?';
		else if (c < ' ')
			c = ' ';
		out[n++] = c;
	}
	out[n] = 0;
}

// ---------------------------------------------------------------- locator

// Un locator de 6 letras se guarda como longitud * 4320 + latitud + 1, contando en subcuadriculas
// (5' x 2,5'). 0: no hay
void MESH_LocatorText(uint32_t loc, char out[7])
{
	out[0] = 0;
	if (loc == 0 || loc > 4320u * 4320u)
		return;
	const unsigned int xy[2] = { (loc - 1) / 4320, (loc - 1) % 4320 };
	for (unsigned int i = 0; i < 2; i++) {
		out[i]     = 'A' + xy[i] / 240;
		out[i + 2] = '0' + xy[i] / 24 % 10;
		out[i + 4] = 'a' + xy[i] % 24;
	}
	out[6] = 0;
}

uint32_t MESH_LocatorParse(const char *s)
{
	unsigned int xy[2];
	if (strlen(s) != 6)
		return 0;
	for (unsigned int i = 0; i < 2; i++) {
		const unsigned int a = (s[i] | 0x20) - 'a', b = s[i + 2] - '0', c = (s[i + 4] | 0x20) - 'a';
		if (a > 17 || b > 9 || c > 23)
			return 0;
		xy[i] = a * 240 + b * 24 + c;
	}
	return xy[0] * 4320 + xy[1] + 1;
}

// de grados * 1e7: x * 3 / unit sin salirse de 32 bits
static uint32_t square(uint32_t x, uint32_t unit)
{
	return x / unit * 3 + x % unit * 3 / unit;
}

// ---------------------------------------------------------------- nodos

MeshNode *MESH_FindNode(uint32_t id)
{
	for (unsigned int i = 0; i < MESH_NODES; i++)
		if (gMeshNodes[i].id == id)
			return &gMeshNodes[i];
	return 0;
}

static MeshNode *touch_node(uint32_t id, uint8_t hops, int16_t rssi, bool *is_new)
{
	MeshNode *n = MESH_FindNode(id);
	*is_new = false;
	if (!n) {	// ocupa un hueco libre, o el del nodo que lleva mas tiempo callado
		n = &gMeshNodes[0];
		for (unsigned int i = 0; i < MESH_NODES && n->id; i++)
			if (gMeshNodes[i].id == 0 || gMeshNodes[i].last_seen < n->last_seen)
				n = &gMeshNodes[i];
		*is_new = true;
		memset(n, 0, sizeof(*n));
		n->id      = id;
		n->battery = 0xFF;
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

static TxSlot *find_slot(TxKind kind, uint32_t from, uint32_t id)
{
	for (unsigned int i = 0; i < QUEUE_LEN; i++) {
		TxSlot *s = &queue[i];
		if (s->state != TX_FREE && s->kind == kind && get32(&s->frame[F_FROM]) == from && get32(&s->frame[F_ID]) == id)
			return s;
	}
	return 0;
}

static void finish(TxSlot *s, MeshStatus status)
{
	s->state = TX_FREE;
	if (s->kind == TX_OWN)
		MESH_OnStatus(get32(&s->frame[F_ID]), status);
}

// Destino de lo siguiente que se envie. request_id: el paquete al que contesta, o 0
static struct {
	uint32_t to, request_id;
	uint8_t  channel, hops;
} dst;

static void address(uint8_t channel, uint32_t to, uint8_t hops, uint32_t request_id)
{
	dst.channel    = channel;
	dst.to         = to;
	dst.hops       = hops;
	dst.request_id = request_id;
}

// kind TX_OWN: se pide confirmacion y se reintenta. Los demas salen una sola vez
static uint32_t originate(TxKind kind, uint8_t port, const uint8_t *payload, uint8_t len)
{
	const uint32_t to = dst.to;
	const bool intro = port == PORT_NODEINFO && to == MESH_BROADCAST;
	if (len + 14u > LEN_MAX - MESH_HEADER_LEN)
		return 0;
	TxSlot *s = !intro ? alloc_slot() : queue[0].state == TX_FREE ? &queue[0] : 0;
	if (!s)
		return 0;

	memset(s, 0, sizeof(*s));
	uint8_t *f = s->frame;
	put32(&f[F_TO], to);
	put32(&f[F_FROM], gMesh.node_id);
	put32(&f[F_ID], next_id);
	f[F_FLAGS] = dst.hops | (dst.hops << FLAG_HOP_START_SHIFT) | (kind == TX_OWN ? FLAG_WANT_ACK : 0);
	f[F_HASH]  = channel_hash(&gMesh.ch[dst.channel]);
	f[F_RELAY] = relay_byte(gMesh.node_id);
	f[F_LEN]   = MESH_HEADER_LEN + write_data(&f[F_DATA], port, payload, len, port == PORT_TRACEROUTE && kind == TX_OWN, dst.request_id);
	seal(f);

	s->kind  = kind;
	s->state = TX_READY;
	// la confirmacion sale la primera; lo demas deja un margen para no pisarla
	s->first = port == PORT_ROUTING;
	s->hold  = dst.request_id ? TAIL_TICKS : 1 + random_below(slot_ticks());
	return next_id++;
}

uint32_t MESH_SendText(uint8_t channel, uint32_t to, const char *text)
{
	uint8_t data[MESH_TEXT_MAX + 20];
	unsigned int n = 0;

	if (channel >= MESH_CHANNELS || !(gMesh.ch[channel].flags & MESH_CH_ENABLED) || *text == 0)
		return 0;
	for (; *text; text++) {
		const uint8_t c = *text;
		if (n + 2 > sizeof(data))
			return 0;
		if (c >= 0x80) {	// UTF-8
			data[n++] = 0xC0 | (c >> 6);
			data[n++] = 0x80 | (c & 0x3F);
		} else
			data[n++] = c;
	}
	address(channel, to, gMesh.hops, 0);
	return originate(TX_OWN, PORT_TEXT, data, n);
}

uint32_t MESH_TraceRoute(uint8_t channel, uint32_t to)
{
	address(channel, to, gMesh.hops, 0);
	return originate(TX_OWN, PORT_TRACEROUTE, 0, 0);
}

// error 0: confirmacion
static void send_ack(uint8_t error)
{
	const uint8_t payload[2] = { 0x18, error };
	originate(TX_ONCE, PORT_ROUTING, payload, sizeof(payload));
}

uint8_t MESH_OwnName(char out[MESH_NODE_NAME + 1])
{
	uint8_t n = 0;
	for (; n < MESH_NAME_LEN && gMesh.name[n]; n++)
		out[n] = gMesh.name[n];
	if (gMesh.ssid) {
		out[n++] = '-';
		if (gMesh.ssid > 9)
			out[n++] = '1';
		out[n++] = '0' + gMesh.ssid % 10;
	}
	out[n] = 0;
	return n;
}

// "!" y las ultimas cifras del identificador
static uint8_t *put_id(uint8_t *p, uint32_t id, unsigned int digits)
{
	*p++ = '!';
	while (digits--)
		*p++ = "0123456789abcdef"[(id >> (digits * 4)) & 15];
	return p;
}

static bool send_nodeinfo(void)
{
	uint8_t  u[48], *p = u;
	char     name[MESH_NODE_NAME + 1];
	const unsigned int n = MESH_OwnName(name);
	unsigned int call = 0;

	*p++ = 0x0A; *p++ = 9;                      // id
	p = put_id(p, gMesh.node_id, 8);
	*p++ = 0x12; *p++ = n;                      // long_name: indicativo y SSID
	memcpy(p, name, n);
	p += n;
	while (call < MESH_NAME_LEN && gMesh.name[call])
		call++;
	const unsigned int s = call < 4 ? call : 4;
	*p++ = 0x1A; *p++ = s;                      // short_name: lo ultimo del indicativo
	memcpy(p, &gMesh.name[call - s], s);
	p += s;
	*p++ = 0x28; *p++ = 0xFF; *p++ = 0x01;      // hw_model: PRIVATE_HW
	*p++ = 0x30; *p++ = 1;                      // is_licensed
	*p++ = 0x38; *p++ = gMesh.role;

	if (!originate(TX_ONCE, PORT_NODEINFO, u, p - u))
		return false;
	nodeinfo_sent = gMeshTicks;
	return true;
}

static bool send_position(void)
{
	uint8_t p[15] = { 0x0D, 0, 0, 0, 0, 0x15, 0, 0, 0, 0, 0x28, 1, 0xB8, 0x01, 12 };   // puesta a mano, 12 bits de precision
	if (gMesh.locator == 0)
		return false;
	// el centro de la subcuadricula
	const uint32_t x = (gMesh.locator - 1) / 4320, y = (gMesh.locator - 1) % 4320;
	put32(&p[1], y * 416666u + y * 2 / 3 + 208333u - 900000000u);
	put32(&p[6], x * 833333u + x / 3 + 416666u - 1800000000u);
	return originate(TX_ONCE, PORT_POSITION, p, sizeof(p)) != 0;
}

static bool send_telemetry(void)
{
	uint8_t p[10] = { 0x12, 0, 0x08, MESH_HAL_Battery(), 0x28 };     // device_metrics: battery_level y uptime_seconds
	unsigned int n = 5;
	uint32_t s = gMeshTicks / 100;
	for (; s > 127 && n < 9; s >>= 7)
		p[n++] = s | 0x80;
	p[n++] = s & 0x7F;
	p[1] = n - 2;
	return originate(TX_ONCE, PORT_TELEMETRY, p, n) != 0;
}

void MESH_Announce(void)
{
	// una presentacion en cola llevaria el nombre anterior
	queue[0].state = TX_FREE;
	nodeinfo_due = gMeshTicks + 200;
}

static uint32_t ack_timeout(const uint8_t *f)
{	// ida y vuelta; si se sabe a que distancia esta, no hace falta esperar de mas
	const uint32_t to = get32(&f[F_TO]);
	uint32_t trips = 1;
	if (to != MESH_BROADCAST) {
		const MeshNode *n = MESH_FindNode(to);
		trips += (n && n->hops < (f[F_FLAGS] & FLAG_HOP_MASK)) ? n->hops : (f[F_FLAGS] & FLAG_HOP_MASK);
	}
	return (airtime(f[F_LEN]) + airtime(40) + 10 * slot_ticks()) * trips + random_below(slot_ticks() * 4);
}

static void transmit(TxSlot *s)
{
	MESH_HAL_Send(s->frame, MESH_FrameLength(s->frame[F_LEN]));
	if (s->kind != TX_OWN) {
		s->state = TX_FREE;
		return;
	}
	s->tries++;
	s->hold  = ack_timeout(s->frame);
	s->state = TX_WAIT_ACK;
}

void MESH_Tick(void)
{
	gMeshTicks = MESH_HAL_Now();

	address(first_channel(), MESH_BROADCAST, gMesh.hops, 0);
	if ((int32_t)(gMeshTicks - nodeinfo_due) >= 0)
		nodeinfo_due = gMeshTicks + (send_nodeinfo() ? NODEINFO_PERIOD + random_below(NODEINFO_PERIOD / 8) : 300);
	if ((int32_t)(gMeshTicks - status_due) >= 0) {
		status_turn = !status_turn;
		(status_turn ? send_position : send_telemetry)();
		status_due = gMeshTicks + STATUS_PERIOD + random_below(STATUS_PERIOD / 8);
	}

	TxSlot *ready = 0;
	for (unsigned int i = 0; i < QUEUE_LEN; i++) {
		TxSlot *s = &queue[i];
		if (s->state == TX_FREE || (s->hold && --s->hold))
			continue;
		if (s->state == TX_WAIT_ACK) {
			if (s->tries >= MAX_TRIES) {
				finish(s, MESH_ST_FAIL);
				continue;
			}
			s->state = TX_READY;                // la misma trama: asi se reconoce como un reintento
		}
		if (!ready || s->first)
			ready = s;
	}
	if (!ready)
		return;
	if (MESH_HAL_Busy())
		ready->hold = slot_ticks() * (1 + random_below(4));
	else
		transmit(ready);
}

// ---------------------------------------------------------------- traceroute

static void read_route(const Data *d, Route *r)
{
	Pb b = pb(d->p, d->len);
	memset(r, 0, sizeof(*r));
	while (next(&b)) {
		const unsigned int field = (b.tag >> 3) - 1, dir = field >> 1;
		if ((b.tag & 7) != 2 || field > 3)
			continue;
		Pb k = pb(b.data, b.v);
		if (field & 1) {
			while (k.p < k.end && r->snrs[dir] < ROUTE_MAX)
				r->snr[dir][r->snrs[dir]++] = varint(&k);
		} else
			for (; k.end - k.p >= 4 && r->ids[dir] < ROUTE_MAX; k.p += 4)
				r->id[dir][r->ids[dir]++] = get32(k.p);
	}
}

static uint8_t write_route(uint8_t *out, const Route *r)
{
	uint8_t *o = out;
	for (unsigned int dir = 0; dir < 2; dir++) {
		if (r->ids[dir]) {
			*o++ = 0x0A + dir * 16;
			*o++ = r->ids[dir] * 4;
			memcpy(o, r->id[dir], r->ids[dir] * 4);
			o += r->ids[dir] * 4;
		}
		if (r->snrs[dir]) {
			uint8_t *len = o + 1;
			*o = 0x12 + dir * 16;
			o += 2;
			for (unsigned int i = 0; i < r->snrs[dir]; i++) {
				const int8_t v = r->snr[dir][i];
				*o++ = v & (v < 0 ? 0xFF : 0x7F);
				if (v < 0) {	// un int32 negativo ocupa 10 bytes
					o[-1] |= 0x80;
					memset(o, 0xFF, 8);
					o[8] = 1;
					o   += 9;
				}
			}
			*len = o - len - 1;
		}
	}
	return o - out;
}

// Anota en la ruta los saltos dados y, si no es para mi, tambien mi nodo. El BK4819 no mide el SNR
static void update_route(uint8_t *f, const Data *d, uint8_t hops, Route *r)
{
	const unsigned int dir = d->request_id != 0;
	uint8_t payload[2 * (2 + 4 * ROUTE_MAX) + 2 * (2 + 10 * ROUTE_MAX)];

	read_route(d, r);
	while (r->ids[dir] < hops && r->ids[dir] < ROUTE_MAX)
		r->id[dir][r->ids[dir]++] = MESH_BROADCAST;     // nodo que no se ha anotado
	while (r->snrs[dir] <= r->ids[dir] && r->snrs[dir] < ROUTE_MAX)
		r->snr[dir][r->snrs[dir]++] = SNR_UNKNOWN;
	if (get32(&f[F_TO]) == gMesh.node_id)
		return;
	if (r->ids[dir] < ROUTE_MAX)
		r->id[dir][r->ids[dir]++] = gMesh.node_id;
	const uint8_t n = write_route(payload, r);
	if (n + 12 <= LEN_MAX - MESH_HEADER_LEN)            // si no cabe, sigue como venia
		f[F_LEN] = MESH_HEADER_LEN + write_data(&f[F_DATA], PORT_TRACEROUTE, payload, n, d->want_response, d->request_id);
}

static void add_name(char *out, uint32_t id)
{
	char name[MESH_NODE_NAME + 2] = "?";
	const MeshNode *n = MESH_FindNode(id);
	if (id == gMesh.node_id)
		MESH_OwnName(name);
	else if (n && n->name[0])
		strcpy(name, n->name);
	else if (id != MESH_BROADCAST)
		*put_id((uint8_t *)name, id, 4) = 0;
	if (strlen(out) + strlen(name) + 2 <= MESH_TEXT_MAX) {
		strcat(out, name);
		strcat(out, ">");
	}
}

static void show_route(uint8_t channel, uint32_t from, uint8_t hops, const Route *r)
{
	static char text[MESH_TEXT_MAX + 1];
	const uint32_t ends[3] = { gMesh.node_id, from, gMesh.node_id };
	text[0] = 0;
	for (unsigned int dir = 0; dir < 2; dir++) {
		add_name(text, ends[dir]);
		for (unsigned int i = 0; i < r->ids[dir]; i++)
			add_name(text, r->id[dir][i]);
	}
	add_name(text, ends[2]);
	text[strlen(text) - 1] = 0;
	MESH_OnText(channel, from, true, hops, text);
}

// ---------------------------------------------------------------- recepcion

static Seen *check_seen(uint32_t from, uint32_t id, bool *is_new)
{
	*is_new = false;
	for (unsigned int i = 0; i < SEEN_LEN; i++)
		if (seen[i].from == from && seen[i].id == id)
			return &seen[i];
	Seen *e = &seen[seen_next];
	*e = (Seen){ from, id, false };
	seen_next = (seen_next + 1) % SEEN_LEN;
	*is_new = true;
	return e;
}

static void read_node(MeshNode *n, const Data *d)
{
	Pb b = pb(d->p, d->len);
	if (d->port == PORT_NODEINFO) {
		n->unlicensed = true;
		n->name[0]    = 0;
		n->role       = MESH_CLIENT;
		while (next(&b)) {
			if ((b.tag == 0x12 || (b.tag == 0x1A && !n->name[0])) && b.v)       // long_name, o short_name
				from_utf8(n->name, sizeof(n->name), b.data, b.v);
			else if (b.tag == 0x30)
				n->unlicensed = b.v == 0;
			else if (b.tag == 0x38)
				n->role = b.v < MESH_ROLES_KNOWN ? b.v : MESH_CLIENT;
		}
	} else if (d->port == PORT_POSITION) {
		uint32_t lat = 0, lon = 0;
		while (next(&b)) {
			if (b.tag == 0x0D)
				lat = b.v;
			else if (b.tag == 0x15)
				lon = b.v;
		}
		lat += 900000000u;
		lon += 1800000000u;
		if ((lat != 900000000u || lon != 1800000000u) && lat < 1800000000u && lon < 3600000000u)
			n->locator = square(lon, 2500000) * 4320 + square(lat, 1250000) + 1;
	} else if (d->port == PORT_TELEMETRY) {
		while (next(&b))
			if (b.tag == 0x12) {
				Pb m = pb(b.data, b.v);
				while (next(&m))
					if (m.tag == 0x08)
						n->battery = m.v < 101 ? m.v : 101;
			}
	}
}

static void relay(uint8_t *f, int16_t rssi, const Data *d, uint8_t hops)
{
	const uint8_t left = f[F_FLAGS] & FLAG_HOP_MASK;
	if (gMesh.role == MESH_CLIENT_MUTE || left == 0)
		return;
	TxSlot *s = alloc_slot();
	if (!s)
		return;

	if (d->port == PORT_TRACEROUTE) {
		Route r;
		update_route(f, d, hops, &r);
	}
	memset(s, 0, sizeof(*s));
	memcpy(s->frame, f, f[F_LEN] + 1u);
	s->frame[F_FLAGS]--;                       // un salto menos (nunca baja de 0, visto arriba)
	s->frame[F_NEXT]  = 0;
	s->frame[F_RELAY] = relay_byte(gMesh.node_id);
	seal(s->frame);
	s->kind  = TX_RELAY;
	s->state = TX_READY;

	// El ROUTER va por delante. Entre clientes, primero los que oyen peor: estan mas lejos
	uint32_t slots = 1;
	if (gMesh.role != MESH_ROUTER)
		slots = (rssi < -110) ? 3 : (rssi < -90) ? 4 : (rssi < -70) ? 5 : 6;
	s->hold = TAIL_TICKS + slot_ticks() * slots + random_below(slot_ticks() * (slots == 1 ? 2 : 3));
}

// Algo dirigido a mi o a todos, en un canal mio. again: ya se leyo, pero el emisor lo repite porque no
// le ha llegado la respuesta
static void handle(const uint8_t *f, const Data *d, uint8_t ch, uint8_t hops, bool again)
{
	const uint32_t to = get32(&f[F_TO]), from = get32(&f[F_FROM]), id = get32(&f[F_ID]);
	const bool mine = to == gMesh.node_id;
	const bool ask  = mine && d->want_response;
	// saltos para que la respuesta llegue, con alguno de margen
	const uint8_t back = hops + 2 < gMesh.hops ? hops + 2 : hops > gMesh.hops ? hops : gMesh.hops;
	bool replied = false;
	address(ch, from, back, id);

	if (mine && d->request_id) {
		bool nak = false;
		if (d->port == PORT_ROUTING) {
			Pb b = pb(d->p, d->len);
			while (next(&b))
				nak |= b.tag == 0x18 && b.v != 0;
		}
		TxSlot *s = find_slot(TX_OWN, to, d->request_id);
		if (s && (nak || get32(&s->frame[F_TO]) == from))
			finish(s, nak ? MESH_ST_FAIL : MESH_ST_OK);
	}

	switch (d->port) {
	case PORT_TEXT:
	case PORT_DETECTION:
	case PORT_ALERT:
		if (!again && d->len) {
			static char text[MESH_TEXT_MAX + 1];
			from_utf8(text, sizeof(text), d->p, d->len);
			MESH_OnText(ch, from, mine, hops, text);
		}
		break;
	case PORT_NODEINFO:
		if (d->want_response && gMeshTicks - nodeinfo_sent > 6000) {
			if (ask)
				replied = send_nodeinfo();
			else if (!again)                    // lo piden a todos: cada uno a su tiempo
				nodeinfo_due = gMeshTicks + 100 + random_below(1500);
		}
		break;
	case PORT_POSITION:
		replied = ask && send_position();
		break;
	case PORT_TELEMETRY:
		replied = ask && send_telemetry();
		break;
	case PORT_TRACEROUTE:
		if (mine) {
			static uint8_t payload[2 * (2 + 4 * ROUTE_MAX) + 2 * (2 + 10 * ROUTE_MAX)];
			Route r;
			update_route((uint8_t *)f, d, hops, &r);
			if (d->request_id) {
				if (!again)
					show_route(ch, from, hops, &r);
			} else {
				const uint8_t n = write_route(payload, &r);
				replied = originate(TX_ONCE, PORT_TRACEROUTE, payload, n) != 0;
			}
		}
		break;
	case PORT_ROUTING:
		break;
	default:
		if (ask) {
			send_ack(ERR_NO_RESPONSE);
			replied = true;
		}
	}

	if (!mine || replied)
		return;
	if (!(f[F_FLAGS] & FLAG_WANT_ACK) || d->request_id) {
		// solo hasta el vecino que me lo ha pasado, para que no insista
		if (f[F_NEXT] == 0 && (hops || !(f[F_FLAGS] & FLAG_WANT_ACK)))
			return;
		dst.hops = 0;
	}
	send_ack(0);
}

void MESH_Receive(const uint8_t *frame, mesh_len_t len, int16_t rssi)
{
	static uint8_t f[MESH_FRAME_MAX];
	Data d;

	if (!MESH_FrameOk(frame, len))
		return;
	memcpy(f, frame, len);

	const uint32_t to   = get32(&f[F_TO]);
	const uint32_t from = get32(&f[F_FROM]);
	const uint32_t id   = get32(&f[F_ID]);
	const uint8_t  flags = f[F_FLAGS];
	const uint8_t  hop_start = flags >> FLAG_HOP_START_SHIFT;
	const uint8_t  hop_limit = flags & FLAG_HOP_MASK;
	const uint8_t  hops = hop_start - hop_limit;
	TxSlot *s;

	if ((flags & FLAG_MQTT) || from == 0 || from == MESH_BROADCAST || id == 0 || hop_limit > hop_start)
		return;

	if (from == gMesh.node_id) {	// alguien esta reenviando un mensaje mio
		s = find_slot(TX_OWN, from, id);
		if (s && s->tries) {
			if (to == MESH_BROADCAST)
				finish(s, MESH_ST_OK);
			else if (s->tries < MAX_TRIES) {	// va de camino: no se repite, pero falta que conteste el destinatario
				s->tries = MAX_TRIES;
				s->state = TX_WAIT_ACK;
				s->hold  = 2 * ack_timeout(f);
			}
		}
		return;
	}

	if (!read_data(&f[F_DATA], f[F_LEN] - MESH_HEADER_LEN, &d))
		return;                                // cifrado, o no es un mensaje

	bool is_new, is_node_new;
	MeshNode *n = MESH_FindNode(from);
	if (n && n->unlicensed && d.port != PORT_NODEINFO)
		return;
	Seen *e = check_seen(from, id, &is_new);
	n = touch_node(from, hops, rssi, &is_node_new);
	if (is_new)
		read_node(n, &d);
	MESH_OnNodesChanged();
	if (n->unlicensed)
		return;

	int ch = -1;
	for (unsigned int i = 0; i < MESH_CHANNELS && ch < 0; i++)
		if ((gMesh.ch[i].flags & MESH_CH_ENABLED) && channel_hash(&gMesh.ch[i]) == f[F_HASH])
			ch = i;

	const bool for_me = f[F_NEXT] == 0 || f[F_NEXT] == relay_byte(gMesh.node_id);    // si me toca reenviarlo
	if (!is_new) {
		if ((s = find_slot(TX_RELAY, from, id)) != 0) {
			if (hop_limit > (s->frame[F_FLAGS] & FLAG_HOP_MASK) + 1u) {	// esta copia llega mas lejos que la mia
				s->frame[F_FLAGS] = flags - 1;
				seal(s->frame);
			} else if (hops && gMesh.role != MESH_ROUTER)
				s->state = TX_FREE;            // otro ya lo ha reenviado
			return;
		}
		// quien lo escribio lo repite, o quien lo encaminaba por otro nodo desiste y lo lanza a todos
		if (hops && !(e->skipped && f[F_NEXT] == 0))
			return;
		if (to == MESH_BROADCAST && gMesh.role == MESH_CLIENT_MUTE)
			return;
	}
	e->skipped = !for_me;

	if (to == gMesh.node_id && ch < 0) {
		if (flags & FLAG_WANT_ACK) {
			address(first_channel(), from, gMesh.hops, id);
			send_ack(ERR_NO_CHANNEL);
		}
	} else if (to == gMesh.node_id || (to == MESH_BROADCAST && is_new && ch >= 0))
		handle(f, &d, ch, hops, !is_new);

	if (to != gMesh.node_id && for_me)
		relay(f, rssi, &d, hops);

	// Si aparece alguien nuevo, me presento pronto en vez de esperar al periodo normal
	if (is_node_new && gMeshTicks - nodeinfo_sent > 3000 && nodeinfo_due - gMeshTicks > 2000)
		nodeinfo_due = gMeshTicks + 300 + random_below(1500);
}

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
	nodeinfo_sent = gMeshTicks - 6001;
	nodeinfo_due  = gMeshTicks + 100 + random_below(400);
	status_due    = gMeshTicks + 6000 + random_below(3000);
	status_turn   = false;
}
