/* Correccion de errores: Reed-Solomon sobre GF(256) con 16 bytes de paridad.
 * Corrige hasta 8 bytes danados en cualquier posicion de la trama, tambien si van seguidos.
 * Licensed under the Apache License, Version 2.0 */
#ifndef MESH_FEC_H
#define MESH_FEC_H

#include <stdbool.h>
#include <stdint.h>

enum { FEC_PARITY = 16 };

// Anade FEC_PARITY bytes tras los len primeros
void FEC_Encode(uint8_t *buf, uint8_t len);

// total incluye la paridad. Corrige buf; si devuelve false, no se puede recuperar
bool FEC_Decode(uint8_t *buf, uint8_t total);

#endif
