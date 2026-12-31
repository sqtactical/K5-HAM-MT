/* Pantallas del modo mensajeria. Area util: 128 x 56 pixeles, bajo la barra de estado.
 * SPDX-License-Identifier: AGPL-3.0-only */
#include <stddef.h>
#include <string.h>

#include "app/mesh_app.h"
#include "driver/eeprom.h"
#include "driver/st7565.h"
#include "external/printf/printf.h"
#include "font.h"
#include "helper/battery.h"
#include "radio.h"
#include "ui/helper.h"
#include "ui/lang.h"
#include "ui/mesh.h"

enum { ROW_H = 7, TOP = 9 };
enum { COLS = 18, CHAT_H = 9 };                 // letra grande: mensajes y editor

static const char status_marks[] = " .+!";      // por MeshStatus

static void put_pixel(int x, int y, bool on)
{
	if (x >= 0 && x < LCD_WIDTH && y >= 0 && y < 56)
		UI_DrawPixelBuffer(gFrameBuffer, x, y, on);
}

static void put_glyph(int x, int y, uint8_t c, bool big)
{
	const bool tilde = (c == 0xF1 || c == 0xD1);
	if (tilde)
		c = (c == 0xF1) ? 'n' : 'N';
	if (c < ' ' || c > '~')
		c = '?';                       // el texto llega de fuera: nunca salirse de la fuente
	if (c == ' ')
		return;
	const uint8_t *glyph = big ? gFontSmall[c - ' ' - 1] : gFont3x5[c - ' '];
	const unsigned int width = big ? 6 : 3;
	for (unsigned int i = 0; i < width; i++) {
		uint8_t bits = glyph[i];
		for (unsigned int j = 0; bits; j++, bits >>= 1)
			if (bits & 1)
				put_pixel(x + i, y + j, true);
		if (tilde && (!big || (i > 0 && i < 5)))
			put_pixel(x + i, y - (c == 'N'), true);
	}
}

static void put_char(int x, int y, uint8_t c)
{
	put_glyph(x, y, c, false);
}

static void put_text(int x, int y, const char *s)
{
	for (; *s; s++, x += 4)
		put_char(x, y, *s);
}

static void put_right(int y, const char *s)
{
	put_text(LCD_WIDTH - 1 - 4 * strlen(s), y, s);
}

static void hline(int y)
{
	for (unsigned int x = 0; x < LCD_WIDTH; x += 2)
		put_pixel(x, y, true);
}

static void invert(int x0, int y0, int x1, int y1)
{
	for (int y = y0; y <= y1; y++)
		for (int x = x0; x <= x1; x++)
			gFrameBuffer[y / 8][x] ^= 1u << (y % 8);
}

static void title_channel(void)
{
	char s[24];
	const MeshChannel *c = &gMesh.ch[gMeshUi.channel];
	sprintf(s, "%u%c%.12s", gMeshUi.channel + 1, (c->flags & MESH_CH_ENCRYPTED) ? '*' : ' ', c->name);
	put_text(1, 0, s);
	hline(6);
}

// ---------------------------------------------------------------- chat

static void draw_chat(void)
{
	char s[40];
	uint8_t nodes = 0;

	title_channel();
	gMeshUi.unread &= ~(1u << gMeshUi.channel);
	for (unsigned int i = 0; i < MESH_NODES; i++)
		nodes += gMeshNodes[i].id != 0;
	if (gMeshUi.tx_blocked)
		put_right(0, L("TX NO PERMITIDA", "TX NOT ALLOWED"));
	else if (gMeshUi.busy >= MESH_BUSY_WARN)
		put_right(0, L("CANAL OCUPADO", "CHANNEL BUSY"));
	else if (gMeshUi.unread) {
		unsigned int c = 0;
		while (!((gMeshUi.unread >> c++) & 1));
		sprintf(s, L("MENSAJE EN %u", "MESSAGE IN %u"), c);
		put_right(0, s);
	} else {
		sprintf(s, "%s %un", gMeshMenu[MESH_SET_ROLE].options[gMesh.role], nodes);
		put_right(0, s);
	}

	// de abajo arriba, empezando por el mensaje mas reciente que toque
	int     y    = TOP + 4 * CHAT_H;
	uint8_t skip = gMeshUi.scroll;
	bool    any  = false;
#ifdef ENABLE_MT
	// se desplaza por lineas: un mensaje puede ocupar mas que la pantalla
	unsigned int total = 0;
	y   += skip * CHAT_H;
	skip = 0;
#endif
#ifdef ENABLE_MT
	for (int i = gMeshMessageCount - 1; i >= 0; i--) {
#else
	for (int i = gMeshMessageCount - 1; i >= 0 && y > TOP; i--) {
#endif
		const MeshMessage *m = &gMeshMessages[i];
		char line[MESH_TEXT_MAX + 24];
		char name[MESH_NODE_NAME + 1];

		if (m->channel != gMeshUi.channel)
			continue;
		any = true;
		if (skip) {
			skip--;
			continue;
		}
		if (m->from) {
			MESHAPP_NodeName(m->from, name);
			sprintf(line, "%s%s:%s", name, m->direct ? "(priv)" : "", m->text);
		} else if (m->direct) {
			MESHAPP_NodeName(m->peer, name);
			sprintf(line, "%c>%s:%s", status_marks[m->status], name, m->text);
		} else
			sprintf(line, "%c>%s", status_marks[m->status], m->text);

		const unsigned int len  = strlen(line);
		const unsigned int rows = (len + COLS - 1) / COLS;
		y -= rows * CHAT_H;
#ifdef ENABLE_MT
		total += rows;
#endif
		for (unsigned int k = 0; k < len; k++) {
			const int yy = y + (int)(k / COLS) * CHAT_H;
#ifdef ENABLE_MT
			if (yy >= TOP && yy < TOP + 4 * CHAT_H)
#else
			if (yy >= TOP)
#endif
				put_glyph(1 + (k % COLS) * 7, yy, line[k], true);
		}
	}
#ifdef ENABLE_MT
	if (gMeshUi.scroll && gMeshUi.scroll + 4u > total) {	// mas alla del primero: vuelve al tope
		gMeshUi.scroll = total > 4 ? total - 4 : 0;
		UI_DisplayMesh();
		return;
	}
#endif
	if (!any)
		put_text(L(26, 28), 24, L("Sin mensajes aqui", "No messages here"));

	hline(45);
	put_text(1, 49, L("M:escribir *:nodos F:ajustes", "M:write *:nodes F:settings"));
}

// ---------------------------------------------------------------- editor

static void draw_popup(void)
{
	const uint8_t key = gMeshUi.key;
	const uint8_t n = strlen(gMeshKeys[key]) + 1;      // letras mas el numero
	const uint8_t w = 11 * n + 18;
	const uint8_t x0 = (LCD_WIDTH - w) / 2;

	for (unsigned int page = 3; page < 6; page++)
		memset(&gFrameBuffer[page][x0 - 2], 0, w + 4);
	UI_DrawRectangleBuffer(gFrameBuffer, x0, 24, x0 + w - 1, 46, true);

	// la tecla pulsada, a la izquierda
	put_char(x0 + 4, 32, '0' + key);
	put_char(x0 + 8, 32, ':');

	for (unsigned int i = 0; i < n; i++) {
		const int x = x0 + 14 + i * 11;
		char s[2] = { MESHAPP_KeyChar(key, i), 0 };
		const uint8_t c = s[0];
		if (c == 0xF1) s[0] = 'n';
		if (c == 0xD1) s[0] = 'N';
		UI_PrintStringSmall(s, x, 0, 4);
		if (c == 0xF1 || c == 0xD1)
			for (unsigned int k = 2; k < 6; k++)
				put_pixel(x + k, (c == 0xF1) ? 32 : 30, true);
		if (i == gMeshUi.letter)
			invert(x - 1, 29, x + 8, 40);
	}
	// tiempo que queda para fijar la letra
	for (unsigned int k = 0; k < (unsigned int)(w - 8) * gMeshUi.timer / MESH_KEY_TIMEOUT; k++) {
		put_pixel(x0 + 4 + k, 43, true);
		put_pixel(x0 + 4 + k, 44, true);
	}
}

static void draw_help(void)
{
	char s[20];
	for (unsigned int key = 1; key <= 9; key++) {
		const char *k = gMeshKeys[key];
		sprintf(s, "%u %s", key, k);
		put_text(2 + ((key - 1) % 3) * 44, 4 + ((key - 1) / 3) * 10, s);
	}
	put_text(2, 34, L("0 espacio * abc/ABC/123", "0 space  * abc/ABC/123"));
	put_text(2, 41, L("F borrar  larga:todo", "F delete  long:all"));
	put_text(2, 48, L("M enviar  larga:destino", "M send    long:recipient"));
}

static void draw_editor(void)
{
	char s[24];
	const unsigned int len = strlen(gMeshUi.text);

	if (gMeshUi.help) {
		draw_help();
		return;
	}
	const uint8_t edit = gMeshUi.edit;
	if (edit != MESH_ED_TEXT) {
		const char *const titles[] = { gMeshMenu[MESH_SET_NAME].label, L("Nombre del canal", "Channel name"), L("Frecuencia MHz", "Frequency MHz"),
#ifndef ENABLE_HAM
			L("Frase secreta", "Secret phrase")
#endif
		};
		put_text(1, 0, titles[edit - 1]);
		hline(6);
	} else
		title_channel();
	static const char kb[MESH_KB_COUNT][4] = { "abc", "ABC", "123" };
	sprintf(s, "%s %u/%u", edit == MESH_ED_FREQ ? "" : kb[gMeshUi.keyboard], len, MESHAPP_TextLimit());
	put_right(0, s);

	if (edit == MESH_ED_TEXT) {
		char name[MESH_NODE_NAME + 1];
		MESHAPP_NodeName(gMeshUi.to, name);
		sprintf(s, L("Para:%s", "To:%s"), name);
		put_text(1, TOP, s);
#ifndef ENABLE_HAM
		if (!(gMesh.ch[gMeshUi.channel].flags & MESH_CH_ENCRYPTED))
			put_right(TOP, L("SIN CIFRAR", "NOT ENCRYPTED"));
#endif
	}

	// con el cuadro de letras abierto solo cabe una linea: la que se esta escribiendo
	const bool popup = gMeshUi.key != 0xFF;
#ifdef ENABLE_MT
	const unsigned int row = gMeshUi.pos / COLS;       // tres lineas, siempre con la que se escribe
	unsigned int first = row > 2 ? (row - 2) * COLS : 0, last = len;
	if (last > first + 3 * COLS - 1)
		last = first + 3 * COLS - 1;
#else
	unsigned int first = 0, last = len;
#endif
	if (popup && gMeshUi.pos) {
		first = (gMeshUi.pos - 1) / COLS * COLS;
		if (last > first + COLS - 1)
			last = first + COLS - 1;
	}
	for (unsigned int i = first; i <= last; i++) {
		const int x = 1 + (i % COLS) * 7;
		const int y = 15 + (int)((i - first) / COLS) * 10;
		if (i < len)
			put_glyph(x, y, gMeshUi.text[i], true);
		if (i == gMeshUi.pos)
			for (unsigned int k = 0; k < 6; k++)
				put_pixel(x + k, y + 8, true);
	}

	if (popup)
		draw_popup();
	put_text(1, 49, edit == MESH_ED_TEXT ? L("M:enviar *larga:letras", "M:send *long:letters") : edit == MESH_ED_FREQ ? L("M:guardar *:punto vacio:VFO", "M:save *:dot empty:VFO")
#ifndef ENABLE_HAM
		: edit == MESH_ED_CH_KEY ? L("M:guardar  vacia:sin cifrar", "M:save  empty:not encrypted")
#endif
		: L("M:guardar *larga:letras", "M:save *long:letters"));
}

// ---------------------------------------------------------------- nodos y ajustes

static void draw_nodes(void)
{
	char s[40];
	char name[MESH_NODE_NAME + 1];
	uint8_t count = 0;
	while (count < MESH_NODES && gMeshNodes[count].id)
		count++;

	sprintf(s, L("NODOS %u/%u", "NODES %u/%u"), count, MESH_NODES);
	put_text(1, 0, s);
	hline(6);

	const uint8_t first = gMeshUi.cursor > 4 ? gMeshUi.cursor - 4 : 0;
	for (unsigned int row = 0; row < 5 && first + row <= count; row++) {
		const unsigned int i = first + row;
		const int y = TOP + row * ROW_H;
		if (i == 0)
			put_text(6, y, L("TODOS (canal)", "ALL (channel)"));
		else {
#ifdef ENABLE_MT
			static const char role[] = "CMRRRTSACLATB";     // por numero de rol de Meshtastic
#else
			static const char role[MESH_ROLE_COUNT] = { 'C', 'M', 'R' };
#endif
			const MeshNode *n = &gMeshNodes[i - 1];
			const unsigned int minutes = (gMeshTicks - n->last_seen) / 6000;
			MESHAPP_NodeName(n->id, name);
			put_text(6, y, name);
			put_char(52, y, role[n->role]);
			if (n->hops)
				sprintf(s, L("%u saltos", "%u hops"), n->hops);
			else
				sprintf(s, "%ddBm", n->rssi);
			put_text(60, y, s);
			sprintf(s, "%um", minutes);
			put_right(y, s);
		}
		if (i == gMeshUi.cursor)
			put_char(1, y, '>');
	}
	hline(45);
#ifdef ENABLE_MT
	put_text(1, 49, L("M:escribirle *:ruta F:datos", "M:write to *:route F:info"));
}

static void draw_node(void)
{
	char s[40];
	const MeshNode *n = &gMeshNodes[gMeshUi.cursor - 1];
	MESHAPP_NodeName(n->id, s);
	put_text(1, 0, s);
	sprintf(s, "!%08X", (unsigned int)n->id);
	put_right(0, s);
	hline(6);
	put_text(6, TOP, "Locator");
	MESH_LocatorText(n->locator, s);
	put_right(TOP, s[0] ? s : "--");
	put_text(6, TOP + ROW_H, L("Bateria", "Battery"));
	if (n->battery > 100)
		strcpy(s, n->battery == 101 ? L("ENCHUFADO", "POWERED") : "--");
	else
		sprintf(s, "%u%%", n->battery);
	put_right(TOP + ROW_H, s);
	put_text(6, TOP + 2 * ROW_H, L("Saltos", "Hops"));
	sprintf(s, "%u", n->hops);
	put_right(TOP + 2 * ROW_H, s);
	put_text(6, TOP + 3 * ROW_H, n->hops ? L("Senal del ultimo", "Last relay signal") : L("Senal", "Signal"));
	sprintf(s, "%ddBm", n->rssi);
	put_right(TOP + 3 * ROW_H, s);
	put_text(6, TOP + 4 * ROW_H, L("Oido hace", "Heard"));
	sprintf(s, "%um", (unsigned int)((gMeshTicks - n->last_seen) / 6000));
	put_right(TOP + 4 * ROW_H, s);
	hline(45);
	put_text(1, 49, L("EXIT:volver", "EXIT:back"));
}
#else
	put_text(1, 49, L("M:escribirle  EXIT:volver", "M:write to  EXIT:back"));
}
#endif

// Una fila de lista, si cabe en las 6 que se ven a la vez
static void list_row(uint8_t i, const char *label, const char *value)
{
	const int row = i - (gMeshUi.cursor > 5 ? gMeshUi.cursor - 5 : 0);
	if (row < 0 || row > 5)
		return;
	put_text(6, TOP - 1 + row * 6, label);
	put_right(TOP - 1 + row * 6, value);
	if (i == gMeshUi.cursor)
		put_char(1, TOP - 1 + row * 6, '>');
}

static void draw_dropdown(const MeshMenuItem *item)
{
#ifdef ENABLE_MT
	enum { X0 = 62, X1 = 124, ROWS = 9 };      // las que caben en los 56 pixeles
	const unsigned int count = item->count > ROWS ? ROWS : item->count;
	const unsigned int first = gMeshUi.option >= ROWS ? gMeshUi.option + 1 - ROWS : 0;
	const int h  = count * 6 + 1;
#else
	enum { X0 = 70, X1 = 124 };
	const int h  = item->count * 6 + 1;        // con 9 opciones ocupa justo los 56 pixeles
#endif
	const int y0 = (h > 40) ? 0 : 8;
	for (int y = y0; y <= y0 + h; y++)
		for (int x = X0 - 2; x <= X1 + 2; x++)
			put_pixel(x, y, false);
	UI_DrawRectangleBuffer(gFrameBuffer, X0, y0, X1, y0 + h, true);
#ifdef ENABLE_MT
	for (unsigned int i = 0; i < count; i++) {
		if (gMeshUi.cursor != MESH_SET_HOPS)   // ahi la cifra ya es la opcion
			put_char(X0 + 4, y0 + 2 + i * 6, '0' + (first + i + 1) % 10);
		put_text(X0 + 12, y0 + 2 + i * 6, item->options[first + i]);
	}
	invert(X0 + 2, y0 + 1 + (gMeshUi.option - first) * 6, X1 - 2, y0 + 6 + (gMeshUi.option - first) * 6);
#else
	for (unsigned int i = 0; i < item->count; i++)
		put_text(X0 + 5, y0 + 2 + i * 6, item->options[i]);
	invert(X0 + 2, y0 + 1 + gMeshUi.option * 6, X1 - 2, y0 + 6 + gMeshUi.option * 6);
#endif
}

static void draw_settings(void)
{
	const MeshSettings *s = &gMeshSettings;
	char v[20];

	put_text(1, 0, L("AJUSTES DE MALLA", "MESH SETTINGS"));
	sprintf(v, "!%08X", (unsigned int)s->node_id);
	put_right(0, v);
	hline(6);
	for (unsigned int i = 0; i < MESH_SET_COUNT; i++) {
		const MeshMenuItem *item = &gMeshMenu[i];
		const char *p = v;
		if (item->options)
#ifdef ENABLE_MT
			p = item->options[MESHAPP_Option(i)];
#else
			p = item->options[(uint8_t)(((const uint8_t *)s)[item->arg] - item->base)];
#endif
		else if (item->arg)
			p = (s->flags & item->arg) ? L("SI", "YES") : "NO";
		else if (i == MESH_SET_NAME)
			MESH_OwnName(v);
		else if (i == MESH_SET_FREQ) {
			const unsigned int f = gTxVfo->pRX->Frequency;
			sprintf(v, "%s%u.%05u", s->frequency ? "" : "VFO ", f / 100000, f % 100000);
		} else {
			unsigned int n = 0;
			for (unsigned int k = 0; k < MESH_CHANNELS; k++)
				n += gMesh.ch[k].flags & MESH_CH_ENABLED;
			sprintf(v, "%u/%u", n, MESH_CHANNELS);
		}
#ifdef ENABLE_MT
		char label[20];
		sprintf(label, "%u %s", i + 1, item->label);
		list_row(i, label, p);
#else
		list_row(i, item->label, p);
#endif
	}
	hline(45);
	put_text(1, 49, L("M:cambiar  EXIT:volver", "M:change  EXIT:back"));
	if (gMeshUi.dropdown)
		draw_dropdown(&gMeshMenu[gMeshUi.cursor]);
}

static const char *key_text(const MeshChannel *c)
{
#ifdef ENABLE_HAM
	(void)c;
	return L("ACTIVO", "ACTIVE");
#else
	return !(c->flags & MESH_CH_ENCRYPTED) ? L("SIN CIFRAR", "NOT ENCRYPTED") : c->phrase ? L("FRASE", "PHRASE") : "AES-256";
#endif
}

static void draw_channels(void)
{
	char s[20];
	put_text(1, 0, L("CANALES", "CHANNELS"));
	hline(6);
	for (unsigned int i = 0; i < MESH_CHANNELS; i++) {
		const MeshChannel *c = &gMesh.ch[i];
		sprintf(s, "%u %.12s", i + 1, c->name[0] ? c->name : L("(libre)", "(free)"));
		list_row(i, s, (c->flags & MESH_CH_ENABLED) ? key_text(c) : "--");
	}
	hline(45);
#ifdef ENABLE_MT
	put_text(1, 49, L("M:nombre *:si/no EXIT:volver", "M:name *:on/off EXIT:back"));
}
#else
	put_text(1, 49, L("M:configurar  EXIT:volver", "M:set up  EXIT:back"));
}

static void draw_channel(void)
{
	const MeshChannel *c = &gMesh.ch[gMeshUi.ch];
	char v[16];
	sprintf(v, L("CANAL %u", "CHANNEL %u"), gMeshUi.ch + 1);
	put_text(1, 0, v);
	hline(6);
	list_row(MESH_CHSET_ON, L("Activo", "Active"), (c->flags & MESH_CH_ENABLED) ? L("SI", "YES") : "NO");
	sprintf(v, "%.12s", c->name);
	list_row(MESH_CHSET_NAME, L("Nombre", "Name"), v);
#ifndef ENABLE_HAM
	list_row(MESH_CHSET_KEY, L("Cifrado", "Encryption"), key_text(c));
#endif
	hline(45);
	put_text(1, 49, L("M:cambiar  EXIT:volver", "M:change  EXIT:back"));
}

#endif

// ---------------------------------------------------------------- arranque

// 40 x 40 pixeles: 5 paginas de 40 columnas, bit 0 arriba
static const uint8_t boot_logo[5][40] = {
	{ 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0xC0, 0xC0, 0xE0, 0x78, 0x7E, 0x7E, 0xFF, 0xFF, 0x7E, 0x7E, 0x78, 0xE0, 0xC0, 0xC0, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 },
	{ 0x00, 0x00, 0x00, 0x3C, 0x7E, 0xFF, 0xFF, 0x7E, 0x7E, 0x7E, 0xE7, 0xC3, 0xC3, 0x81, 0x00, 0x00, 0x00, 0x80, 0x80, 0xC0, 0xC0, 0x80, 0x80, 0x00, 0x00, 0x00, 0x81, 0xC3, 0xC3, 0xE7, 0x7E, 0x7E, 0x7E, 0xFF, 0xFF, 0x7E, 0x3C, 0x00, 0x00, 0x00 },
	{ 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x03, 0x1B, 0x7F, 0xFF, 0xFF, 0xC3, 0xC3, 0xC3, 0xC3, 0xFF, 0xFF, 0x7F, 0x1B, 0x03, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00 },
	{ 0x00, 0x00, 0x00, 0x3C, 0x7E, 0xFF, 0xFF, 0x7E, 0x7E, 0x78, 0xE0, 0xC0, 0xC0, 0x80, 0x00, 0x00, 0x00, 0x01, 0x01, 0xFF, 0xFF, 0x01, 0x01, 0x00, 0x00, 0x00, 0x80, 0xC0, 0xC0, 0xE0, 0x78, 0x7E, 0x7E, 0xFF, 0xFF, 0x7E, 0x3C, 0x00, 0x00, 0x00 },
	{ 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x03, 0x03, 0x07, 0x1E, 0x7E, 0x7E, 0xFF, 0xFF, 0x7E, 0x7E, 0x1E, 0x07, 0x03, 0x03, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 },
};

void UI_DrawBoot(void)
{
	char s[36];

	for (unsigned int i = 0; i < 5; i++)
		memcpy(&gFrameBuffer[i][2], boot_logo[i], 40);
	UI_PrintString("K5 MESH", 50, 0, 1, 11);
#ifdef ENABLE_MT
	UI_PrintStringSmall("HAM-MT " VERSION_STRING, 44, 127, 4);
#elif defined(ENABLE_HAM)
	UI_PrintStringSmall("HAM " VERSION_STRING, 48, 127, 4);
#else
	UI_PrintStringSmall(VERSION_STRING, 48, 127, 4);
#endif

	hline(45);
	EEPROM_ReadBuffer(MESH_EEPROM_ADDR, s, sizeof(MeshSettings));
	s[16] = 0;
#ifdef ENABLE_HAM
	const uint8_t ssid = s[offsetof(MeshSettings, ssid)];
	if (ssid && ssid <= 15)
		sprintf(&s[8 + strlen(&s[8])], "-%u", ssid);
#endif
	if (s[0] == 'M' && s[1] == 'S')
		put_text(1, 49, &s[8]);                    // nombre del nodo
	sprintf(s, "%u.%02uV %u%%", gBatteryVoltageAverage / 100, gBatteryVoltageAverage % 100,
		BATTERY_VoltsToPercent(gBatteryVoltageAverage));
	put_right(49, s);
}

#ifndef ENABLE_HAM
void UI_DisplayMeshBusy(void)
{
	put_text(1, 36, L("Calculando clave...", "Calculating key..."));
	ST7565_BlitFullScreen();
}

#endif

void UI_DisplayMesh(void)
{
	memset(gFrameBuffer, 0, sizeof(gFrameBuffer));
	switch (gMeshUi.screen) {
	case MESH_SCR_CHAT:     draw_chat();     break;
	case MESH_SCR_EDIT:     draw_editor();   break;
	case MESH_SCR_NODES:    draw_nodes();    break;
	case MESH_SCR_SETTINGS: draw_settings(); break;
	case MESH_SCR_CHANNELS: draw_channels(); break;
#ifndef ENABLE_MT
	case MESH_SCR_CHANNEL:  draw_channel();  break;
#else
	case MESH_SCR_NODE:     draw_node();     break;
#endif
	}
	ST7565_BlitFullScreen();
}
