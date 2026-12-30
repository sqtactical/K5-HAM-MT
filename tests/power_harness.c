/* Licensed under the Apache License, Version 2.0 */
// Potencia: radio.c, settings.c, frequencies.c y la pantalla principal reales. Lo que falta por enlazar vale 0.
#include <string.h>
#include "driver/eeprom.h"
#include "driver/st7565.h"
#include "app/dtmf.h"
#include "functions.h"
#include "helper/battery.h"
#include "misc.h"
#include "radio.h"
#include "settings.h"
#include "ui/inputbox.h"
#include "ui/main.h"
#include "ui/ui.h"

#define USED __attribute__((used))
#define NAKED __attribute__((naked, noinline))
NAKED void EEPROM_ReadBuffer(uint16_t a __attribute__((unused)), void *b __attribute__((unused)), uint8_t n __attribute__((unused))) { __asm volatile("svc 10\n bx lr"); }
NAKED void EEPROM_WriteBuffer(uint16_t a __attribute__((unused)), const void *b __attribute__((unused)), bool s __attribute__((unused))) { __asm volatile("svc 11\n bx lr"); }

// estado en reposo de lo que no se enlaza
FUNCTION_Type_t gCurrentFunction;
GUI_DisplayType_t gScreenToDisplay;
char gDTMF_InputBox[15], gDTMF_RX_live[20];
bool gDTMF_InputMode, gLowBattery, gLowBatteryConfirmed;
uint8_t gInputBoxIndex;
uint8_t gStatusLine[128];
uint8_t gFrameBuffer[7][128];

static void setup(void)
{
	gTxVfo = gRxVfo = gCurrentVfo = &gEeprom.VfoInfo[0];
	gSetting_350EN = true;
	gEeprom.VfoInfo[0].pRX = &gEeprom.VfoInfo[0].freq_config_RX;
	gEeprom.VfoInfo[0].pTX = &gEeprom.VfoInfo[0].freq_config_TX;
}
USED uint32_t T_Bias(uint32_t power, uint32_t freq)
{
	setup();
	gEeprom.VfoInfo[0].OUTPUT_POWER = power;
	gEeprom.VfoInfo[0].freq_config_RX.Frequency = gEeprom.VfoInfo[0].freq_config_TX.Frequency = freq;
	RADIO_ConfigureSquelchAndOutputPower(&gEeprom.VfoInfo[0]);
	return gEeprom.VfoInfo[0].TXP_CalculatedSetting;
}
USED void T_Save(uint32_t channel, uint32_t power, uint32_t bw, uint32_t busy)
{
	setup();
	VFO_Info_t *v = &gEeprom.VfoInfo[0];
	v->OUTPUT_POWER = power; v->CHANNEL_BANDWIDTH = bw; v->BUSY_CHANNEL_LOCK = busy;
	v->freq_config_RX.Frequency = v->freq_config_TX.Frequency = 43350000;
	SETTINGS_SaveChannel(channel, 0, v, 2);
}
USED uint32_t T_Load(uint32_t channel)
{
	setup();
	gMR_ChannelAttributes[channel].__val = 5;
	gEeprom.ScreenChannel[0] = channel;
	RADIO_ConfigureChannel(0, VFO_CONFIGURE_RELOAD);
	const VFO_Info_t *v = &gEeprom.VfoInfo[0];
	return v->OUTPUT_POWER | v->CHANNEL_BANDWIDTH << 8 | v->BUSY_CHANNEL_LOCK << 16;
}
USED void T_Main(uint32_t power, uint32_t tx)
{
	setup();
	gCurrentFunction = tx ? FUNCTION_TRANSMIT : FUNCTION_FOREGROUND;
	for (unsigned int i = 0; i < 2; i++) {
		VFO_Info_t *v = &gEeprom.VfoInfo[i];
		v->pRX = &v->freq_config_RX; v->pTX = &v->freq_config_TX;
		v->freq_config_RX.Frequency = 43350000; v->freq_config_TX.Frequency = 43350000 + 760000;
		v->freq_config_RX.CodeType = v->freq_config_TX.CodeType = CODE_TYPE_DIGITAL;
		v->TX_OFFSET_FREQUENCY_DIRECTION = TX_OFFSET_FREQUENCY_DIRECTION_ADD;
		v->OUTPUT_POWER = power + i; v->FrequencyReverse = true;
		gEeprom.ScreenChannel[i] = FREQ_CHANNEL_FIRST + BAND6_400MHz;
	}
	UI_DisplayMain();
}
#ifdef ENABLE_HAM
#include "app/ham.h"
static uint32_t tuned;
uint8_t gBatteryDisplayLevel = 5;
void BK4819_SetFrequency(uint32_t f) { tuned = f; }
void FUNCTION_Select(FUNCTION_Type_t f) { gCurrentFunction = f; }
USED uint32_t T_RxFreq(uint32_t mod, uint32_t mode) { setup(); gTxVfo->Modulation = mod; gTxVfo->freq_config_RX.Frequency = 43350000; HAM_CwSet(mode); RADIO_SetupRegisters(true); return tuned; }
USED uint32_t T_MayTx(uint32_t mod, uint32_t keying) { setup(); gTxVfo->Modulation = mod; gTxVfo->freq_config_TX.Frequency = 43350000; gCurrentFunction = FUNCTION_FOREGROUND; gCwKeying = keying; RADIO_PrepareTX(); return gCurrentFunction == FUNCTION_TRANSMIT; }
#endif
void Entry(void) {
#ifdef ENABLE_HAM
	T_RxFreq(0, 0); T_MayTx(0, 0);
#endif
	 T_Bias(0, 0); T_Save(0, 0, 0, 0); T_Load(0); T_Main(0, 0); }
