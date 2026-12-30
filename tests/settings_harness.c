/* Licensed under the Apache License, Version 2.0 */
// Ajustes: board.c (lectura al arrancar), settings.c (guardado) y radio.c (canales y VFO) reales
#include <string.h>
#include "app/dtmf.h"
#include "board.h"
#include "driver/eeprom.h"
#include "misc.h"
#include "radio.h"
#include "settings.h"

#define U __attribute__((unused))
#define USED __attribute__((used, noinline))
#define NAKED __attribute__((naked, noinline))
NAKED void EEPROM_ReadBuffer(uint16_t a U, void *b U, uint8_t n U) { __asm volatile("svc 10\n bx lr"); }
NAKED void EEPROM_WriteBuffer(uint16_t a U, const void *b U, bool s U) { __asm volatile("svc 11\n bx lr"); }

const uint16_t FM_RADIO_MIN_FREQ = 875, FM_RADIO_MAX_FREQ = 1080;    // app/fm.c
USED void T_Load(void) { memset(&gEeprom, 0, sizeof(gEeprom)); BOARD_EEPROM_Init(); }
USED void T_Save(void) { SETTINGS_SaveSettings(); }
// en el mismo orden que ORDER en tests/config.test.mjs
USED uint32_t T_Get(uint32_t i)
{
	const EEPROM_Config_t *e = &gEeprom;
	const uint32_t v[] = {
		e->SQUELCH_LEVEL, e->TX_VFO, (e->DUAL_WATCH != DUAL_WATCH_OFF) + (e->CROSS_BAND_RX_TX != CROSS_BAND_OFF) * 2, e->RX_AGC, e->RX_OFFSET, e->VFO_OPEN, e->CHAN_1_CALL, e->FM_FrequencyPlaying,
		e->TX_TIMEOUT_TIMER, e->MIC_SENSITIVITY, e->ROGER, e->SQL_TONE, e->SCAN_RESUME_MODE, e->SCAN_LIST_DEFAULT,
		e->SCAN_LIST_ENABLED[0], e->SCANLIST_PRIORITY_CH1[0], e->SCANLIST_PRIORITY_CH2[0], e->SCAN_LIST_ENABLED[1], e->SCANLIST_PRIORITY_CH1[1], e->SCANLIST_PRIORITY_CH2[1],
		e->BACKLIGHT_TIME, e->BACKLIGHT_MAX, e->BACKLIGHT_MIN, gSetting_backlight_on_tx_rx, e->CHANNEL_DISPLAY_MODE, gSetting_battery_text, e->POWER_ON_DISPLAY_MODE, e->BEEP_CONTROL,
		e->KEY_1_SHORT_PRESS_ACTION, e->KEY_1_LONG_PRESS_ACTION, e->KEY_2_SHORT_PRESS_ACTION, e->KEY_2_LONG_PRESS_ACTION, e->KEY_M_LONG_PRESS_ACTION, e->AUTO_KEYPAD_LOCK, e->KEY_LOCK, e->BATTERY_SAVE, e->BATTERY_TYPE,
		e->DTMF_SIDE_TONE, gSetting_live_DTMF_decoder, e->DTMF_PRELOAD_TIME, e->DTMF_FIRST_CODE_PERSIST_TIME, e->DTMF_HASH_CODE_PERSIST_TIME, e->DTMF_CODE_PERSIST_TIME, e->DTMF_CODE_INTERVAL_TIME,
		gSetting_F_LOCK, gSetting_200TX, gSetting_350TX, gSetting_500TX, gSetting_350EN,
#ifdef ENABLE_HAM
		e->CW_MODE, e->CW_WPM
#else
		gSetting_ScrambleEnable
#endif
	};
	return i < ARRAY_SIZE(v) ? v[i] : 0xDEAD;
}
USED const char *T_Code(uint32_t down) { return down ? gEeprom.DTMF_DOWN_CODE : gEeprom.DTMF_UP_CODE; }
USED void T_Vfo(uint32_t v) { gTxVfo = gRxVfo = gCurrentVfo = &gEeprom.VfoInfo[v]; RADIO_ConfigureChannel(v, VFO_CONFIGURE_RELOAD); }
USED uint32_t T_VfoGet(uint32_t n, uint32_t i)
{
	const VFO_Info_t *v = &gEeprom.VfoInfo[n];
	const uint32_t f[] = { v->freq_config_RX.Frequency, v->TX_OFFSET_FREQUENCY, v->TX_OFFSET_FREQUENCY_DIRECTION, v->Modulation, v->freq_config_RX.CodeType, v->freq_config_RX.Code, v->freq_config_TX.CodeType, v->freq_config_TX.Code,
		v->CHANNEL_BANDWIDTH, v->OUTPUT_POWER, v->STEP_SETTING, v->FrequencyReverse, v->BUSY_CHANNEL_LOCK, v->DTMF_PTT_ID_TX_MODE, v->Compander, v->SCRAMBLING_TYPE, v->CHANNEL_SAVE };
	return f[i];
}
USED void T_VfoSave(uint32_t v) { SETTINGS_SaveChannel(gEeprom.VfoInfo[v].CHANNEL_SAVE, v, &gEeprom.VfoInfo[v], 2); }
volatile uint32_t sink;
void Entry(void) { T_Load(); T_Save(); sink = T_Get(sink); sink = *T_Code(sink); T_Vfo(0); sink = T_VfoGet(sink, sink); T_VfoSave(0); }
