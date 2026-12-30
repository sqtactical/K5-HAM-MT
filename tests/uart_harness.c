/* Licensed under the Apache License, Version 2.0 */
/* Enlaza app/uart.c (el protocolo serie real de la radio) con el emulador. */
#include "app/fm.h"
#include "app/uart.h"
#include "board.h"
#include "driver/backlight.h"
#include "driver/bk4819.h"
#include "driver/crc.h"
#include "driver/eeprom.h"
#include "driver/uart.h"
#include "functions.h"
#include "misc.h"
#include "settings.h"
#include "version.h"

#define U __attribute__((unused))
#define NAKED __attribute__((naked, noinline))
NAKED void EEPROM_ReadBuffer(uint16_t a U, void *p U, uint8_t n U) { __asm volatile("svc 10\n bx lr"); }
NAKED void EEPROM_WriteBuffer(uint16_t a U, const void *p U, const bool safe U) { __asm volatile("svc 11\n bx lr"); }
NAKED void UART_Send(const void *p U, uint32_t n U) { __asm volatile("svc 20\n bx lr"); }

uint8_t UART_DMA_Buffer[256];
const char Version[] = "K5-MESH v0.1";
EEPROM_Config_t gEeprom;
FUNCTION_Type_t gCurrentFunction;
volatile uint8_t gSerialConfigCountDown_500ms;
uint8_t gFmRadioCountdown_500ms, gIsLocked;
const uint8_t fm_radio_countdown_500ms = 12;
uint32_t gChallenge[4];
bool bHasCustomAesKey, bIsInLockScreen;

uint16_t CRC_Calculate(const void *p, uint16_t n)
{
	const uint8_t *b = p;
	uint16_t c = 0;
	while (n--) {
		c ^= *b++ << 8;
		for (int i = 0; i < 8; i++)
			c = (c & 0x8000) ? (c << 1) ^ 0x1021 : c << 1;
	}
	return c;
}
void BACKLIGHT_TurnOff(void) {}
void BOARD_EEPROM_Init(void) {}
void BOARD_ADC_GetBatteryInfo(uint16_t *v) { *v = 0; }
uint16_t BK4819_ReadRegister(BK4819_REGISTER_t r U) { return 0; }
void FUNCTION_Select(FUNCTION_Type_t f) { gCurrentFunction = f; }

__attribute__((used)) void T_Poll(void) { while (UART_IsCommandAvailable()) UART_HandleCommand(); }
void Entry(void) { T_Poll(); }
