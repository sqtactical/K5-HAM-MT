/* SPDX-License-Identifier: AGPL-3.0-only */
/* Enlaza el nucleo de la malla con el emulador: cada funcion de plataforma es un SVC. */
#ifndef ENABLE_HAM
	#include "mesh/aes256.h"
#endif
#ifndef ENABLE_MT
	#include "mesh/fec.h"
#endif
#include "mesh/mesh.h"

#define TRAP(n) __asm volatile("svc %0" : : "i"(n) : "r0", "memory")

uint8_t gBuffer[256];

__attribute__((naked, noinline)) bool MESH_HAL_Busy(void) { __asm volatile("svc 1\n bx lr"); }
__attribute__((naked, noinline)) void MESH_HAL_Send(const uint8_t *f __attribute__((unused)), mesh_len_t len __attribute__((unused))) { __asm volatile("svc 2\n bx lr"); }
__attribute__((naked, noinline)) uint32_t MESH_HAL_Now(void) { __asm volatile("svc 5\n bx lr"); }
__attribute__((naked, noinline)) static void trap_text(uint32_t meta __attribute__((unused)), uint32_t from __attribute__((unused)), const char *t __attribute__((unused))) { __asm volatile("svc 3\n bx lr"); }
__attribute__((naked, noinline)) static void trap_status(uint32_t id __attribute__((unused)), uint32_t st __attribute__((unused))) { __asm volatile("svc 4\n bx lr"); }

void MESH_OnText(uint8_t ch, uint32_t from, bool direct, uint8_t hops, const char *text)
{
	trap_text(ch | (direct << 8) | (hops << 16), from, text);
}
void MESH_OnStatus(uint32_t id, MeshStatus st) { trap_status(id, st); }
void MESH_OnNodesChanged(void) {}

__attribute__((used)) uint32_t T_Send(uint32_t ch, uint32_t to) { return MESH_SendText(ch, to, (const char *)gBuffer); }
__attribute__((used)) void T_Receive(uint32_t len, int32_t rssi) { MESH_Receive(gBuffer, len, rssi); }
#ifdef ENABLE_HAM
__attribute__((used)) void T_Aes(uint32_t len) { (void)len; }
#else
__attribute__((used)) void T_Aes(uint32_t len) { AES256_CTR(&gBuffer[0], &gBuffer[32], &gBuffer[48], len); }
#endif
__attribute__((used)) void T_Tick(void) { MESH_Tick(); }
__attribute__((used)) void T_Start(void) { MESH_Start(); }
#ifdef ENABLE_MT
uint8_t MESH_HAL_Battery(void) { return 67; }
__attribute__((used)) uint32_t T_Trace(uint32_t ch, uint32_t to) { return MESH_TraceRoute(ch, to); }
__attribute__((used)) uint32_t T_LocParse(void) { return MESH_LocatorParse((const char *)gBuffer); }
__attribute__((used)) void T_LocText(uint32_t v) { MESH_LocatorText(v, (char *)gBuffer); }
#define EXTRA() T_Trace(0, 0); T_LocParse(); T_LocText(0)
#else
__attribute__((used)) void T_FecEncode(uint32_t n) { FEC_Encode(gBuffer, n); }
__attribute__((used)) uint32_t T_FecDecode(uint32_t n) { return FEC_Decode(gBuffer, n); }
#define EXTRA() T_FecEncode(0); T_FecDecode(0)
#endif
void Entry(void) { EXTRA(); T_Start(); T_Tick(); T_Send(0, 0); T_Receive(0, 0); T_Aes(0); }
