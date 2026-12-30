/* Reed-Solomon sobre GF(256), polinomio 0x11D, raices 2^0..2^15. Las tablas se
 * calculan en RAM al usarlas por primera vez: el receptor a 2400 baudios no da para menos.
 * Licensed under the Apache License, Version 2.0 */
#include <string.h>

#include "mesh/fec.h"

enum { P = FEC_PARITY };

static uint8_t gexp[255], glog[256];           // potencias de 2 y su inversa

static void init(void)
{
	unsigned int x = 1;
	if (gexp[0])
		return;
	for (unsigned int i = 0; i < 255; i++) {
		gexp[i] = x;
		glog[x] = i;
		x <<= 1;
		if (x & 0x100)
			x ^= 0x11D;
	}
}

static uint8_t mul_exp(uint8_t a, unsigned int e)
{	// a * 2^e, con e < 255
	if (a == 0)
		return 0;
	e += glog[a];
	return gexp[e >= 255 ? e - 255 : e];
}

static uint8_t mul(uint8_t a, uint8_t b)
{
	return b == 0 ? 0 : mul_exp(a, glog[b]);
}

static uint8_t inv(uint8_t a)
{
	return gexp[a == 1 ? 0 : 255 - glog[a]];
}

void FEC_Encode(uint8_t *buf, uint8_t len)
{
	uint8_t g[P + 1] = { 1 };                  // polinomio generador, de mayor a menor grado
	uint8_t *par = &buf[len];

	init();
	for (unsigned int i = 0; i < P; i++) {
		for (unsigned int j = i + 1; j > 0; j--)
			g[j] ^= mul_exp(g[j - 1], i);
	}

	memset(par, 0, P);
	for (unsigned int i = 0; i < len; i++) {
		const uint8_t f = buf[i] ^ par[0];
		memmove(par, par + 1, P - 1);
		par[P - 1] = 0;
		for (unsigned int j = 0; j < P; j++)
			par[j] ^= mul(g[j + 1], f);
	}
}

static bool syndromes(const uint8_t *buf, uint8_t total, uint8_t s[P])
{	// devuelve true si no hay errores
	uint8_t any = 0;
	memset(s, 0, P);
	for (unsigned int i = 0; i < P; i++) {     // evaluar en 2^i
		uint8_t x = 0;
		for (unsigned int j = 0; j < total; j++)
			x = mul_exp(x, i) ^ buf[j];
		s[i] = x;
		any |= x;
	}
	return any == 0;
}

bool FEC_Decode(uint8_t *buf, uint8_t total)
{
	uint8_t s[P], loc[P + 1] = { 1 }, prev[P + 1] = { 1 }, tmp[P + 1], omega[P / 2];
	uint8_t errors = 0, shift = 1, last = 1;

	init();
	if (syndromes(buf, total, s))
		return true;

	// Berlekamp-Massey: polinomio localizador
	for (unsigned int r = 0; r < P; r++) {
		uint8_t d = s[r];
		for (unsigned int i = 1; i <= errors; i++)
			d ^= mul(loc[i], s[r - i]);
		if (d == 0) {
			shift++;
			continue;
		}
		const uint8_t c = mul(d, inv(last));
		memcpy(tmp, loc, sizeof(tmp));
		for (unsigned int i = shift; i <= P; i++)
			loc[i] ^= mul(c, prev[i - shift]);
		if (2u * errors <= r) {
			errors = r + 1 - errors;
			memcpy(prev, tmp, sizeof(prev));
			last  = d;
			shift = 1;
		} else
			shift++;
	}
	if (errors > P / 2)
		return false;

	for (unsigned int i = 0; i < errors; i++) {
		omega[i] = 0;
		for (unsigned int j = 0; j <= i; j++)
			omega[i] ^= mul(s[i - j], loc[j]);
	}

	// Chien y Forney: que bytes estan mal y cuanto hay que corregir
	uint8_t found = 0;
	for (unsigned int p = 0; p < total && found < errors; p++) {
		const uint8_t xi  = gexp[p ? 255 - p : 0];  // 2^-p
		uint8_t even = 0, odd = 0, num = 0;
		const uint8_t xi2 = mul(xi, xi);
		for (int i = errors & ~1; i >= 0; i -= 2)
			even = mul(even, xi2) ^ loc[i];
		for (int i = (errors - 1) | 1; i >= 1; i -= 2)
			odd = mul(odd, xi2) ^ loc[i];      // derivada formal evaluada en xi
		if ((even ^ mul(odd, xi)) != 0)
			continue;
		if (odd == 0)
			return false;
		for (int i = errors - 1; i >= 0; i--)
			num = mul(num, xi) ^ omega[i];
		buf[total - 1 - p] ^= mul(inv(xi), mul(num, inv(odd)));
		found++;
	}
	return found == errors && syndromes(buf, total, s);
}
