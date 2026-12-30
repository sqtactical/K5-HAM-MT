/* Licensed under the Apache License, Version 2.0 */
// Pantallas de radio para el manual: barra de estado, pantalla principal, menu y FM del firmware real.
// Las de mensajeria salen de tests/app_harness.c
#include <string.h>
#include "app/menu.h"
#include "board.h"
#include "driver/bk4819.h"
#include "driver/eeprom.h"
#include "functions.h"
#include "helper/battery.h"
#include "misc.h"
#include "radio.h"
#include "settings.h"
#include "ui/fmradio.h"
#include "ui/main.h"
#include "ui/menu.h"
#include "ui/status.h"
#include "ui/ui.h"
#ifdef ENABLE_HAM
	#include "app/ham.h"
#endif

#define U __attribute__((unused))
#define USED __attribute__((used, noinline)) void
#define NAKED __attribute__((naked, noinline))
NAKED void EEPROM_ReadBuffer(uint16_t a U, void *b U, uint8_t n U) { __asm volatile("svc 10\n bx lr"); }
NAKED void EEPROM_WriteBuffer(uint16_t a U, const void *b U, bool s U) { __asm volatile("svc 11\n bx lr"); }

const uint16_t FM_RADIO_MIN_FREQ = 875, FM_RADIO_MAX_FREQ = 1080;
FUNCTION_Type_t gCurrentFunction;
GUI_DisplayType_t gScreenToDisplay, gRequestDisplayScreen;
char gInputBox[8];
bool gFmRadioMode, gWasFKeyPressed, gScanUseCssResult;
uint8_t gAskForConfirmation, gScanCssResultCode;
DCS_CodeType_t gScanCssResultType;
int8_t gScanStateDir;
uint8_t gInputBoxIndex;
uint8_t gStatusLine[128], gFrameBuffer[7][128];

void _putchar(char c U) {}
bool SCANNER_IsScanning(void) { return false; }
uint16_t BK4819_GetRSSI(void) { return 180; }

USED T_Load(uint32_t function, uint32_t fkey)
{
	memset(&gEeprom, 0, sizeof(gEeprom));
	BOARD_EEPROM_Init();
	for (unsigned int v = 0; v < 2; v++)
		RADIO_ConfigureChannel(v, VFO_CONFIGURE_RELOAD);
	RADIO_SelectVfos();
	gCurrentFunction = function;
	gWasFKeyPressed  = fkey;
	gBatteryVoltageAverage = 792;
	gBatteryDisplayLevel   = 5;
	memset(gStatusLine, 0, sizeof(gStatusLine));
	memset(gFrameBuffer, 0, sizeof(gFrameBuffer));
	UI_DisplayStatus();
}
USED T_Main(void) { gScreenToDisplay = DISPLAY_MAIN; UI_DisplayMain(); }
USED T_Fm(void) { gFmRadioMode = true; UI_DisplayFM(); }
USED T_Menu(uint32_t id, uint32_t inside)
{
	gScreenToDisplay = DISPLAY_MENU;
	gMenuListCount = 0;
	while (MenuList[gMenuListCount].name[0])
		gMenuListCount++;
	for (gMenuCursor = 0; gMenuCursor < gMenuListCount && MenuList[gMenuCursor].menu_id != id; gMenuCursor++) {}
	gIsInSubMenu = inside;
	MENU_ShowCurrentSetting();
	UI_DisplayMenu();
}
__attribute__((used, noinline)) uint32_t T_MenuId(uint32_t n)
{
	static const uint8_t ids[] = { MENU_TXP, MENU_TDR, MENU_AM,
#ifdef ENABLE_HAM
		MENU_CW, MENU_CW_WPM
#endif
	};
	return ids[n];
}
volatile uint32_t sink;
void Entry(void) { T_Load(sink, sink); T_Main(); T_Fm(); T_Menu(sink, sink); sink = T_MenuId(sink); }
