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

// #include <string.h>

#include "app/action.h"
#include "app/fm.h"
#include "app/generic.h"
#include "audio.h"
#include "driver/bk1080.h"
#include "misc.h"
#include "settings.h"
#include "ui/ui.h"

const uint16_t FM_RADIO_MAX_FREQ = 1080; // 108  Mhz
const uint16_t FM_RADIO_MIN_FREQ = 875;  // 87.5 Mhz

bool     gFmRadioMode;
uint8_t  gFmRadioCountdown_500ms;
uint16_t gFM_RestoreCountdown_10ms;

static void set_mode(bool on)
{
	gFmRadioMode              = on;
	gFM_RestoreCountdown_10ms = 0;
	gEnableSpeaker            = on;
	gUpdateStatus             = true;
}

void FM_TurnOff(void)
{
	AUDIO_AudioPathOff();
	BK1080_Init(0, false);
	set_mode(false);
}

void FM_ProcessKeys(KEY_Code_t Key, bool bKeyPressed, bool bKeyHeld)
{
	if (bKeyPressed || bKeyHeld)
		return;

	if (Key == KEY_UP || Key == KEY_DOWN)
	{
		BK1080_TuneNext(Key == KEY_UP);
		gEeprom.FM_FrequencyPlaying = BK1080_GetFrequency();
		gRequestSaveSettings = true;
	}
	else if (Key == KEY_EXIT)
		ACTION_FM();
	else
		gBeepToPlay = BEEP_500HZ_60MS_DOUBLE_BEEP_OPTIONAL;
}

void FM_Start(void)
{
	gAskToSave       = false;
	gDualWatchActive = false;	// let the user see DW is not active
	set_mode(true);

	BK1080_Init(gEeprom.FM_FrequencyPlaying, true);
	AUDIO_AudioPathOn();
	GUI_SelectNextDisplay(DISPLAY_FM);
}

#endif
