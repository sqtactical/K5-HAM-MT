/* Original work Copyright 2023 Dual Tachyon
 * https://github.com/DualTachyon
 *
 * Modified work Copyright 2024 kamilsss655
 * https://github.com/kamilsss655
 *
 * Copyright 2024 kamilsss655
 * https://github.com/kamilsss655
 *
 * Modified 2026 for K5 MESH by sqtactical; changes under AGPL-3.0-only
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 *     Unless required by applicable law or agreed to in writing, software
 *     distributed under the License is distributed on an "AS IS" BASIS,
 *     WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *     See the License for the specific language governing permissions and
 *     limitations under the License.
 */

#ifdef ENABLE_FMRADIO

#include <string.h>

#include "app/fm.h"
#include "driver/st7565.h"
#include "external/printf/printf.h"
#include "settings.h"
#include "ui/helper.h"

void UI_DisplayFM(void)
{
	char String[8];

	memset(gFrameBuffer, 0, sizeof(gFrameBuffer));
	UI_PrintString("FM", 0, 127, 0, 12);
	sprintf(String, "%3u.%u", gEeprom.FM_FrequencyPlaying / 10u, gEeprom.FM_FrequencyPlaying % 10u);
	UI_DisplayFrequency(String, 32, 4, true);

	ST7565_BlitFullScreen();
}

#endif
