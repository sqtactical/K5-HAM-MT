/* Idioma de los textos propios (los de mensajeria): L(espanol, ingles). Se elige al compilar.
 * El nombre del primer canal, "Publico", es igual en los dos: forma parte de lo que hace que dos radios se entiendan.
 * SPDX-License-Identifier: AGPL-3.0-only */
#ifndef UI_LANG_H
#define UI_LANG_H

#ifdef ENABLE_ENGLISH
	#define L(es, en) en
#else
	#define L(es, en) es
#endif

#endif
