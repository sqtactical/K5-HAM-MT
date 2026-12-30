/* AES-256 en modo CTR, por software (el AES del DP32G030 solo admite 128 bits).
 * Licensed under the Apache License, Version 2.0 */
#ifndef MESH_AES256_H
#define MESH_AES256_H

#include <stdint.h>

// Cifra y descifra (es la misma operacion). iv se usa como contador big-endian
// en sus 4 ultimos bytes y queda modificado.
void AES256_CTR(const uint8_t key[32], uint8_t iv[16], uint8_t *data, uint8_t len);

#endif
