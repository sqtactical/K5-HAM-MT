/* Funciones de la version para radioaficionados: indicativo, telegrafia y analizador de banda.
 * La forma de medir la senal procede del analizador de fagci.
 * SPDX-License-Identifier: AGPL-3.0-only */
#include <string.h>

#include "app/chFrScanner.h"
#include "app/dtmf.h"
#ifdef ENABLE_FMRADIO
	#include "app/fm.h"
#endif
#include "app/ham.h"
#include "audio.h"
#include "bsp/dp32g030/gpio.h"
#include "bsp/dp32g030/portcon.h"
#include "driver/bk4819.h"
#include "driver/gpio.h"
#include "driver/keyboard.h"
#include "driver/st7565.h"
#include "driver/systick.h"
#include "external/printf/printf.h"
#include "functions.h"
#include "misc.h"
#include "radio.h"
#include "settings.h"
#include "ui/helper.h"
#include "ui/inputbox.h"
#include "ui/ui.h"

// ---------------------------------------------------------------- indicativo

bool HAM_ParseCall(const char *s, char call[8], uint8_t *ssid)
{
	char         base[8] = { 0 };
	unsigned int n = 0, number = 0;
	uint8_t      seen = 0;                 // 1 letra, 2 cifra

	for (; *s && *s != '-'; s++) {
		char c = *s;
		if (c >= 'a' && c <= 'z')
			c -= 0x20;
		if (c >= 'A' && c <= 'Z')
			seen |= 1;
		else if (c >= '0' && c <= '9')
			seen |= 2;
		else if (c != '/')
			return false;
		if (n == sizeof(base))
			return false;
		base[n++] = c;
	}
	if (n < 3 || seen != 3)
		return false;
	if (*s) {
		if (*++s == 0)
			return false;
		for (; *s; s++) {
			if (*s < '0' || *s > '9')
				return false;
			number = number * 10 + (*s - '0');
			if (number > 15)
				return false;
		}
	}
	memcpy(call, base, sizeof(base));
	*ssid = number;
	return true;
}

// ---------------------------------------------------------------- telegrafia

// Sin nada conectado, el PTT da los puntos y la tecla lateral de debajo, las rayas. Un paddle externo
// lleva la palanca de puntos (o un manipulador vertical) en el contacto del PTT y la de rayas en el de
// datos que salen de la radio (UART TX, PA7). Este solo se lee como entrada un instante
// cada vez; board.c le deja puesta la resistencia a positivo.
enum { DIT = 1, DAH = 2, PIN_DAH = 7, TONE_700HZ = 7227 };

bool        gCwKeying;                     // autoriza a RADIO_PrepareTX a transmitir en USB
static bool paused;

bool HAM_CwOn(void)
{
	return gEeprom.CW_MODE != CW_MODE_OFF && !paused;
}

void HAM_CwSet(uint8_t mode)
{
	gEeprom.CW_MODE      = mode;
	paused               = false;
	gFlagReconfigureVfos = true;           // en USB se recibe 700 Hz por debajo
}

void HAM_CwToggle(void)
{
	const bool pause = HAM_CwOn();
	HAM_CwSet(gEeprom.CW_MODE == CW_MODE_OFF ? CW_MODE_PTT : gEeprom.CW_MODE);
	paused         = pause;
	gUpdateDisplay = true;
}

static unsigned int contacts(void)
{
	unsigned int c = GPIO_CheckBit(&GPIOC->DATA, GPIOC_PIN_PTT) ? 0 : DIT;

	if (gEeprom.CW_MODE != CW_MODE_PTT) {
		PORTCON_PORTA_SEL0 &= ~PORTCON_PORTA_SEL0_A7_MASK;
		// con todas las filas del teclado en alto, en esta columna solo queda KEY_SIDE1
		GPIO_SetBit(&GPIOA->DATA, GPIOA_PIN_KEYBOARD_6);
		SYSTICK_DelayUs(10);
		if (!GPIO_CheckBit(&GPIOA->DATA, PIN_DAH) || !GPIO_CheckBit(&GPIOA->DATA, GPIOA_PIN_KEYBOARD_0))
			c |= DAH;
		GPIO_ClearBit(&GPIOA->DATA, GPIOA_PIN_KEYBOARD_6);
		PORTCON_PORTA_SEL0 |= PORTCON_PORTA_SEL0_A7_BITS_UART1_TX;
		if (gEeprom.CW_MODE == CW_MODE_PADDLE_REV && (c == DIT || c == DAH))
			c ^= DIT | DAH;
	}
	return c;
}

// Espera y devuelve los contactos que se hayan cerrado mientras tanto
static unsigned int wait(unsigned int ms)
{
	unsigned int seen = 0;
	while (ms--) {
		SYSTICK_DelayUs(985);
		seen |= contacts();
	}
	return seen;
}

static void key_carrier(bool on, bool carrier)
{
	if (on) {
		if (carrier)
			BK4819_ToggleGpioOut(BK4819_GPIO1_PIN29_PA_ENABLE, true);
		BK4819_ExitTxMute();
	}
	if (carrier)
		for (unsigned int i = 1; i <= 4; i++) {	// subida y bajada graduales, contra los chasquidos
			BK4819_SetupPowerAmplifier((gCurrentVfo->TXP_CalculatedSetting * (on ? i : 4 - i)) >> 2, gCurrentVfo->pTX->Frequency);
			SYSTICK_DelayUs(1000);
		}
	if (!on) {
		BK4819_EnterTxMute();
		if (carrier)
			BK4819_ToggleGpioOut(BK4819_GPIO1_PIN29_PA_ENABLE, false);
	}
}

// Cada 10 ms. Si se pulsa el manipulador, transmite hasta un rato despues del ultimo signo.
// Devuelve true si el PTT es suyo
bool HAM_CwPoll(void)
{
	static bool blocked;                   // no volver a empezar hasta que se suelte

	if (!HAM_CwOn() || gScreenToDisplay != DISPLAY_MAIN || gPttIsPressed || gSerialConfigCountDown_500ms > 0 ||
	    gScanStateDir != SCAN_OFF || gDTMF_InputMode)
		return false;

	unsigned int next = contacts();
	if (!next) {
		blocked = false;
		return false;
	}
	if (blocked)
		return true;

	gInputBoxIndex = 0;
	gCwKeying      = true;
	RADIO_PrepareTX();
	gCwKeying      = false;
	blocked        = true;
	if (gCurrentFunction != FUNCTION_TRANSMIT)
		return true;                       // no se permite transmitir aqui: ya se avisa en pantalla

	const bool         carrier   = gCurrentVfo->Modulation == MODULATION_USB;
	const uint16_t     deviation = BK4819_ReadRegister(BK4819_REG_40);
	const unsigned int dot       = 1200 / gEeprom.CW_WPM;
	unsigned int       last      = next == DAH ? DIT : DAH;
	const unsigned int ramp      = carrier ? 4 : 0;       // ms de key_carrier
	unsigned int       idle      = 0;
	unsigned int       extra     = dot / 2;   // el primer signo pierde lo que tarda en arrancar el transmisor

	BK4819_EnterTxMute();
	BK4819_SetAF(BK4819_AF_BEEP);
	BK4819_WriteRegister(BK4819_REG_70, BK4819_REG_70_ENABLE_TONE1 | (66u << BK4819_REG_70_SHIFT_TONE1_TUNING_GAIN));
	BK4819_EnableTXLink();
	BK4819_WriteRegister(BK4819_REG_71, TONE_700HZ);
	if (carrier) {	// el tono solo se oye en el altavoz: al aire va la portadora limpia
		BK4819_WriteRegister(BK4819_REG_40, 0);
		BK4819_ExitSubAu();
		BK4819_SetupPowerAmplifier(0, 0);
		BK4819_ToggleGpioOut(BK4819_GPIO1_PIN29_PA_ENABLE, false);
	}
	AUDIO_AudioPathOn();
	gEnableSpeaker = true;
	next |= wait(gEeprom.CW_MODE == CW_MODE_PTT ? 20 : 100);  // da tiempo a que abra el silenciador del otro

	while (idle < 10 * dot && !gTxTimeoutReached) {
		const unsigned int c = contacts() | next;
		next = 0;
		if (!c) {
			next = wait(1);
			idle++;
			continue;
		}
		idle = 0;
		key_carrier(true, carrier);
		if (gEeprom.CW_MODE == CW_MODE_PTT) {
			wait(5);                       // rebotes del contacto
			while (contacts() && !gTxTimeoutReached)
				wait(1);
			wait(extra);
			extra = 0;
			key_carrier(false, carrier);
			wait(5);
		} else {	// yambico B: las dos palancas alternan, y la contraria se recuerda
			last = c == (DIT | DAH) ? c - last : c;
			next = wait((last == DAH ? 3 * dot : dot) - ramp) & ~last;
			key_carrier(false, carrier);
			wait(dot - ramp);
		}
	}

	blocked           = gTxTimeoutReached;
	gTxTimeoutReached = false;
	BK4819_SetAF(BK4819_AF_MUTE);
	BK4819_WriteRegister(BK4819_REG_70, 0);
	BK4819_WriteRegister(BK4819_REG_40, deviation);
	RADIO_SetupRegisters(false);
	FUNCTION_Select(FUNCTION_FOREGROUND);
	if (gMonitor)
		gFlagReconfigureVfos = true;       // seguir con el silenciador abierto
	gUpdateDisplay = true;
	return true;
}

static void quiet(void)
{
#ifdef ENABLE_FMRADIO
	if (gFmRadioMode)
		FM_TurnOff();
#endif
	gMonitor = false;
}

// ---------------------------------------------------------------- analizador de banda

enum { POINTS = 64, SCOPE_TOP = 10, SCOPE_BOTTOM = 45 };

static uint16_t measure(uint32_t f)
{
	BK4819_SetFrequency(f + gEeprom.RX_OFFSET);
	const uint16_t reg = BK4819_ReadRegister(BK4819_REG_30);
	BK4819_WriteRegister(BK4819_REG_30, 0);
	BK4819_WriteRegister(BK4819_REG_30, reg);
	// el nivel no vale hasta que el receptor se asienta
	for (unsigned int i = 0; i < 50 && (BK4819_ReadRegister(BK4819_REG_63) & 0xFF) == 0xFF; i++)
		SYSTICK_DelayUs(100);
	return BK4819_GetRSSI();
}

void HAM_Scope(void)
{
	static const uint16_t steps[] = { 625, 1250, 2500, 10000 };
	static uint8_t step_index = 1;
	uint16_t   level[POINTS];
	uint32_t   center = gTxVfo->pRX->Frequency;
	uint32_t   peak_f = center;
	KEY_Code_t last   = KEY_5;             // la que lo ha abierto puede seguir pulsada
	KEY_Code_t key    = KEY_INVALID;

	quiet();
	FUNCTION_Select(FUNCTION_FOREGROUND);
	AUDIO_AudioPathOff();
	gEnableSpeaker = false;
	BK4819_SetAF(BK4819_AF_MUTE);
	BK4819_WriteRegister(BK4819_REG_3F, 0);
	BK4819_ToggleGpioOut(BK4819_GPIO6_PIN2_GREEN, false);

	while (key != KEY_EXIT && key != KEY_PTT && key != KEY_MENU) {
		const unsigned int step  = steps[step_index];
		const uint32_t     start = center - POINTS / 2 * step;
		unsigned int peak = 0;
		uint16_t     low  = 0xFFFF;

		BK4819_SetFilterBandwidth(step < 2500 ? BK4819_FILTER_BW_NARROW : BK4819_FILTER_BW_WIDE, false);
		BK4819_PickRXFilterPathBasedOnFrequency(center);
		key = KEY_INVALID;
		for (unsigned int i = 0; i < POINTS; i++) {
			level[i] = measure(start + i * step);
			if (level[i] > level[peak])
				peak = i;
			if (level[i] < low)
				low = level[i];
			if (i % 8 == 7) {
				const KEY_Code_t k = KEYBOARD_Poll();
				if (k != KEY_INVALID && k != last)
					key = k;
				last = k;
				if (key != KEY_INVALID && key != KEY_MENU)
					break;                 // MENU espera a tener el maximo de esta pasada
			}
		}
		if (key == KEY_UP && center + POINTS * step < 130000000)
			center += POINTS / 4 * step;
		else if (key == KEY_DOWN && center > 1800000 + POINTS * step)
			center -= POINTS / 4 * step;
		else if (key == KEY_STAR)
			step_index = (step_index + 1) % ARRAY_SIZE(steps);
		if (key != KEY_INVALID && key != KEY_MENU)
			continue;

		peak_f = start + peak * step;

		char s[24];
		memset(gFrameBuffer, 0, sizeof(gFrameBuffer));
		sprintf(s, "%u.%03u +-%ukHz", (unsigned int)(center / 100000), (unsigned int)(center % 100000 / 100), POINTS / 2 * step / 100);
		UI_PrintStringSmall(s, 0, 127, 0);
		for (unsigned int i = 0; i < POINTS; i++) {
			unsigned int h = 1 + (level[i] - low) / 2;      // un pixel por dB sobre el ruido
			if (h > SCOPE_BOTTOM - SCOPE_TOP)
				h = SCOPE_BOTTOM - SCOPE_TOP;
			while (h--)
				PutPixel(i * 2, SCOPE_BOTTOM - h, true);
		}
		for (unsigned int y = SCOPE_TOP; y < SCOPE_BOTTOM; y += 3)
			PutPixel(peak * 2 + 1, y, true);
		sprintf(s, "%u.%05u %ddBm", (unsigned int)(peak_f / 100000), (unsigned int)(peak_f % 100000), level[peak] / 2 - 160);
		UI_PrintStringSmall(s, 0, 127, 6);
		ST7565_BlitFullScreen();
	}

	if (key == KEY_MENU) {	// sintonizar el maximo, siempre en el VFO
		if (IS_MR_CHANNEL(gTxVfo->CHANNEL_SAVE)) {
			const uint8_t channel = FREQ_CHANNEL_FIRST + gTxVfo->Band;
			gEeprom.ScreenChannel[gEeprom.TX_VFO] = channel;
			gTxVfo->CHANNEL_SAVE = channel;
		}
		SETTINGS_SetVfoFrequency(peak_f);
		gRequestSaveChannel = 1;
	}
	RADIO_SelectVfos();
	RADIO_SetupRegisters(true);
	gRequestDisplayScreen = DISPLAY_MAIN;
}
