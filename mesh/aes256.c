/* AES-256 en modo CTR, por software (el AES del DP32G030 solo admite 128 bits).
 * Licensed under the Apache License, Version 2.0 */
#include <string.h>

#include "mesh/aes256.h"

static uint8_t sbox[256];                      // se calcula al usarla por primera vez

#define ROUNDS 14

static uint8_t xtime(uint8_t x)
{
	return (uint8_t)((x << 1) ^ ((x >> 7) * 0x1b));
}

static void init_sbox(void)
{
	uint8_t p = 1, q = 1;                      // q es siempre el inverso de p
	if (sbox[0])
		return;
	do {
		p ^= xtime(p);                         // p * 3
		q ^= q << 1;                           // q / 3
		q ^= q << 2;
		q ^= q << 4;
		if (q & 0x80)
			q ^= 0x09;
		const unsigned int x = q | (q << 8);
		sbox[p] = 0x63 ^ x ^ (x >> 4) ^ (x >> 5) ^ (x >> 6) ^ (x >> 7);
	} while (p != 1);
	sbox[0] = 0x63;
}

static void expand_key(const uint8_t key[32], uint8_t rk[16 * (ROUNDS + 1)])
{
	uint8_t rcon = 1;

	memcpy(rk, key, 32);
	for (unsigned int i = 32; i < 16 * (ROUNDS + 1); i += 4) {
		uint8_t t[4];
		memcpy(t, &rk[i - 4], 4);
		if ((i & 31) == 0) {
			const uint8_t first = t[0];
			t[0] = sbox[t[1]] ^ rcon;
			t[1] = sbox[t[2]];
			t[2] = sbox[t[3]];
			t[3] = sbox[first];
			rcon = xtime(rcon);
		} else if ((i & 31) == 16) {
			for (unsigned int j = 0; j < 4; j++)
				t[j] = sbox[t[j]];
		}
		for (unsigned int j = 0; j < 4; j++)
			rk[i + j] = rk[i + j - 32] ^ t[j];
	}
}

static void encrypt_block(const uint8_t *rk, uint8_t s[16])
{
	for (unsigned int round = 0; ; round++) {
		uint8_t t[16];

		for (unsigned int i = 0; i < 16; i++)
			s[i] ^= rk[round * 16 + i];
		if (round == ROUNDS)
			return;

		// SubBytes y ShiftRows
		for (unsigned int i = 0; i < 16; i++)
			t[i] = sbox[s[(i + 4 * (i & 3)) & 15]];

		if (round == ROUNDS - 1) {
			memcpy(s, t, 16);
			continue;
		}

		// MixColumns
		for (unsigned int c = 0; c < 16; c += 4) {
			const uint8_t all = t[c] ^ t[c + 1] ^ t[c + 2] ^ t[c + 3];
			for (unsigned int r = 0; r < 4; r++)
				s[c + r] = t[c + r] ^ all ^ xtime(t[c + r] ^ t[c + ((r + 1) & 3)]);
		}
	}
}

void AES256_CTR(const uint8_t key[32], uint8_t iv[16], uint8_t *data, uint8_t len)
{
	uint8_t rk[16 * (ROUNDS + 1)];
	uint8_t ks[16];

	init_sbox();
	expand_key(key, rk);
	for (unsigned int i = 0; i < len; i++) {
		if ((i & 15) == 0) {
			memcpy(ks, iv, 16);
			encrypt_block(rk, ks);
			for (unsigned int j = 15; j >= 12 && ++iv[j] == 0; j--) {}
		}
		data[i] ^= ks[i & 15];
	}
}
