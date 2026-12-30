/* Funciones de la version para radioaficionados: indicativo, telegrafia y analizador de banda.
 * Licensed under the Apache License, Version 2.0 */
#ifndef APP_HAM_H
#define APP_HAM_H

#include <stdbool.h>
#include <stdint.h>

// "ea1abc-7" -> "EA1ABC" (rellena con ceros hasta 8) y 7. Si no es valido no toca nada
bool HAM_ParseCall(const char *text, char call[8], uint8_t *ssid);
// Modo telegrafia: en FM transmite un tono (MCW) y en USB la portadora (CW)
extern bool gCwKeying;
bool HAM_CwOn(void);
void HAM_CwSet(uint8_t mode);
void HAM_CwToggle(void);
bool HAM_CwPoll(void);
void HAM_Scope(void);

#endif
